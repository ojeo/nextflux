use crate::credentials::{self, StoredCredential};
use crate::portable::PortableState;
use base64::Engine;
use reqwest::header::{HeaderName, HeaderValue};
use reqwest::redirect::Policy;
use reqwest::{Client, Method};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::State;
use tokio_util::sync::CancellationToken;
use url::Url;

const MAX_BODY_BYTES: usize = 5 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 50 * 1024 * 1024;
const MAX_URL_BYTES: usize = 8192;
const LOGIN_TIMEOUT_MS: u64 = 30_000;
const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const MAX_TIMEOUT_MS: u64 = 180_000;
const ALLOWED_REQUEST_HEADERS: &[&str] = &[
    "accept",
    "accept-language",
    "cache-control",
    "content-type",
    "if-modified-since",
    "if-none-match",
];

#[derive(Default)]
pub struct RequestRegistry {
    tokens: Mutex<HashMap<String, CancellationToken>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginArgs {
    pub server_url: String,
    pub auth_type: String,
    pub username: String,
    pub password: String,
    pub token: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginResult {
    pub user: serde_json::Value,
    pub account_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestArgs {
    pub request_id: String,
    pub account_id: String,
    pub method: String,
    pub url: String,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub body: String,
    pub url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelArgs {
    pub request_id: String,
}

pub fn normalize_server_url(input: &str) -> Result<String, String> {
    let mut value = input.trim().to_string();
    loop {
        let trimmed = value.trim_end_matches('/').to_string();
        if trimmed != value {
            value = trimmed;
            continue;
        }
        if let Some(stripped) = value.strip_suffix("/v1") {
            value = stripped.to_string();
            continue;
        }
        break;
    }
    if value.is_empty() {
        return Err("invalid_url: 服务器地址不能为空".to_string());
    }
    let parsed = Url::parse(&value).map_err(|_| {
        "invalid_url: 服务器地址格式无效，示例：https://miniflux.example.com 或 http://192.168.1.10:8080/miniflux"
            .to_string()
    })?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("invalid_url: 仅支持 HTTP 或 HTTPS 服务器地址".to_string());
    }
    if parsed.host_str().is_none() {
        return Err("invalid_url: 服务器地址缺少主机名".to_string());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("invalid_url: 服务器地址不能内嵌用户名或密码".to_string());
    }
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("invalid_url: 服务器地址不能包含查询参数或片段".to_string());
    }
    if value.len() > MAX_URL_BYTES {
        return Err("invalid_url: 服务器地址过长".to_string());
    }
    Ok(value)
}

fn value_to_user_id(value: &serde_json::Value) -> Result<String, String> {
    match value {
        serde_json::Value::String(text) => Ok(text.clone()),
        serde_json::Value::Number(number) => Ok(number.to_string()),
        _ => Err("login_failed: 服务器返回的用户 ID 无效".to_string()),
    }
}

pub fn build_account_id(server_url: &str, user_id: &serde_json::Value) -> Result<String, String> {
    let user_id = value_to_user_id(user_id)?;
    serde_json::to_string(&[server_url.to_string(), user_id])
        .map_err(|error| format!("account_id_failed: {error}"))
}

fn api_url(base: &Url, suffix: &str) -> Result<Url, String> {
    let base_path = base.path().trim_end_matches('/');
    let path = format!("{base_path}{suffix}");
    let mut url = base.clone();
    url.set_path(&path);
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

fn apply_auth(
    request: reqwest::RequestBuilder,
    auth_type: &str,
    username: &str,
    secret: &str,
) -> Result<reqwest::RequestBuilder, String> {
    match auth_type {
        "token" => {
            let value = HeaderValue::from_str(secret)
                .map_err(|_| "invalid_credentials: API Token 含无效字符".to_string())?;
            Ok(request.header("X-Auth-Token", value))
        }
        "basic" => {
            let encoded = base64::engine::general_purpose::STANDARD
                .encode(format!("{username}:{secret}"));
            let value = HeaderValue::from_str(&format!("Basic {encoded}"))
                .map_err(|_| "invalid_credentials: 用户名或密码含无效字符".to_string())?;
            Ok(request.header("Authorization", value))
        }
        _ => Err("invalid_credentials: 不支持的认证方式".to_string()),
    }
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
        // credentials to another host.
        let upgrade = same_host && original_scheme == "http" && target.scheme() == "https";
        if same_origin || upgrade {
            attempt.follow()
        } else {
            attempt.stop()
        }
    });
    Client::builder()
        .redirect(policy)
        .timeout(Duration::from_millis(timeout_ms))
        .user_agent(format!("Nextflux-Desktop/{}", crate::portable::APP_VERSION))
        .build()
        .map_err(|error| format!("http_client_failed: 无法初始化 HTTP 客户端（{error}）"))
}

pub fn validate_request_url(base: &Url, target: &Url, method: &str) -> Result<(), String> {
    if !matches!(method, "GET" | "POST" | "PUT" | "DELETE") {
        return Err("invalid_method: 桌面传输仅允许 GET/POST/PUT/DELETE".to_string());
    }
    if target.as_str().len() > MAX_URL_BYTES {
        return Err("invalid_url: 请求地址过长".to_string());
    }
    if !matches!(target.scheme(), "http" | "https") || target.host_str().is_none() {
        return Err("invalid_url: 请求地址必须是 HTTP/HTTPS".to_string());
    }
    if !target.username().is_empty() || target.password().is_some() {
        return Err("invalid_url: 请求地址不能内嵌凭据".to_string());
    }
    if target.fragment().is_some() {
        return Err("invalid_url: 请求地址不能包含片段".to_string());
    }
    let same_origin = target.scheme() == base.scheme()
        && target
            .host_str()
            .zip(base.host_str())
            .map(|(a, b)| a.eq_ignore_ascii_case(b))
            .unwrap_or(false)
        && target.port_or_known_default() == base.port_or_known_default();
    if !same_origin {
        return Err(
            "invalid_url: 原生请求只能访问当前账户配置的 Miniflux 服务器同源地址".to_string(),
        );
    }
    let base_path = base.path().trim_end_matches('/');
    let api_root = format!("{base_path}/v1");
    let target_path = target.path();
    if !(target_path == api_root || target_path.starts_with(&format!("{api_root}/"))) {
        return Err("invalid_url: 原生请求仅允许访问 Miniflux /v1 API 路径".to_string());
    }
    Ok(())
}

fn classify_reqwest_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "request_timeout: 请求超时，请检查网络或服务器响应".to_string()
    } else if error.is_connect() {
        format!(
            "request_connect: 无法连接到 Miniflux 服务器（{}）",
            error.without_url()
        )
    } else if error.is_redirect() {
        "redirect_blocked: 服务器重定向被阻止".to_string()
    } else {
        format!("request_failed: 网络请求失败（{}）", error.without_url())
    }
}

#[tauri::command]
pub async fn miniflux_login(
    state: State<'_, PortableState>,
    args: LoginArgs,
) -> Result<LoginResult, String> {
    let server_url = normalize_server_url(&args.server_url)?;
    let auth_type = args.auth_type.to_ascii_lowercase();
    if !matches!(auth_type.as_str(), "basic" | "token") {
        return Err("invalid_credentials: 不支持的认证方式".to_string());
    }
    let secret = if auth_type == "token" {
        args.token
    } else {
        args.password
    };
    if (auth_type == "basic" && args.username.trim().is_empty()) || secret.is_empty() {
        return Err("invalid_credentials: 请输入用户名和密码/API Token".to_string());
    }
    let base = Url::parse(&server_url).map_err(|_| "invalid_url: 服务器地址无效".to_string())?;
    let target = api_url(&base, "/v1/me")?;
    let client = build_client(&base, LOGIN_TIMEOUT_MS)?;
    let request = apply_auth(client.get(target), &auth_type, &args.username, &secret)?;
    let response = request.send().await.map_err(classify_reqwest_error)?;
    let status = response.status();
    let body = response.bytes().await.map_err(classify_reqwest_error)?;
    if body.len() > MAX_RESPONSE_BYTES {
        return Err("response_too_large: 服务器响应过大".to_string());
    }
    if !status.is_success() {
        let text = String::from_utf8_lossy(&body);
        let detail = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|value| {
                value
                    .get("error_message")
                    .and_then(|message| message.as_str())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| format!("HTTP {}", status.as_u16()));
        if matches!(status.as_u16(), 401 | 403) {
            return Err(format!("invalid_credentials: 认证失败（{detail}）"));
        }
        return Err(format!("login_failed: 登录请求失败（{detail}）"));
    }
    let user: serde_json::Value = serde_json::from_slice(&body)
        .map_err(|_| "login_failed: 服务器返回的 /v1/me 不是有效 JSON".to_string())?;
    let username = user
        .get("username")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "login_failed: 服务器返回的用户信息缺少 username".to_string())?
        .to_string();
    let user_id = user
        .get("id")
        .ok_or_else(|| "login_failed: 服务器返回的用户信息缺少 id".to_string())?;
    let account_id = build_account_id(&server_url, user_id)?;
    let credential = StoredCredential {
        server_url: server_url.clone(),
        auth_type,
        username,
        secret,
        user_id: Some(value_to_user_id(user_id)?),
    };
    credentials::save_credential(&state.credentials_dir, &account_id, &credential)?;
    state
        .logger
        .info("login succeeded; DPAPI credential stored");
    Ok(LoginResult { user, account_id })
}

#[tauri::command]
pub async fn miniflux_request(
    state: State<'_, PortableState>,
    registry: State<'_, RequestRegistry>,
    args: RequestArgs,
) -> Result<RequestResponse, String> {
    if args.request_id.is_empty() || args.request_id.len() > 128 {
        return Err("invalid_request: 请求标识无效".to_string());
    }
    let method = args.method.to_ascii_uppercase();
    let credential = credentials::load_credential(&state.credentials_dir, &args.account_id)?
        .ok_or_else(|| {
            "credential_unavailable: 未找到已保存的登录凭据，请重新登录".to_string()
        })?;
    let base = Url::parse(&credential.server_url)
        .map_err(|_| "credential_corrupt: 保存的服务器地址无效".to_string())?;
    let target = Url::parse(&args.url)
        .map_err(|_| "invalid_url: 请求地址格式无效".to_string())?;
    validate_request_url(&base, &target, &method)?;
    if let Some(body) = &args.body {
        if body.len() > MAX_BODY_BYTES {
            return Err("request_too_large: 请求体超过 5 MB 上限".to_string());
        }
    }
    let timeout_ms = args
        .timeout_ms
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .clamp(1_000, MAX_TIMEOUT_MS);
    let client = build_client(&base, timeout_ms)?;
    let token = CancellationToken::new();
    {
        let mut tokens = registry
            .tokens
            .lock()
            .map_err(|_| "request_registry_failed".to_string())?;
        if tokens.contains_key(&args.request_id) {
            return Err("duplicate_request: 请求标识重复".to_string());
        }
        tokens.insert(args.request_id.clone(), token.clone());
    }

    let method_obj = Method::from_bytes(method.as_bytes())
        .map_err(|_| "invalid_method: 请求方法无效".to_string())?;
    let mut request = client.request(method_obj, target.clone());
    for (name, value) in args.headers.unwrap_or_default() {
        let lower = name.to_ascii_lowercase();
        if !ALLOWED_REQUEST_HEADERS.contains(&lower.as_str()) {
            continue;
        }
        let header_name = HeaderName::from_bytes(lower.as_bytes())
            .map_err(|_| "invalid_header: 请求头名称无效".to_string())?;
        let header_value = HeaderValue::from_str(&value)
            .map_err(|_| "invalid_header: 请求头内容无效".to_string())?;
        request = request.header(header_name, header_value);
    }
    request = apply_auth(
        request,
        &credential.auth_type,
        &credential.username,
        &credential.secret,
    )?;
    if let Some(body) = args.body {
        request = request.body(body);
    }

    let send_future = request.send();
    let response_result = tokio::select! {
        _ = token.cancelled() => Err("request_cancelled: 请求已取消".to_string()),
        result = send_future => result.map_err(classify_reqwest_error),
    };
    {
        let mut tokens = registry
            .tokens
            .lock()
            .map_err(|_| "request_registry_failed".to_string())?;
        tokens.remove(&args.request_id);
    }
    let response = response_result?;
    let status = response.status();
    let status_code = status.as_u16();
    let status_text = status.canonical_reason().unwrap_or("").to_string();
    let final_url = response.url().to_string();
    let mut headers = Vec::new();
    for (name, value) in response.headers() {
        if name.as_str().eq_ignore_ascii_case("set-cookie") {
            continue;
        }
        if let Ok(value) = value.to_str() {
            headers.push((name.as_str().to_string(), value.to_string()));
        }
    }
    let bytes = response.bytes().await.map_err(classify_reqwest_error)?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err("response_too_large: 服务器响应超过 50 MB 上限".to_string());
    }
    let body = String::from_utf8_lossy(&bytes).into_owned();
    state.logger.info(&format!(
        "native request {} {} -> {status_code}",
        method,
        target.path()
    ));
    Ok(RequestResponse {
        status: status_code,
        status_text,
        headers,
        body,
        url: final_url,
    })
}

#[tauri::command]
pub fn miniflux_cancel(
    registry: State<'_, RequestRegistry>,
    args: CancelArgs,
) -> Result<(), String> {
    let mut tokens = registry
        .tokens
        .lock()
        .map_err(|_| "request_registry_failed".to_string())?;
    if let Some(token) = tokens.remove(&args.request_id) {
        token.cancel();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_server_urls_like_web_mode() {
        assert_eq!(
            normalize_server_url(" https://example.com/miniflux/v1/ ").unwrap(),
            "https://example.com/miniflux"
        );
        assert_eq!(
            normalize_server_url("http://127.0.0.1:8080/").unwrap(),
            "http://127.0.0.1:8080"
        );
        assert!(normalize_server_url("ftp://example.com").is_err());
        assert!(normalize_server_url("https://user:pass@example.com").is_err());
    }

    #[test]
    fn account_id_matches_web_format() {
        let id = build_account_id(
            "http://127.0.0.1:8080/miniflux",
            &serde_json::json!(42),
        )
        .unwrap();
        assert_eq!(id, r#"["http://127.0.0.1:8080/miniflux","42"]"#);
    }

    #[test]
    fn restricts_native_requests_to_configured_origin_and_v1_path() {
        let base = Url::parse("http://127.0.0.1:8080/miniflux").unwrap();
        let ok = Url::parse("http://127.0.0.1:8080/miniflux/v1/entries?limit=1").unwrap();
        assert!(validate_request_url(&base, &ok, "GET").is_ok());
        let other_host = Url::parse("http://127.0.0.1:9090/miniflux/v1/entries").unwrap();
        assert!(validate_request_url(&base, &other_host, "GET").is_err());
        let other_path = Url::parse("http://127.0.0.1:8080/miniflux/other").unwrap();
        assert!(validate_request_url(&base, &other_path, "GET").is_err());
        assert!(validate_request_url(&base, &ok, "PATCH").is_err());
    }
}
