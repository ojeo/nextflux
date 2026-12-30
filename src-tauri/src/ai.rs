use crate::credentials;
use crate::portable::PortableState;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_TYPE};
use reqwest::redirect::Policy;
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::State;
use url::Url;

const MAX_URL_BYTES: usize = 4096;
const MAX_BODY_BYTES: usize = 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MAX_API_KEY_BYTES: usize = 8192;
const MAX_MESSAGES: usize = 16;
const MAX_MODEL_BYTES: usize = 256;
const CONNECT_TIMEOUT_MS: u64 = 15_000;
const TEST_TIMEOUT_MS: u64 = 60_000;
const STREAM_TIMEOUT_MS: u64 = 300_000;
const MIN_TIMEOUT_MS: u64 = 5_000;
const MAX_TIMEOUT_MS: u64 = 600_000;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct AiMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatArgs {
    pub base_url: String,
    pub model: String,
    pub messages: Vec<AiMessage>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f64>,
    /// Explicit key for the "save" connection test before the key is stored.
    /// Chat requests ignore this field and always read the DPAPI key.
    pub api_key: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamEvent {
    pub kind: &'static str,
    pub text: String,
}

/// Builds the OpenAI-compatible chat completions endpoint from the configured
/// base URL (for example `http://127.0.0.1:8790/v1`).
pub fn build_chat_url(base_url: &str) -> Result<Url, String> {
    let trimmed = base_url.trim();
    if trimmed.is_empty() {
        return Err("invalid_ai_url: AI Base URL 不能为空".to_string());
    }
    if trimmed.len() > MAX_URL_BYTES {
        return Err("invalid_ai_url: AI Base URL 过长".to_string());
    }
    let base = Url::parse(trimmed).map_err(|_| {
        "invalid_ai_url: AI Base URL 格式无效，示例：http://127.0.0.1:8790/v1".to_string()
    })?;
    if !matches!(base.scheme(), "http" | "https") || base.host_str().is_none() {
        return Err("invalid_ai_url: AI Base URL 必须是 HTTP 或 HTTPS 地址".to_string());
    }
    if !base.username().is_empty() || base.password().is_some() {
        return Err("invalid_ai_url: AI Base URL 不能内嵌用户名或密码".to_string());
    }
    if base.query().is_some() || base.fragment().is_some() {
        return Err("invalid_ai_url: AI Base URL 不能包含查询参数或片段".to_string());
    }
    let endpoint = format!("{}/chat/completions", trimmed.trim_end_matches('/'));
    let url = Url::parse(&endpoint).map_err(|_| "invalid_ai_url: AI Base URL 格式无效".to_string())?;
    if url.as_str().len() > MAX_URL_BYTES {
        return Err("invalid_ai_url: AI 请求地址过长".to_string());
    }
    Ok(url)
}

pub fn build_body(args: &AiChatArgs, stream: bool) -> Result<String, String> {
    let model = args.model.trim();
    if model.is_empty() || model.len() > MAX_MODEL_BYTES {
        return Err("invalid_ai_request: 请填写有效的模型名称".to_string());
    }
    if args.messages.is_empty() || args.messages.len() > MAX_MESSAGES {
        return Err("invalid_ai_request: AI 请求消息数量无效".to_string());
    }
    for message in &args.messages {
        if !matches!(message.role.as_str(), "system" | "user" | "assistant") {
            return Err("invalid_ai_request: AI 请求包含不支持的消息角色".to_string());
        }
        if message.content.is_empty() {
            return Err("invalid_ai_request: AI 请求消息内容不能为空".to_string());
        }
    }
    let mut body = serde_json::json!({
        "model": model,
        "messages": args.messages,
        "stream": stream,
    });
    if let Some(max_tokens) = args.max_tokens {
        if max_tokens == 0 || max_tokens > 32_768 {
            return Err("invalid_ai_request: max_tokens 超出允许范围".to_string());
        }
        body["max_tokens"] = serde_json::json!(max_tokens);
    }
    if let Some(temperature) = args.temperature {
        if !temperature.is_finite() || !(0.0..=2.0).contains(&temperature) {
            return Err("invalid_ai_request: temperature 超出允许范围".to_string());
        }
        body["temperature"] = serde_json::json!(temperature);
    }
    let serialized = serde_json::to_string(&body)
        .map_err(|error| format!("ai_request_encode_failed: {error}"))?;
    if serialized.len() > MAX_BODY_BYTES {
        return Err("ai_request_too_large: AI 请求体超过 1 MB 上限".to_string());
    }
    Ok(serialized)
}

fn resolve_api_key(
    state: &PortableState,
    explicit_key: Option<&str>,
    allow_explicit: bool,
) -> Result<String, String> {
    let key = if allow_explicit {
        match explicit_key.map(str::trim).filter(|value| !value.is_empty()) {
            Some(value) => value.to_string(),
            None => credentials::load_ai_key(&state.credentials_dir)?.unwrap_or_default(),
        }
    } else {
        credentials::load_ai_key(&state.credentials_dir)?.unwrap_or_default()
    };
    let key = key.trim().to_string();
    if key.is_empty() {
        return Err(
            "ai_credential_unavailable: 未找到 AI API Key，请在“设置 → AI”中填写并保存".to_string(),
        );
    }
    if key.len() > MAX_API_KEY_BYTES {
        return Err("ai_credential_invalid: API Key 过长".to_string());
    }
    Ok(key)
}

fn build_client(base: &Url, timeout_ms: u64) -> Result<Client, String> {
    let original_scheme = base.scheme().to_string();
    let original_host = base.host_str().unwrap_or_default().to_ascii_lowercase();
    let original_port = base.port_or_known_default();
    let policy = Policy::custom(move |attempt| {
        if attempt.previous().len() >= 5 {
            return attempt.stop();
        }
        let target = attempt.url();
        let same_host = target
            .host_str()
            .map(|host| host.eq_ignore_ascii_case(&original_host))
            .unwrap_or(false);
        let same_origin = same_host
            && target.scheme() == original_scheme
            && target.port_or_known_default() == original_port;
        // Allow an HTTP -> HTTPS upgrade on the same host, but never forward
        // the API key to another host.
        let upgrade = same_host && original_scheme == "http" && target.scheme() == "https";
        if same_origin || upgrade {
            attempt.follow()
        } else {
            attempt.stop()
        }
    });
    Client::builder()
        .redirect(policy)
        .connect_timeout(Duration::from_millis(CONNECT_TIMEOUT_MS))
        .timeout(Duration::from_millis(timeout_ms))
        .user_agent(format!("Nextflux-Desktop/{}", crate::portable::APP_VERSION))
        .build()
        .map_err(|error| format!("ai_client_failed: 无法初始化 AI HTTP 客户端（{error}）"))
}

fn classify_reqwest_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "ai_timeout: AI 请求超时，请检查网络或服务响应".to_string()
    } else if error.is_connect() {
        format!(
            "ai_connect: 无法连接到 AI 服务（{}）",
            error.without_url()
        )
    } else if error.is_redirect() {
        "ai_redirect_blocked: AI 服务重定向被阻止".to_string()
    } else {
        format!("ai_request_failed: AI 请求失败（{}）", error.without_url())
    }
}

fn http_error(status: StatusCode, body: &[u8]) -> String {
    if let Ok(value) = serde_json::from_slice::<serde_json::Value>(body) {
        for pointer in ["/error/message", "/message", "/error"] {
            if let Some(message) = value
                .pointer(pointer)
                .and_then(|item| item.as_str())
                .map(str::trim)
                .filter(|message| !message.is_empty())
            {
                return format!("ai_http_error: {message}");
            }
        }
    }
    let text = String::from_utf8_lossy(body);
    let trimmed: String = text.trim().chars().take(300).collect();
    if trimmed.is_empty() {
        format!("ai_http_error: API error: {}", status.as_u16())
    } else {
        format!("ai_http_error: API error: {}（{trimmed}）", status.as_u16())
    }
}

async fn read_limited(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, String> {
    if let Some(length) = response.content_length() {
        if length > limit as u64 {
            return Err("ai_response_too_large: AI 服务响应过大".to_string());
        }
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(classify_reqwest_error)? {
        if body.len() + chunk.len() > limit {
            return Err("ai_response_too_large: AI 服务响应过大".to_string());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

async fn send_chat(
    state: &PortableState,
    args: &AiChatArgs,
    stream: bool,
    allow_explicit_key: bool,
) -> Result<reqwest::Response, String> {
    let base = build_chat_url(&args.base_url)?;
    let body = build_body(args, stream)?;
    let api_key = resolve_api_key(state, args.api_key.as_deref(), allow_explicit_key)?;
    let default_timeout = if stream { STREAM_TIMEOUT_MS } else { TEST_TIMEOUT_MS };
    let timeout_ms = args
        .timeout_ms
        .unwrap_or(default_timeout)
        .clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
    let client = build_client(&base, timeout_ms)?;
    let auth = HeaderValue::from_str(&format!("Bearer {api_key}"))
        .map_err(|_| "ai_credential_invalid: API Key 含无效字符".to_string())?;
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(
        ACCEPT,
        HeaderValue::from_static(if stream {
            "text/event-stream"
        } else {
            "application/json"
        }),
    );
    headers.insert(AUTHORIZATION, auth);
    client
        .post(base)
        .headers(headers)
        .body(body)
        .send()
        .await
        .map_err(classify_reqwest_error)
}

/// Verifies the AI endpoint / model / key with a minimal non-streaming request.
/// Runs through the native HTTP client so the WebView CORS policy never applies.
#[tauri::command]
pub async fn ai_chat_test(state: State<'_, PortableState>, args: AiChatArgs) -> Result<(), String> {
    let response = send_chat(&state, &args, false, true).await?;
    let status = response.status();
    let body = read_limited(response, MAX_RESPONSE_BYTES).await?;
    if !status.is_success() {
        return Err(http_error(status, &body));
    }
    serde_json::from_slice::<serde_json::Value>(&body).map_err(|_| {
        "ai_invalid_response: AI 服务返回的不是有效 JSON，请检查 Base URL 是否正确".to_string()
    })?;
    state
        .logger
        .info(&format!("AI connection test succeeded (HTTP {})", status.as_u16()));
    Ok(())
}

/// Streams raw OpenAI-compatible SSE text chunks to the WebView through a Tauri
/// channel. The API key is read from DPAPI inside Rust and never travels from
/// JavaScript, and the request bypasses browser CORS entirely.
#[tauri::command]
pub async fn ai_chat_stream(
    state: State<'_, PortableState>,
    args: AiChatArgs,
    on_event: Channel<AiStreamEvent>,
) -> Result<(), String> {
    let mut response = send_chat(&state, &args, true, false).await?;
    let status = response.status();
    if !status.is_success() {
        let body = read_limited(response, MAX_RESPONSE_BYTES).await?;
        return Err(http_error(status, &body));
    }
    state
        .logger
        .info(&format!("native AI chat stream started (HTTP {})", status.as_u16()));
    let mut decoder = Utf8StreamDecoder::default();
    let mut total = 0usize;
    let stream_closed = "ai_stream_closed: 页面已关闭，AI 流式响应中止".to_string();
    loop {
        let chunk = response.chunk().await.map_err(classify_reqwest_error)?;
        let Some(bytes) = chunk else {
            break;
        };
        total += bytes.len();
        if total > MAX_RESPONSE_BYTES {
            return Err("ai_response_too_large: AI 服务响应过大".to_string());
        }
        let text = decoder.push(&bytes);
        if !text.is_empty() {
            on_event
                .send(AiStreamEvent { kind: "chunk", text })
                .map_err(|_| stream_closed.clone())?;
        }
    }
    let tail = decoder.finish();
    if !tail.is_empty() {
        on_event
            .send(AiStreamEvent { kind: "chunk", text: tail })
            .map_err(|_| stream_closed.clone())?;
    }
    on_event
        .send(AiStreamEvent { kind: "done", text: String::new() })
        .map_err(|_| stream_closed)?;
    Ok(())
}

/// Incrementally decodes UTF-8 so multi-byte characters split across network
/// chunks are never corrupted.
#[derive(Default)]
struct Utf8StreamDecoder {
    pending: Vec<u8>,
}

impl Utf8StreamDecoder {
    fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        loop {
            match std::str::from_utf8(&self.pending) {
                Ok(text) => {
                    out.push_str(text);
                    self.pending.clear();
                    break;
                }
                Err(error) => {
                    let valid = error.valid_up_to();
                    if valid > 0 {
                        if let Ok(text) = std::str::from_utf8(&self.pending[..valid]) {
                            out.push_str(text);
                        }
                    }
                    match error.error_len() {
                        Some(invalid_len) => {
                            out.push('\u{FFFD}');
                            self.pending.drain(..valid + invalid_len);
                            if self.pending.is_empty() {
                                break;
                            }
                        }
                        None => {
                            self.pending.drain(..valid);
                            break;
                        }
                    }
                }
            }
        }
        out
    }

    fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let text = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_args(base_url: &str) -> AiChatArgs {
        AiChatArgs {
            base_url: base_url.to_string(),
            model: "test-model".to_string(),
            messages: vec![AiMessage {
                role: "user".to_string(),
                content: "hi".to_string(),
            }],
            max_tokens: None,
            temperature: None,
            api_key: None,
            timeout_ms: None,
        }
    }

    #[test]
    fn builds_chat_endpoint_from_base_url() {
        assert_eq!(
            build_chat_url("http://127.0.0.1:8790/v1").unwrap().as_str(),
            "http://127.0.0.1:8790/v1/chat/completions"
        );
        assert_eq!(
            build_chat_url(" https://api.example.com/v1/ ").unwrap().as_str(),
            "https://api.example.com/v1/chat/completions"
        );
        assert_eq!(
            build_chat_url("https://api.example.com").unwrap().as_str(),
            "https://api.example.com/chat/completions"
        );
        for bad in [
            "",
            "ftp://example.com/v1",
            "http://user:pass@example.com/v1",
            "https://example.com/v1?x=1",
            "https://example.com/v1#frag",
            "not a url",
        ] {
            assert!(build_chat_url(bad).is_err(), "expected error for {bad}");
        }
    }

    #[test]
    fn builds_openai_compatible_body_and_validates_fields() {
        let mut args = sample_args("http://127.0.0.1:8790/v1");
        args.max_tokens = Some(1);
        args.temperature = Some(0.3);
        let body: serde_json::Value = serde_json::from_str(&build_body(&args, true).unwrap()).unwrap();
        assert_eq!(body["model"], "test-model");
        assert_eq!(body["stream"], true);
        assert_eq!(body["max_tokens"], 1);
        assert_eq!(body["messages"][0]["role"], "user");
        assert!(body.get("temperature").is_some());

        let mut invalid = sample_args("http://127.0.0.1:8790/v1");
        invalid.model = "  ".to_string();
        assert!(build_body(&invalid, true).is_err());
        let mut invalid = sample_args("http://127.0.0.1:8790/v1");
        invalid.messages.clear();
        assert!(build_body(&invalid, true).is_err());
        let mut invalid = sample_args("http://127.0.0.1:8790/v1");
        invalid.messages[0].role = "tool".to_string();
        assert!(build_body(&invalid, true).is_err());
        let mut invalid = sample_args("http://127.0.0.1:8790/v1");
        invalid.temperature = Some(f64::NAN);
        assert!(build_body(&invalid, true).is_err());
    }

    #[test]
    fn extracts_provider_error_messages() {
        let body = br#"{"error":{"message":"invalid gateway api key","type":"invalid_request_error"}}"#;
        assert_eq!(
            http_error(StatusCode::UNAUTHORIZED, body),
            "ai_http_error: invalid gateway api key"
        );
        assert_eq!(
            http_error(StatusCode::BAD_GATEWAY, b"upstream down"),
            "ai_http_error: API error: 502（upstream down）"
        );
        assert_eq!(
            http_error(StatusCode::INTERNAL_SERVER_ERROR, b""),
            "ai_http_error: API error: 500"
        );
    }

    #[test]
    fn utf8_stream_decoder_reassembles_split_characters() {
        let text = "data: 你好，AI 摘要\n\n";
        let bytes = text.as_bytes();
        let mut decoder = Utf8StreamDecoder::default();
        let mut out = String::new();
        for chunk in bytes.chunks(1) {
            out.push_str(&decoder.push(chunk));
        }
        out.push_str(&decoder.finish());
        assert_eq!(out, text);
        assert!(!out.contains('\u{FFFD}'));
    }

    #[test]
    fn utf8_stream_decoder_replaces_invalid_bytes() {
        let mut decoder = Utf8StreamDecoder::default();
        assert_eq!(decoder.push(b"ok\xff"), "ok\u{FFFD}");
        assert_eq!(decoder.finish(), "");
    }
}
