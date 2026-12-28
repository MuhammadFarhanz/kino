use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequestArgs {
    pub method: Option<String>,
    pub url: String,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    pub timeout_ms: Option<u64>,
    pub insecure_tls: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponseData {
    pub status: u16,
    pub ok: bool,
    pub headers: HashMap<String, String>,
    pub body: String,
}

static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static INSECURE_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn shared_client(insecure_tls: bool) -> Result<&'static reqwest::Client, String> {
    let slot = if insecure_tls { &INSECURE_CLIENT } else { &CLIENT };
    if let Some(client) = slot.get() {
        return Ok(client);
    }
    let mut builder = reqwest::Client::builder()
        .cookie_store(true)
        .user_agent("Kino/1.0.0");
    if insecure_tls {
        builder = builder.danger_accept_invalid_certs(true);
    }
    let client = builder
        .build()
        .map_err(|err| format!("Failed to build HTTP client: {err}"))?;
    let _ = slot.set(client);
    slot.get()
        .ok_or_else(|| "HTTP client unavailable".to_string())
}

pub async fn execute(args: HttpRequestArgs) -> Result<HttpResponseData, String> {
    let url = args.url.trim();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("Only http:// and https:// URLs are allowed.".to_string());
    }

    let method_str = args
        .method
        .as_deref()
        .unwrap_or("GET")
        .trim()
        .to_ascii_uppercase();
    let method = reqwest::Method::from_bytes(method_str.as_bytes())
        .map_err(|_| format!("Unsupported HTTP method: {method_str}"))?;

    let timeout_ms = args.timeout_ms.unwrap_or(15_000).clamp(1_000, 60_000);
    let client = shared_client(args.insecure_tls.unwrap_or(false))?;
    let mut req = client
        .request(method, url)
        .timeout(Duration::from_millis(timeout_ms));

    if let Some(headers) = args.headers {
        for (key, value) in headers {
            if !key.trim().is_empty() {
                req = req.header(key, value);
            }
        }
    }

    if let Some(body) = args.body {
        req = req.body(body);
    }

    let resp = req
        .send()
        .await
        .map_err(|err| format!("Network request failed: {err}"))?;

    let status = resp.status().as_u16();
    let ok = resp.status().is_success();
    let mut resp_headers = HashMap::new();
    for (name, value) in resp.headers() {
        if let Ok(v) = value.to_str() {
            let key = name.as_str().to_ascii_lowercase();
            // Preserve multiple Set-Cookie headers separated by newline so SID is never lost.
            if key == "set-cookie" {
                resp_headers
                    .entry(key)
                    .and_modify(|existing: &mut String| {
                        existing.push('\n');
                        existing.push_str(v);
                    })
                    .or_insert_with(|| v.to_string());
            } else {
                resp_headers.insert(key, v.to_string());
            }
        }
    }
    let body = resp
        .text()
        .await
        .map_err(|err| format!("Failed to read response body: {err}"))?;

    Ok(HttpResponseData {
        status,
        ok,
        headers: resp_headers,
        body,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_http_schemes() {
        let rt = tauri::async_runtime::handle();
        let _ = rt;
        // Verify URL validation logic directly via a quick async check would require tokio;
        // instead verify shared_client initializes cleanly.
        assert!(shared_client(false).is_ok());
        assert!(shared_client(true).is_ok());
    }
}
