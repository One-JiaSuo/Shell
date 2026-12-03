//! 读取系统剪贴板中的文件 / 文件夹路径。
//!
//! Web 层拿不到 Finder 复制文件的真实路径（只给出文件名或空文本），
//! 只能由后端读 NSPasteboard。普通文本的剪贴板返回空数组，不会误判。

/// 返回剪贴板中文件 / 文件夹的绝对路径；非文件剪贴板返回空。
#[tauri::command]
pub fn clipboard_file_paths() -> Vec<String> {
    imp::file_paths()
}

#[cfg(target_os = "macos")]
mod imp {
    use std::process::Command;

    // 只读 NSPasteboardTypeFileURL 类；普通文本 / 空剪贴板得到空数组。
    // 走 JXA 而不是 AppleScript：多次复制时 furl 转换会失败，
    // NSURL 的 readObjects 才能稳定拿到全部路径。
    const SCRIPT: &str = r#"
ObjC.import('AppKit')
var pb = $.NSPasteboard.generalPasteboard
var urls = pb.readObjectsForClassesOptions(
  $.NSArray.arrayWithObject($.NSURL),
  $.NSDictionary.dictionaryWithObjectForKey($.NSNumber.numberWithBool(true), 'NSPasteboardURLReadingFileURLsOnlyKey')
)
var paths = []
var count = urls && urls.count ? urls.count : 0
for (var i = 0; i < count; i++) {
  var p = ObjC.unwrap(urls.objectAtIndex(i).path)
  if (p) paths.push(p)
}
JSON.stringify(paths)
"#;

    pub fn file_paths() -> Vec<String> {
        let out = Command::new("osascript")
            .args(["-l", "JavaScript", "-e", SCRIPT])
            .output();
        let Ok(out) = out else {
            return Vec::new();
        };
        if !out.status.success() {
            return Vec::new();
        }
        serde_json::from_slice::<Vec<String>>(&out.stdout).unwrap_or_default()
    }
}

#[cfg(not(target_os = "macos"))]
mod imp {
    pub fn file_paths() -> Vec<String> {
        Vec::new()
    }
}
