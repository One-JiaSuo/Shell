//! 在系统默认浏览器打开链接。
//!
//! Tauri 默认不允许 `window.open` 直达系统浏览器，终端里的链接点击
//! 只能走系统 opener。仅放行 http/https，避免被任意 scheme 拉起。

#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    let u = url.trim();
    if !(u.starts_with("http://") || u.starts_with("https://")) {
        return Err("只允许打开 http/https 链接".into());
    }
    open_external(u)
}

#[cfg(target_os = "macos")]
fn open_external(url: &str) -> Result<(), String> {
    std::process::Command::new("open")
        .arg(url)
        .status()
        .map(|_| ())
        .map_err(|e| format!("打开链接失败：{e}"))
}

#[cfg(target_os = "windows")]
fn open_external(url: &str) -> Result<(), String> {
    // 走 ShellExecute 而非 `cmd /C start`：命令经 cmd 解析时 URL 里的 & ^ | 会被当元字符
    std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", url])
        .status()
        .map(|_| ())
        .map_err(|e| format!("打开链接失败：{e}"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn open_external(url: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .status()
        .map(|_| ())
        .map_err(|e| format!("打开链接失败：{e}"))
}
