mod ai;
mod credentials;
mod http;
mod portable;
mod runtime_acl;
mod window_state;

use portable::PortableState;
use serde::Deserialize;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_opener::OpenerExt;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UrlArgs {
    url: String,
}

#[tauri::command]
fn desktop_info(state: State<'_, PortableState>) -> portable::DesktopInfo {
    state.info()
}

#[tauri::command]
fn open_external_url(
    app: AppHandle,
    state: State<'_, PortableState>,
    args: UrlArgs,
) -> Result<(), String> {
    let url = Url::parse(args.url.trim()).map_err(|_| "invalid_url: 外部链接格式无效".to_string())?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
        return Err("invalid_url: 仅允许在系统浏览器中打开 HTTP/HTTPS 链接".to_string());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("invalid_url: 外部链接不能内嵌用户名或密码".to_string());
    }
    let host = url.host_str().unwrap_or_default().to_string();
    state
        .logger
        .info(&format!("open external URL host={host}"));
    app.opener()
        .open_url(url.to_string(), None::<&str>)
        .map_err(|error| format!("open_external_failed: 无法用系统浏览器打开链接（{error}）"))
}

#[tauri::command]
fn open_data_directory(app: AppHandle, state: State<'_, PortableState>) -> Result<(), String> {
    state.logger.info("open portable data directory");
    app.opener()
        .open_path(
            state.data_dir.to_string_lossy().into_owned(),
            None::<&str>,
        )
        .map_err(|error| format!("open_data_directory_failed: 无法打开数据目录（{error}）"))
}

fn is_app_url(url: &Url) -> bool {
    if url.scheme() == "tauri" && url.host_str() == Some("localhost") {
        return true;
    }
    if matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost") {
        return true;
    }
    if cfg!(debug_assertions)
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost") | Some("127.0.0.1"))
        && url.port() == Some(5173)
    {
        return true;
    }
    false
}

fn is_external_http(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https") && url.host_str().is_some()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            desktop_info,
            open_external_url,
            open_data_directory,
            http::miniflux_login,
            http::miniflux_request,
            http::miniflux_cancel,
            ai::ai_chat_test,
            ai::ai_chat_stream,
            credentials::credentials_status,
            credentials::credential_import,
            credentials::credential_remove,
            credentials::ai_credential_save,
            credentials::ai_credential_load,
        ])
        .setup(|app| {
            let state = match portable::initialize() {
                Ok(state) => state,
                Err(portable::StartupError::AlreadyRunning) => {
                    // The existing window of this portable directory was
                    // activated; leave quietly without a second window or dialog.
                    std::process::exit(0);
                }
                Err(portable::StartupError::Failed(error)) => {
                    portable::show_native_message("Nextflux 启动失败", &error, false);
                    std::process::exit(1);
                }
            };
            let info = state.info();
            state.logger.info(&format!(
                "starting Nextflux {} runtime={} webview2={} data={} webviewData={}",
                portable::APP_VERSION,
                info.runtime_mode,
                info.webview2_version.as_deref().unwrap_or("unknown"),
                info.data_dir,
                info.webview_dir
            ));
            if let Some(runtime_dir) = info.runtime_dir.as_deref() {
                state
                    .logger
                    .info(&format!("WebView2 fixed runtime folder={runtime_dir}"));
            }

            let app_handle = app.handle().clone();
            let config_dir = state.config_dir.clone();
            let webview_dir = state.webview_dir.clone();
            let saved = window_state::load(&config_dir);
            let monitors = app_handle.available_monitors().unwrap_or_default();
            let primary = app_handle.primary_monitor().ok().flatten();
            let (position, size) =
                window_state::initial_geometry(&saved, &monitors, primary.as_ref());

            app.manage(state);
            app.manage(http::RequestRegistry::default());

            let nav_handle = app_handle.clone();
            let window_handle = app_handle.clone();
            let mut builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::App("index.html".into()),
            )
            .title("Nextflux")
            .inner_size(size.0, size.1)
            .min_inner_size(portable::MIN_WIDTH, portable::MIN_HEIGHT)
            .resizable(true)
            // Never import or offer browser autofill data (server URL/token)
            // from the user's Edge profile in the portable WebView2 profile.
            .general_autofill_enabled(false)
            .data_directory(webview_dir)
            .on_navigation(move |url| {
                if is_app_url(url) {
                    return true;
                }
                if is_external_http(url) && !is_app_url(url) {
                    let _ = nav_handle
                        .opener()
                        .open_url(url.to_string(), None::<&str>);
                }
                false
            })
            .on_new_window(move |url, _features| {
                if is_external_http(&url) && !is_app_url(&url) {
                    let _ = window_handle
                        .opener()
                        .open_url(url.to_string(), None::<&str>);
                }
                NewWindowResponse::Deny
            });
            if let Some((x, y)) = position {
                builder = builder.position(x, y);
            }

            let window = match builder.build() {
                Ok(window) => window,
                Err(error) => {
                    let state = app_handle.state::<PortableState>();
                    state
                        .logger
                        .error(&format!("main window creation failed: {error}"));
                    portable::show_native_message(
                        "Nextflux 无法创建窗口",
                        &format!(
                            "创建 Nextflux 主窗口失败，WebView2 可能缺失、损坏或无法启动。\n\n标准便携版需要系统已安装的 Microsoft Edge WebView2 Runtime；完整便携版需要随包的 runtime/WebView2。请尝试使用完整便携版，或检查运行时安装。\n\n错误信息：{error}"
                        ),
                        false,
                    );
                    std::process::exit(1);
                }
            };

            if saved.maximized {
                let _ = window.maximize();
            }
            let event_window = window.clone();
            let event_handle = app_handle.clone();
            window.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { .. } = event {
                    let state = event_handle.state::<PortableState>();
                    if let Err(error) = window_state::save(&event_window, &state.config_dir) {
                        state
                            .logger
                            .warn(&format!("window state save failed: {error}"));
                    } else {
                        state.logger.info("window state saved on close");
                    }
                }
            });
            app_handle
                .state::<PortableState>()
                .logger
                .info("main window created");
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Nextflux");
}
