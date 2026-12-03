use tauri::{AppHandle, Manager};

fn drive_file(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("取配置目录失败：{e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建配置目录失败：{e}"))?;
    Ok(dir.join("drive.json"))
}

#[tauri::command]
pub fn drive_load(app: AppHandle) -> Result<Option<String>, String> {
    let path = drive_file(&app)?;
    match std::fs::read_to_string(&path) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取工作区失败：{e}")),
    }
}

#[tauri::command]
pub fn drive_save(app: AppHandle, content: String) -> Result<String, String> {
    let path = drive_file(&app)?;
    // 先写临时文件再 rename：写到一半崩溃也不会留下半截 JSON
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, &content).map_err(|e| format!("保存工作区失败：{e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("保存工作区失败：{e}")
    })?;
    Ok(path.display().to_string())
}
