use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use tauri::{AppHandle, Manager};

// 单文件上限：序列化 3000 行典型只有几百 KB，超过说明内容异常（或整屏二进制垃圾），拒收
const MAX_BYTES: usize = 12 * 1024 * 1024;
// 过期文件清理周期；关标签时没来得及删的孤儿文件最终也会被回收
const TTL: Duration = Duration::from_secs(7 * 24 * 3600);

static CLEANED: AtomicBool = AtomicBool::new(false);

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn scrollback_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("取配置目录失败：{e}"))?
        .join("scrollback");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建滚屏目录失败：{e}"))?;
    Ok(dir)
}

fn file_for(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("非法窗格 id".into());
    }
    Ok(scrollback_dir(app)?.join(format!("{id}.txt")))
}

fn cleanup_stale(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let stale = meta
            .modified()
            .ok()
            .and_then(|m| now.duration_since(m).ok())
            .map(|d| d > TTL)
            .unwrap_or(false);
        if stale {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

// 进程内只清一次；放在读路径上，首次恢复时顺带回收过期文件
fn cleanup_once(app: &AppHandle) {
    if CLEANED.swap(true, Ordering::Relaxed) {
        return;
    }
    if let Ok(dir) = scrollback_dir(app) {
        cleanup_stale(&dir);
    }
}

#[tauri::command(async)]
pub fn scrollback_load(app: AppHandle, id: String) -> Result<Option<String>, String> {
    cleanup_once(&app);
    let path = file_for(&app, &id)?;
    match std::fs::read_to_string(&path) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取滚屏失败：{e}")),
    }
}

#[tauri::command(async)]
pub fn scrollback_save(app: AppHandle, id: String, data: String) -> Result<(), String> {
    if data.len() > MAX_BYTES {
        return Err("滚屏内容过大，已跳过本轮保存".into());
    }
    let path = file_for(&app, &id)?;
    // 临时文件带随机后缀再 rename：并发保存（debounce 与卸载落盘撞车）不会互相截断
    let tmp = path.with_extension(format!(
        "tmp-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    std::fs::write(&tmp, data.as_bytes()).map_err(|e| format!("保存滚屏失败：{e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("保存滚屏失败：{e}")
    })
}

#[tauri::command(async)]
pub fn scrollback_drop(app: AppHandle, id: String) -> Result<(), String> {
    let path = file_for(&app, &id)?;
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除滚屏失败：{e}")),
    }
}
