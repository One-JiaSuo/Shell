use serde::Serialize;
use std::path::PathBuf;

#[derive(Serialize)]
pub struct HistoryEntry {
    cwd: String,
    ts: u64,
    cmd: String,
}

fn history_path() -> PathBuf {
    let base = std::env::var("XDG_STATE_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".into());
            PathBuf::from(home).join(".local/state")
        });
    base.join("warpkit").join("history.tsv")
}

fn parse_history(limit: usize) -> Result<Vec<HistoryEntry>, String> {
    let raw = match std::fs::read_to_string(history_path()) {
        Ok(s) => s,
        Err(_) => return Ok(Vec::new()),
    };
    let lines: Vec<&str> = raw.lines().filter(|l| !l.is_empty()).collect();
    let start = lines.len().saturating_sub(limit);
    let mut out = Vec::with_capacity(lines.len() - start);
    for line in &lines[start..] {
        let mut it = line.splitn(3, '\t');
        let cwd = it.next().unwrap_or("");
        let ts = it.next().unwrap_or("0").parse::<u64>().unwrap_or(0);
        let cmd = it.next().unwrap_or("");
        if cmd.is_empty() {
            continue;
        }
        out.push(HistoryEntry {
            cwd: cwd.to_string(),
            ts,
            cmd: cmd.to_string(),
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn read_history(limit: Option<usize>) -> Result<Vec<HistoryEntry>, String> {
    let limit = limit.unwrap_or(4000).min(20000);
    // 历史文件可能有几万行，读文件+解析放到阻塞线程，别卡 async 运行时
    tauri::async_runtime::spawn_blocking(move || parse_history(limit))
        .await
        .map_err(|e| format!("读取历史失败：{e}"))?
}
