use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NativeHttpRequest {
    url: String,
    method: Option<String>,
    headers: Option<HashMap<String, String>>,
    body: Option<String>,
    timeout_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeHttpResponse {
    status: u16,
    ok: bool,
    body: String,
}

#[tauri::command]
async fn native_http_request(req: NativeHttpRequest) -> Result<NativeHttpResponse, String> {
    let url = req.url.trim().to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("URL không hợp lệ — chỉ hỗ trợ http:// hoặc https://.".to_string());
    }

    let timeout = Duration::from_millis(req.timeout_ms.unwrap_or(60_000).clamp(3_000, 180_000));
    let client = reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|e| format!("Không khởi tạo được kết nối HTTP nội bộ: {e}"))?;

    let method_str = req.method.unwrap_or_else(|| "GET".to_string()).to_uppercase();
    let method = reqwest::Method::from_bytes(method_str.as_bytes())
        .map_err(|e| format!("Phương thức HTTP không hợp lệ: {e}"))?;

    let mut builder = client.request(method, &url);
    if let Some(headers) = req.headers {
        for (k, v) in headers {
            if !k.trim().is_empty() {
                builder = builder.header(k.trim(), v);
            }
        }
    }
    if let Some(body) = req.body {
        builder = builder.body(body);
    }

    let response = builder
        .send()
        .await
        .map_err(|e| format!("Lỗi kết nối tới {url}: {e}"))?;

    let status = response.status().as_u16();
    let ok = response.status().is_success();
    let body = response
        .text()
        .await
        .map_err(|e| format!("Lỗi đọc phản hồi từ máy chủ AI: {e}"))?;

    Ok(NativeHttpResponse { status, ok, body })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![native_http_request])
        .run(tauri::generate_context!())
        .expect("error while running NCH-AgentTranslate desktop application");
}
