use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::ipc::Channel;

// 流式增量：每段 delta 通过 IPC Channel 推给前端逐字渲染
#[derive(Clone, Serialize)]
pub struct AiChunk {
    pub delta: String,
}

// 按字符边界截断：错误体常是中文，按字节切会 panic
fn truncate(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((idx, _)) => format!("{}…", &s[..idx]),
        None => s.to_string(),
    }
}

enum SseEvent {
    Done,
    Delta(String),
}

// 解析一行 SSE：只认 data: 负载，注释/心跳/坏行一律忽略
fn parse_sse_line(line: &str) -> Option<SseEvent> {
    let payload = line.trim().strip_prefix("data:")?.trim();
    if payload.is_empty() {
        return None;
    }
    if payload == "[DONE]" {
        return Some(SseEvent::Done);
    }
    let v: Value = serde_json::from_str(payload).ok()?;
    let delta = v["choices"][0]["delta"]["content"].as_str()?;
    if delta.is_empty() {
        None
    } else {
        Some(SseEvent::Delta(delta.to_string()))
    }
}

// 处理一行；返回 true 表示流已结束
fn handle_line(line: &str, acc: &mut String, on_event: &Channel<AiChunk>) -> bool {
    match parse_sse_line(line) {
        Some(SseEvent::Done) => true,
        Some(SseEvent::Delta(delta)) => {
            acc.push_str(&delta);
            let _ = on_event.send(AiChunk { delta });
            false
        }
        None => false,
    }
}

#[tauri::command]
pub async fn ai_chat(
    endpoint: String,
    key: String,
    model: String,
    messages: Value,
    on_event: Channel<AiChunk>,
) -> Result<String, String> {
    let mut url = endpoint.trim().trim_end_matches('/').to_string();
    if !url.ends_with("/chat/completions") {
        url.push_str("/chat/completions");
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let resp = client
        .post(&url)
        .header("Authorization", format!("Bearer {key}"))
        .json(&json!({
            "model": model,
            "messages": messages,
            "stream": true,
        }))
        .send()
        .await
        .map_err(|e| format!("请求失败：{e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        return Err(format!("HTTP {}：{}", status.as_u16(), truncate(&text, 400)));
    }

    let is_sse = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.contains("text/event-stream"))
        .unwrap_or(false);

    // 兼容忽略 stream 参数、直接返回普通 JSON 的实现
    if !is_sse {
        let text = resp
            .text()
            .await
            .map_err(|e| format!("读取响应失败：{e}"))?;
        let v: Value = serde_json::from_str(&text)
            .map_err(|e| format!("响应不是合法 JSON：{e}"))?;
        let content = v["choices"][0]["message"]["content"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| format!("响应里没有 content：{}", truncate(&text, 400)))?;
        let _ = on_event.send(AiChunk {
            delta: content.to_string(),
        });
        return Ok(content.to_string());
    }

    let mut acc = String::new();
    let mut buf: Vec<u8> = Vec::new();
    let mut stream = resp.bytes_stream();
    'outer: while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("读取流失败：{e}"))?;
        buf.extend_from_slice(&chunk);
        // 先按字节找换行再转字符串：多字节 UTF-8 可能被网络 chunk 截断
        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            if handle_line(&String::from_utf8_lossy(&line), &mut acc, &on_event) {
                break 'outer;
            }
        }
    }
    if !buf.is_empty() {
        handle_line(&String::from_utf8_lossy(&buf), &mut acc, &on_event);
    }
    if acc.is_empty() {
        return Err("响应里没有内容".into());
    }
    Ok(acc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_openai_delta() {
        let line = r#"data: {"choices":[{"delta":{"content":"你好"}}]}"#;
        match parse_sse_line(line) {
            Some(SseEvent::Delta(d)) => assert_eq!(d, "你好"),
            _ => panic!("expected delta"),
        }
    }

    #[test]
    fn detects_done() {
        assert!(matches!(
            parse_sse_line("data: [DONE]"),
            Some(SseEvent::Done)
        ));
    }

    #[test]
    fn ignores_noise() {
        assert!(parse_sse_line(": keep-alive").is_none());
        assert!(parse_sse_line("data: ").is_none());
        assert!(parse_sse_line(r#"data: {"choices":[]}"#).is_none());
        assert!(parse_sse_line(r#"data: {"choices":[{"delta":{}}]}"#).is_none());
        assert!(parse_sse_line("data: {bad json").is_none());
    }
}
