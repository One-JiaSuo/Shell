use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use base64::Engine;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtyPair, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

type Sessions = Arc<Mutex<HashMap<u32, Session>>>;

// 某个持锁线程 panic 会让锁中毒；状态容器一律恢复内层数据继续用，
// 否则一次崩溃会连带所有会话永久不可用
fn guard<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct PtyState {
    sessions: Sessions,
    next_id: AtomicU32,
}

impl Default for PtyState {
    fn default() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            next_id: AtomicU32::new(1),
        }
    }
}

impl PtyState {
    // 退出时批量收尾：先摘出全部会话，锁外逐个 kill/wait。
    // tmux 客户端被 kill 只是 detach，会话与其中进程继续存活
    pub fn kill_all(&self) {
        let drained: Vec<Session> = {
            let mut map = guard(&self.sessions);
            map.drain().map(|(_, s)| s).collect()
        };
        for mut s in drained {
            let _ = s.child.kill();
            let _ = s.child.wait();
        }
    }
}

struct Session {
    // 独立于全局锁：写入可能阻塞（PTY 缓冲满），不能拖住其它会话
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    pid: Option<u32>,
    // tmux 守护会话名；None 表示直接 spawn 的普通 shell
    tmux_session: Option<String>,
}

#[derive(Clone, Serialize)]
struct OutputPayload {
    id: u32,
    data: String,
}

#[derive(Clone, Serialize)]
struct ExitPayload {
    id: u32,
    code: Option<i32>,
}

#[derive(Clone, Serialize)]
pub struct SpawnInfo {
    pub id: u32,
    pub guarded: bool,
    pub reattached: bool,
}

#[derive(Clone, Serialize)]
pub struct GuardInfo {
    pub available: bool,
    pub alive: bool,
}

// 重连信息：history 有历史行直接垫；empty 历史为空、附带可视屏非空行数供
// 前端判断能否回落；alt 是全屏程序（一律不碰）；unavailable 是 tmux 不可用/出错
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReattachInfo {
    pub kind: String,
    pub history: Option<String>,
    pub screen_lines: Option<usize>,
}

const TMUX_PREFIX: &str = "wk-";

fn valid_pane_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn session_name(pane_id: &str) -> String {
    format!("{}{}", TMUX_PREFIX, pane_id)
}

// GUI 启动时 PATH 往往不含 /opt/homebrew/bin，先查常见安装位置再扫 PATH
fn tmux_bin() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        None
    }
    #[cfg(not(windows))]
    {
        for p in ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"] {
            let path = Path::new(p);
            if path.is_file() {
                return Some(path.to_path_buf());
            }
        }
        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                let p = dir.join("tmux");
                if p.is_file() {
                    return Some(p);
                }
            }
        }
        None
    }
}

fn tmux_run(bin: &Path, args: &[&str]) -> Option<std::process::Output> {
    std::process::Command::new(bin).args(args).output().ok()
}

fn tmux_has(bin: &Path, name: &str) -> bool {
    tmux_run(bin, &["has-session", "-t", name])
        .map(|o| o.status.success())
        .unwrap_or(false)
}

// server 选项幂等设置；失败无妨，下次 spawn 会再试
fn tmux_setup(bin: &Path) {
    let _ = tmux_run(
        bin,
        &[
            "set-option", "-g", "status", "off", ";",
            "set-option", "-g", "history-limit", "50000", ";",
            // OSC 透传（命令块/星标/命令原文）依赖这一项
            "set-option", "-g", "allow-passthrough", "on", ";",
            "set-option", "-g", "escape-time", "0", ";",
            "set-option", "-g", "default-terminal", "screen-256color", ";",
            "set-option", "-g", "set-clipboard", "off",
        ],
    );
}

// xterm-256color 去掉 smcup/rmcup 的自定义 terminfo。tmux 客户端用它 attach
// 就不会切备用屏（备用屏没有 scrollback），快照才能留在 xterm 的滚屏里。
// 编译好的条目直接嵌进二进制，不依赖目标机的 tic/ncurses。
const XTERM_WK_TERMINFO: &[u8] = include_bytes!("../resources/xterm-wk.terminfo");

static XTERM_WK_DIR: OnceLock<Option<PathBuf>> = OnceLock::new();

// 首次使用时把条目写进进程私有临时目录，返回 TERMINFO 目录；写失败返回 None，
// 调用方回落 xterm-256color（终端绝不能因此起不来）
fn xterm_wk_terminfo_dir() -> Option<&'static Path> {
    XTERM_WK_DIR
        .get_or_init(|| {
            let base =
                std::env::temp_dir().join(format!("warpkit-terminfo-{}", std::process::id()));
            let written = (|| -> std::io::Result<()> {
                std::fs::create_dir_all(&base)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::set_permissions(&base, std::fs::Permissions::from_mode(0o700))?;
                }
                // macOS/System V 布局用首字符的十六进制（x = 0x78 → 78）；
                // 新版 ncurses 用首字符目录 x/，两处都写，读到的系统各自查得到
                for sub in ["78", "x"] {
                    let dir = base.join(sub);
                    std::fs::create_dir_all(&dir)?;
                    std::fs::write(dir.join("xterm-wk"), XTERM_WK_TERMINFO)?;
                }
                Ok(())
            })();
            match written {
                Ok(()) => Some(base),
                Err(e) => {
                    eprintln!(
                        "[warpkit] xterm-wk terminfo 不可用，回落 xterm-256color：{e}"
                    );
                    None
                }
            }
        })
        .as_deref()
}

const WK_ZSH: &str = include_str!("../../shell/shell.zsh");

static WK_ZSH_DIR: OnceLock<Option<PathBuf>> = OnceLock::new();

// 沙盒 ZDOTDIR：zsh 从这里启动，先加载用户原配置，再挂 warpkit 补全插件。
// 只生成一次，多个 tab 共用；进程退出时由 cleanup_zdotdir 删除。
fn zsh_zdotdir() -> Option<PathBuf> {
    WK_ZSH_DIR
        .get_or_init(|| {
            let dir = std::env::temp_dir().join(format!("warpkit-zdotdir-{}", std::process::id()));
            std::fs::create_dir_all(&dir).ok()?;
            // 旧版本落盘文件名；PID 复用且残留旧目录时清掉，避免遗留文件
            let _ = std::fs::remove_file(dir.join("warpkit.zsh"));
            std::fs::write(dir.join("shell.zsh"), WK_ZSH).ok()?;
            // 用户原 ZDOTDIR（可能未设置，回落到 $HOME）
            std::fs::write(
                dir.join(".zshenv"),
                r#"typeset -g _WK_SANDBOX=${ZDOTDIR}
ZDOTDIR=${WARPKIT_ORIG_ZDOTDIR:-$HOME}
[[ -f $ZDOTDIR/.zshenv ]] && source $ZDOTDIR/.zshenv
ZDOTDIR=${_WK_SANDBOX}
"#,
            )
            .ok()?;
            std::fs::write(
                dir.join(".zshrc"),
                r#"typeset -g _WK_SANDBOX=${ZDOTDIR}
ZDOTDIR=${WARPKIT_ORIG_ZDOTDIR:-$HOME}
# 在加载用户配置前禁用 zsh-autosuggestions，避免与 warpkit 补全抢 POSTDISPLAY/右箭头
export ZSH_AUTOSUGGEST_DISABLED=1
[[ -f $ZDOTDIR/.zshrc ]] && source $ZDOTDIR/.zshrc
ZDOTDIR=${_WK_SANDBOX}
# oh-my-zsh 等按 ZDOTDIR 定位历史文件，沙盒会指到空文件；还原用户真实历史
if [[ $HISTFILE == ${_WK_SANDBOX}/* ]]; then
  HISTFILE=${WARPKIT_ORIG_ZDOTDIR:-$HOME}/.zsh_history
fi
[[ -f ${ZDOTDIR}/shell.zsh ]] && source ${ZDOTDIR}/shell.zsh
"#,
            )
            .ok()?;
            Some(dir)
        })
        .clone()
}

// 进程退出时删除临时 ZDOTDIR，避免 /tmp 里留垃圾。
// tmux 里已启动的 shell 早已读完配置，删掉不影响它们
pub fn cleanup_zdotdir() {
    if let Some(Some(dir)) = WK_ZSH_DIR.get() {
        let _ = std::fs::remove_dir_all(dir);
    }
}

fn default_shell() -> String {
    #[cfg(windows)]
    {
        "powershell.exe".to_string()
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string())
    }
}

fn resolve_shell(shell: Option<String>) -> String {
    let mut shell_path = shell
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(default_shell);
    // 配置里可能残留已失效的绝对路径（如卸载了 fish）：回落到默认 shell
    if shell_path.contains('/') && !Path::new(&shell_path).exists() {
        shell_path = default_shell();
    }
    shell_path
}

fn open_pty(cols: u16, rows: u16) -> Result<PtyPair, String> {
    native_pty_system()
        .openpty(PtySize {
            rows: rows.max(2),
            cols: cols.max(2),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())
}

struct Opened {
    pair: PtyPair,
    child: Box<dyn Child + Send + Sync>,
    pid: Option<u32>,
}

fn spawn_on(pair: PtyPair, cmd: CommandBuilder) -> Result<Opened, String> {
    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("spawn failed: {e}"))?;
    let pid = child.process_id();
    Ok(Opened { pair, child, pid })
}

// 直接 spawn：与旧行为一致，命令行里的环境一次给全
fn spawn_direct(
    shell_path: &str,
    cwd: Option<&str>,
    envs: Option<&HashMap<String, String>>,
    zdotdir: Option<&PathBuf>,
    cols: u16,
    rows: u16,
) -> Result<Opened, String> {
    let mut cmd = CommandBuilder::new(shell_path);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "Shell");
    if let Some(envs) = envs {
        for (k, v) in envs {
            cmd.env(k, v);
        }
    }
    if let Some(dir) = zdotdir {
        cmd.env("ZDOTDIR", dir);
        if let Ok(orig) = std::env::var("ZDOTDIR") {
            cmd.env("WARPKIT_ORIG_ZDOTDIR", orig);
        }
    }
    if let Some(dir) = cwd {
        // 还原的旧 tab 可能指向已删除目录；不存在就不传给 spawn，否则直接起不来
        if Path::new(dir).is_dir() {
            cmd.cwd(dir);
        }
    }
    #[cfg(windows)]
    {
        let name = shell_path.to_lowercase();
        if name.contains("powershell") || name.contains("pwsh") {
            cmd.args(["-NoLogo"]);
        }
    }
    let pair = open_pty(cols, rows)?;
    spawn_on(pair, cmd)
}

// tmux 守护：会话名固定 wk-<paneId>，已存在则重连（-A 语义在客户端侧实现），
// 不存在才新建。返回 (Opened, 会话名, 是否重连)
fn spawn_guarded(
    bin: &Path,
    name: &str,
    shell_path: &str,
    cwd: Option<&str>,
    envs: Option<&HashMap<String, String>>,
    zdotdir: Option<&PathBuf>,
    cols: u16,
    rows: u16,
) -> Result<(Opened, String, bool), String> {
    let existed = tmux_has(bin, name);
    if !existed {
        let mut args: Vec<String> = vec![
            "new-session".into(),
            "-d".into(),
            "-s".into(),
            name.into(),
            "-x".into(),
            cols.max(2).to_string(),
            "-y".into(),
            rows.max(2).to_string(),
        ];
        if let Some(dir) = cwd.filter(|d| Path::new(d).is_dir()) {
            args.push("-c".into());
            args.push(dir.into());
        }
        // tmux server 跨应用重启存活，环境不会自动更新；逐会话 -e 覆盖
        args.push("-e".into());
        args.push("COLORTERM=truecolor".into());
        if let Some(dir) = zdotdir {
            args.push("-e".into());
            args.push(format!("ZDOTDIR={}", dir.display()));
            if let Ok(orig) = std::env::var("ZDOTDIR") {
                args.push("-e".into());
                args.push(format!("WARPKIT_ORIG_ZDOTDIR={orig}"));
            }
        }
        if let Some(envs) = envs {
            for (k, v) in envs {
                args.push("-e".into());
                args.push(format!("{k}={v}"));
            }
        }
        args.push("--".into());
        args.push(shell_path.into());
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let out = tmux_run(bin, &arg_refs).ok_or("tmux 无法启动")?;
        if !out.status.success() {
            return Err(format!(
                "tmux 新建会话失败：{}",
                String::from_utf8_lossy(&out.stderr).trim()
            ));
        }
        tmux_setup(bin);
    } else {
        tmux_setup(bin);
        // 上一条生命遗留的客户端（如崩溃后未退出的 attach）先踢掉，避免互抢尺寸
        let _ = tmux_run(bin, &["detach-client", "-s", name]);
    }

    let pair = open_pty(cols, rows)?;
    let mut cmd = CommandBuilder::new(bin);
    cmd.args(["attach-session", "-t", name]);
    // 只作用于 attach 客户端：xterm-wk 无 smcup/rmcup，attach 不进备用屏，
    // 快照补空行后能落进滚屏。条目缺失时静默回落旧行为，绝不影响启动
    match xterm_wk_terminfo_dir() {
        Some(dir) => {
            cmd.env("TERM", "xterm-wk");
            cmd.env("TERMINFO", dir);
        }
        None => {
            cmd.env("TERM", "xterm-256color");
        }
    }
    let opened = spawn_on(pair, cmd)?;
    Ok((opened, name.to_string(), existed))
}

// 重连前抓取 tmux 的历史行（不含当前可视屏）交给前端垫底。
// 历史为空时再抓一次全屏（含可视屏）数非空行：≤1 才允许前端回落写快照，
// 可视屏有残留时不回落，宁可不恢复也不叠字
#[tauri::command]
pub fn pty_reattach_history(pane_id: String) -> ReattachInfo {
    let unavailable = || ReattachInfo {
        kind: "unavailable".into(),
        history: None,
        screen_lines: None,
    };
    let Some(bin) = tmux_bin() else {
        return unavailable();
    };
    if !valid_pane_id(&pane_id) {
        return unavailable();
    }
    let name = session_name(&pane_id);
    if !tmux_has(&bin, &name) {
        return unavailable();
    }
    // 全屏程序（vim/chains 等）在 alt-screen 里，历史无意义，交给 tmux 整屏重绘
    let alt = tmux_run(
        &bin,
        &["display-message", "-p", "-t", &name, "#{alternate_on}"],
    )
    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
    .unwrap_or_default();
    if alt == "1" {
        return ReattachInfo {
            kind: "alt".into(),
            history: None,
            screen_lines: None,
        };
    }
    let history = match tmux_run(
        &bin,
        &[
            "capture-pane", "-p", "-e", "-t", &name, "-S", "-4000", "-E", "-1",
        ],
    ) {
        Some(o) if o.status.success() => Some(o),
        _ => return unavailable(),
    };
    let out = history.unwrap();
    let raw = String::from_utf8_lossy(&out.stdout);
    let cleaned = raw.replace("\r\n", "\n").replace('\r', "");
    if !cleaned.trim().is_empty() {
        let mut norm = String::with_capacity(cleaned.len() + 64);
        for line in cleaned.trim_end_matches('\n').split('\n') {
            norm.push_str(line);
            norm.push_str("\r\n");
        }
        return ReattachInfo {
            kind: "history".into(),
            history: Some(norm),
            screen_lines: None,
        };
    }
    // 护栏 i：全屏 capture（不带 -S/-E，纯文本不计转义）的非空行数
    let screen_lines = tmux_run(&bin, &["capture-pane", "-p", "-t", &name])
        .filter(|o| o.status.success())
        .map(|o| {
            String::from_utf8_lossy(&o.stdout)
                .replace("\r\n", "\n")
                .replace('\r', "")
                .split('\n')
                .filter(|l| !l.trim().is_empty())
                .count()
        });
    ReattachInfo {
        kind: "empty".into(),
        history: None,
        screen_lines,
    }
}

#[tauri::command]
pub fn pty_guard_info(pane_id: String) -> GuardInfo {
    let Some(bin) = tmux_bin() else {
        return GuardInfo {
            available: false,
            alive: false,
        };
    };
    if !valid_pane_id(&pane_id) {
        return GuardInfo {
            available: true,
            alive: false,
        };
    }
    GuardInfo {
        available: true,
        alive: tmux_has(&bin, &session_name(&pane_id)),
    }
}

// 关标签/关窗格时真正回收会话；应用退出不走这里，只 detach
#[tauri::command]
pub fn pty_drop_session(pane_id: String) -> Result<(), String> {
    let Some(bin) = tmux_bin() else {
        return Ok(());
    };
    if !valid_pane_id(&pane_id) {
        return Ok(());
    }
    let _ = tmux_run(&bin, &["kill-session", "-t", &session_name(&pane_id)]);
    Ok(())
}

// 启动时清理不属于当前布局的孤儿会话，返回清理数量
#[tauri::command]
pub fn pty_prune_sessions(keep: Vec<String>) -> Result<usize, String> {
    let Some(bin) = tmux_bin() else {
        return Ok(0);
    };
    let Some(out) = tmux_run(&bin, &["list-sessions", "-F", "#{session_name}"]) else {
        return Ok(0);
    };
    if !out.status.success() {
        return Ok(0);
    }
    let keep_set: HashSet<String> = keep
        .iter()
        .filter(|p| valid_pane_id(p))
        .map(|p| session_name(p))
        .collect();
    let mut killed = 0;
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let name = line.trim();
        if name.starts_with(TMUX_PREFIX) && !keep_set.contains(name) {
            let _ = tmux_run(&bin, &["kill-session", "-t", name]);
            killed += 1;
        }
    }
    Ok(killed)
}

#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    state: State<'_, PtyState>,
    shell: Option<String>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    envs: Option<HashMap<String, String>>,
    pane_id: Option<String>,
    guard: Option<bool>,
) -> Result<SpawnInfo, String> {
    let shell_path = resolve_shell(shell);
    let is_zsh = Path::new(&shell_path)
        .file_name()
        .and_then(|n| n.to_str())
        .map(|n| n == "zsh")
        .unwrap_or(false);
    let zdotdir = if is_zsh { zsh_zdotdir() } else { None };
    let cwd = cwd
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty());

    let pane = pane_id.filter(|p| valid_pane_id(p));
    // 关闭守护只影响新会话:既有 tmux 会话不清理,重新开启后仍可接回
    let want_guard = guard.unwrap_or(true);
    let bin = if want_guard { tmux_bin() } else { None };

    let mut guarded = false;
    let mut reattached = false;
    let mut tmux_session: Option<String> = None;
    let opened = match (pane.as_deref(), bin.as_deref()) {
        (Some(pane), Some(bin)) => {
            let name = session_name(pane);
            match spawn_guarded(
                bin,
                &name,
                &shell_path,
                cwd,
                envs.as_ref(),
                zdotdir.as_ref(),
                cols,
                rows,
            ) {
                Ok((o, n, re)) => {
                    guarded = true;
                    reattached = re;
                    tmux_session = Some(n);
                    o
                }
                // tmux 不可用/创建失败时静默回落到直接 spawn，终端本身不能因此打不开
                Err(_) => spawn_direct(&shell_path, cwd, envs.as_ref(), zdotdir.as_ref(), cols, rows)?,
            }
        }
        _ => spawn_direct(&shell_path, cwd, envs.as_ref(), zdotdir.as_ref(), cols, rows)?,
    };

    let Opened { pair, child, pid } = opened;
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    drop(pair.slave);

    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    self::guard(&state.sessions).insert(
        id,
        Session {
            writer: Arc::new(Mutex::new(writer)),
            master: pair.master,
            child,
            pid,
            tmux_session,
        },
    );

    let sessions = state.sessions.clone();
    let app_handle = app.clone();
    std::thread::spawn(move || {
        let b64 = base64::engine::general_purpose::STANDARD;
        let mut buf = [0u8; 8192];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let payload = OutputPayload {
                        id,
                        data: b64.encode(&buf[..n]),
                    };
                    if app_handle.emit("pty-output", payload).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        // 先摘出会话再释放锁：wait() 可能阻塞，不能持有全局锁等待
        let session = self::guard(&sessions).remove(&id);
        let code = session
            .and_then(|mut s| s.child.wait().ok())
            .map(|st| st.exit_code() as i32);
        let _ = app_handle.emit("pty-exit", ExitPayload { id, code });
    });

    Ok(SpawnInfo {
        id,
        guarded,
        reattached,
    })
}

#[tauri::command]
pub fn pty_write(state: State<'_, PtyState>, id: u32, data: String) -> Result<(), String> {
    // 只在取 writer 时短暂持全局锁，实际写入在锁外：
    // 某个写阻塞的会话不能拖住其它会话的输入
    let writer = {
        let map = guard(&state.sessions);
        map.get(&id)
            .map(|s| s.writer.clone())
            .ok_or_else(|| format!("session {id} not found"))?
    };
    let mut w = guard(&writer);
    w.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    w.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_resize(state: State<'_, PtyState>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let map = guard(&state.sessions);
    let session = map
        .get(&id)
        .ok_or_else(|| format!("session {id} not found"))?;
    session
        .master
        .resize(PtySize {
            rows: rows.max(2),
            cols: cols.max(2),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_kill(state: State<'_, PtyState>, id: u32) -> Result<(), String> {
    // 锁外 kill/wait，避免阻塞其它会话的读写。
    // tmux 模式下这里只是断开客户端，会话本体保留（关标签请走 pty_drop_session）
    let session = guard(&state.sessions).remove(&id);
    if let Some(mut session) = session {
        let _ = session.child.kill();
        let _ = session.child.wait();
    }
    Ok(())
}

#[tauri::command]
pub fn pty_list(state: State<'_, PtyState>) -> Vec<u32> {
    guard(&state.sessions).keys().copied().collect()
}

#[tauri::command]
pub async fn pty_cwd(state: State<'_, PtyState>, id: u32) -> Result<Option<String>, String> {
    let (pid, tmux_name) = {
        let map = guard(&state.sessions);
        map.get(&id)
            .map(|s| (s.pid, s.tmux_session.clone()))
            .unwrap_or((None, None))
    };
    // tmux 会话里工作目录以服务器记录的为准（OSC 7 未透传时的兜底）
    if let Some(name) = tmux_name {
        if let Some(bin) = tmux_bin() {
            if let Some(out) = tmux_run(
                &bin,
                &["display-message", "-p", "-t", &name, "#{pane_current_path}"],
            ) {
                if out.status.success() {
                    let p = String::from_utf8_lossy(&out.stdout).trim().to_string();
                    if !p.is_empty() {
                        return Ok(Some(p));
                    }
                }
            }
        }
    }
    let Some(pid) = pid else {
        return Ok(None);
    };
    #[cfg(target_os = "linux")]
    {
        Ok(std::fs::read_link(format!("/proc/{pid}/cwd"))
            .ok()
            .map(|p| p.to_string_lossy().into_owned()))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let out = std::process::Command::new("lsof")
            .args(["-a", "-p", &pid.to_string(), "-d", "cwd", "-Fn"])
            .output();
        Ok(out.ok().and_then(|o| {
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .find_map(|l| l.strip_prefix('n').filter(|p| !p.is_empty()).map(str::to_string))
        }))
    }
}

#[tauri::command]
pub fn home_dir() -> Option<String> {
    std::env::var("HOME")
        .ok()
        .or_else(|| std::env::var("USERPROFILE").ok())
}
