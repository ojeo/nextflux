use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(windows)]
use std::os::windows::fs::OpenOptionsExt;
#[cfg(windows)]
use windows_sys::Win32::System::Registry::{
    RegGetValueW, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
};
#[cfg(windows)]
use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
#[cfg(windows)]
use windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus;
#[cfg(windows)]
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AllowSetForegroundWindow, BringWindowToTop, EnumWindows, FlashWindowEx, GetClassNameW,
    GetForegroundWindow, GetWindow, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
    IsIconic, IsWindowVisible, MessageBoxW, SetForegroundWindow, ShowWindow, SwitchToThisWindow,
    FLASHWINFO, FLASHW_ALL, FLASHW_TIMERNOFG, GW_OWNER, MB_ICONERROR, MB_ICONWARNING, MB_OK,
    MB_OKCANCEL, MB_TOPMOST, SW_RESTORE, SW_SHOW,
};

pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const DEFAULT_WIDTH: f64 = 1440.0;
pub const DEFAULT_HEIGHT: f64 = 960.0;
pub const MIN_WIDTH: f64 = 900.0;
pub const MIN_HEIGHT: f64 = 600.0;

/// Startup failure that needs different handling in the Tauri setup hook.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartupError {
    /// Another instance owns the same portable data directory; its window was
    /// brought to the foreground and this process should exit quietly.
    AlreadyRunning,
    /// A real startup failure that should be shown to the user.
    Failed(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RuntimeMode {
    System,
    Fixed,
}

impl RuntimeMode {
    pub fn as_str(self) -> &'static str {
        match self {
            RuntimeMode::System => "system",
            RuntimeMode::Fixed => "fixed",
        }
    }
}

pub struct Logger {
    file: Mutex<Option<File>>,
}

impl Logger {
    fn new(logs_dir: &Path) -> Self {
        let path = logs_dir.join("nextflux.log");
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() > 1024 * 1024 {
                let _ = fs::rename(&path, logs_dir.join("nextflux.log.1"));
            }
        }
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .ok();
        let _ = path;
        Self {
            file: Mutex::new(file),
        }
    }

    pub fn info(&self, message: &str) {
        self.write("INFO", message);
    }

    pub fn warn(&self, message: &str) {
        self.write("WARN", message);
    }

    pub fn error(&self, message: &str) {
        self.write("ERROR", message);
    }

    fn write(&self, level: &str, message: &str) {
        if let Ok(mut guard) = self.file.lock() {
            if let Some(file) = guard.as_mut() {
                let clean = sanitize_log(message);
                let _ = writeln!(file, "[{}] {} {}", utc_timestamp(), level, clean);
                let _ = file.flush();
            }
        }
        #[cfg(debug_assertions)]
        eprintln!("[{level}] {message}");
    }
}

fn sanitize_log(message: &str) -> String {
    message
        .replace(['\r', '\n'], " ")
        .chars()
        .take(4000)
        .collect()
}

fn utc_timestamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format_utc(secs)
}

fn format_utc(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;
    // Howard Hinnant's civil_from_days algorithm.
    let z = days + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

pub struct PortableState {
    pub exe_dir: PathBuf,
    pub data_dir: PathBuf,
    pub webview_dir: PathBuf,
    pub config_dir: PathBuf,
    pub credentials_dir: PathBuf,
    pub cache_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub runtime_mode: RuntimeMode,
    pub runtime_dir: Option<PathBuf>,
    pub runtime_version: Option<String>,
    pub dev: bool,
    pub logger: Logger,
    pub _lock: File,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DesktopInfo {
    pub version: String,
    pub runtime_mode: String,
    pub webview2_version: Option<String>,
    pub runtime_dir: Option<String>,
    pub portable_root: String,
    pub data_dir: String,
    pub webview_dir: String,
    pub config_dir: String,
    pub credentials_dir: String,
    pub cache_dir: String,
    pub logs_dir: String,
    pub dev: bool,
}

impl PortableState {
    pub fn info(&self) -> DesktopInfo {
        DesktopInfo {
            version: APP_VERSION.to_string(),
            runtime_mode: self.runtime_mode.as_str().to_string(),
            webview2_version: self.runtime_version.clone(),
            runtime_dir: self.runtime_dir.as_ref().map(|p| p.to_string_lossy().into_owned()),
            portable_root: self.exe_dir.to_string_lossy().into_owned(),
            data_dir: self.data_dir.to_string_lossy().into_owned(),
            webview_dir: self.webview_dir.to_string_lossy().into_owned(),
            config_dir: self.config_dir.to_string_lossy().into_owned(),
            credentials_dir: self.credentials_dir.to_string_lossy().into_owned(),
            cache_dir: self.cache_dir.to_string_lossy().into_owned(),
            logs_dir: self.logs_dir.to_string_lossy().into_owned(),
            dev: self.dev,
        }
    }
}

/// Resolve the data directory from the executable location (never the current
/// working directory). Debug builds may explicitly opt into a separate test
/// location through NEXTFLUX_DEV_DATA_DIR; release builds do not accept any
/// environment override, so a portable copy is always self-contained.
pub fn resolve_data_dir(exe_dir: &Path, dev: bool) -> PathBuf {
    if dev {
        if let Some(value) = std::env::var_os("NEXTFLUX_DEV_DATA_DIR") {
            if !value.is_empty() {
                return PathBuf::from(value);
            }
        }
    }
    exe_dir.join("data")
}

pub fn initialize() -> Result<PortableState, StartupError> {
    let fail = StartupError::Failed;
    let exe = std::env::current_exe()
        .map_err(|error| fail(format!("无法获取当前程序路径：{error}")))?;
    let exe_dir = exe
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .ok_or_else(|| fail("无法确定 Nextflux.exe 所在目录。".to_string()))?
        .to_path_buf();

    let dev = cfg!(debug_assertions);
    let data_dir = resolve_data_dir(&exe_dir, dev);
    let webview_dir = data_dir.join("webview");
    let config_dir = data_dir.join("config");
    let credentials_dir = data_dir.join("credentials");
    let cache_dir = data_dir.join("cache");
    let logs_dir = data_dir.join("logs");

    if data_dir.exists() && !data_dir.is_dir() {
        return Err(fail(format!(
            "便携数据路径不是目录：{}\n\n请移除该同名文件，或将 Nextflux 移到新的可写目录后重试。",
            data_dir.display()
        )));
    }

    for directory in [
        &data_dir,
        &webview_dir,
        &config_dir,
        &credentials_dir,
        &cache_dir,
        &logs_dir,
    ] {
        fs::create_dir_all(directory).map_err(|error| {
            fail(format!(
                "无法创建便携数据目录：{}\n{error}\n\nNextflux 不会回退到 AppData。请将程序放到当前用户可写的普通文件夹（不要放在 Program Files、只读介质或受保护目录），并确保磁盘空间充足。",
                directory.display()
            ))
        })?;
    }

    // Explicitly prove the directory is writable before touching WebView2, so a
    // read-only folder or full disk produces a clear native message instead of
    // a silent fallback.
    let probe = data_dir.join(format!(".write-test-{}", std::process::id()));
    fs::write(&probe, b"nextflux-portable-write-test").map_err(|error| {
        fail(format!(
            "便携数据目录不可写或磁盘空间不足：{}\n{error}\n\n请检查目录权限和磁盘空间；Nextflux 不会回退到 AppData。",
            data_dir.display()
        ))
    })?;
    let _ = fs::remove_file(&probe);

    let lock_path = config_dir.join("instance.lock");
    let mut lock = acquire_instance_lock(&lock_path, &exe_dir)?;
    let _ = lock.set_len(0);
    let _ = writeln!(lock, "{}", std::process::id());
    let _ = lock.flush();

    let runtime_dir = exe_dir.join("runtime").join("WebView2");
    let runtime_exe = runtime_dir.join("msedgewebview2.exe");
    let (runtime_mode, runtime_dir, runtime_version) = if runtime_dir.exists() {
        if !runtime_exe.is_file() {
            return Err(fail(format!(
                "完整便携版缺少 WebView2 Runtime 可执行文件：\n{}\n\n请重新解压完整的 Nextflux-Portable-Full-x64 包，或改用标准便携版。",
                runtime_exe.display()
            )));
        }
        let version = read_fixed_runtime_version(&runtime_dir);
        let acl_version = version.clone().unwrap_or_else(|| "bundled".to_string());
        crate::runtime_acl::ensure_fixed_runtime_acl(&runtime_dir, &config_dir, &acl_version)
            .map_err(fail)?;
        // Process-scoped only: no global environment variable or registry write.
        // SAFETY: this runs in setup before the main WebView is created.
        #[cfg(windows)]
        unsafe {
            std::env::set_var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", &runtime_dir);
        }
        (
            RuntimeMode::Fixed,
            Some(runtime_dir),
            version.or_else(|| Some("bundled".to_string())),
        )
    } else {
        // The standard variant must use the system Evergreen runtime.
        // SAFETY: this runs in setup before the main WebView is created.
        #[cfg(windows)]
        unsafe {
            std::env::remove_var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER");
        }
        let version = system_webview2_version();
        if version.is_none() {
            return Err(fail(
                "未检测到 Microsoft Edge WebView2 Runtime。\n\n标准便携版依赖系统已安装的 Evergreen WebView2 Runtime；当前系统未检测到兼容版本。\n\n请使用 Nextflux-Portable-Full-x64 完整便携版（内置 WebView2 Fixed Version Runtime），或由管理员安装微软官方 WebView2 Runtime。Nextflux 不会自动运行任何安装程序。"
                    .to_string(),
            ));
        }
        (RuntimeMode::System, None, version)
    };

    let logger = Logger::new(&logs_dir);
    Ok(PortableState {
        exe_dir,
        data_dir,
        webview_dir,
        config_dir,
        credentials_dir,
        cache_dir,
        logs_dir,
        runtime_mode,
        runtime_dir,
        runtime_version,
        dev,
        logger,
        _lock: lock,
    })
}

#[cfg(windows)]
fn open_exclusive_lock(path: &Path) -> std::io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        // FILE_SHARE_READ: keep write access exclusive to the running instance
        // while letting a duplicate launch read the owner PID so it can
        // activate the existing window instead of showing an error dialog.
        .share_mode(1)
        .open(path)
}

#[cfg(not(windows))]
fn open_exclusive_lock(path: &Path) -> std::io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
}

const ERROR_SHARING_VIOLATION: i32 = 32;
const ERROR_LOCK_VIOLATION: i32 = 33;
const ACTIVATE_ATTEMPTS: u32 = 60;
const ACTIVATE_RETRY_DELAY: Duration = Duration::from_millis(100);

/// Acquire the per-portable-directory instance lock. When another instance
/// already owns it, try to bring that instance's window to the foreground; if
/// that succeeds the caller should exit quietly. While the owner is still
/// starting up (lock held, PID or window not ready yet) keep retrying for a
/// short grace period.
fn acquire_instance_lock(lock_path: &Path, exe_dir: &Path) -> Result<File, StartupError> {
    let mut attempt = 0u32;
    loop {
        attempt += 1;
        match open_exclusive_lock(lock_path) {
            Ok(lock) => return Ok(lock),
            Err(error) => {
                let code = error.raw_os_error().unwrap_or(0);
                if code == ERROR_SHARING_VIOLATION || code == ERROR_LOCK_VIOLATION {
                    if activate_existing_instance(lock_path) {
                        return Err(StartupError::AlreadyRunning);
                    }
                    if attempt < ACTIVATE_ATTEMPTS {
                        std::thread::sleep(ACTIVATE_RETRY_DELAY);
                        continue;
                    }
                    return Err(StartupError::Failed(format!(
                        "Nextflux 已经在这个便携目录中运行：{}\n\n同一份数据目录只允许启动一个实例，以避免多个 WebView2 进程共享同一份缓存。请切换到已打开的窗口；如需同时运行另一个副本，请将整个便携目录复制到其他位置。",
                        exe_dir.display()
                    )));
                }
                return Err(StartupError::Failed(format!(
                    "无法锁定便携数据目录：{}\n{error}\n\n请检查 data/config 目录权限，或确认该目录未被其他程序占用。",
                    lock_path.display()
                )));
            }
        }
    }
}

fn read_lock_pid(lock_path: &Path) -> Option<u32> {
    let content = fs::read_to_string(lock_path).ok()?;
    content
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .and_then(|line| line.parse::<u32>().ok())
        .filter(|pid| *pid != 0)
}

#[cfg(windows)]
struct MainWindowSearch {
    pid: u32,
    preferred: Option<windows_sys::Win32::Foundation::HWND>,
    fallback: Option<windows_sys::Win32::Foundation::HWND>,
}

#[cfg(windows)]
fn window_text(hwnd: windows_sys::Win32::Foundation::HWND) -> String {
    let length = unsafe { GetWindowTextLengthW(hwnd) };
    if length <= 0 {
        return String::new();
    }
    let mut buffer = vec![0u16; length as usize + 1];
    let written = unsafe { GetWindowTextW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
    if written <= 0 {
        String::new()
    } else {
        String::from_utf16_lossy(&buffer[..written as usize])
    }
}

#[cfg(windows)]
fn window_class(hwnd: windows_sys::Win32::Foundation::HWND) -> String {
    let mut buffer = [0u16; 128];
    let length = unsafe { GetClassNameW(hwnd, buffer.as_mut_ptr(), buffer.len() as i32) };
    if length <= 0 {
        String::new()
    } else {
        String::from_utf16_lossy(&buffer[..length as usize])
    }
}

#[cfg(windows)]
unsafe extern "system" fn enum_main_window_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::core::BOOL {
    let search = unsafe { &mut *(lparam as *mut MainWindowSearch) };
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
    if pid != search.pid || unsafe { IsWindowVisible(hwnd) } == 0 {
        return 1;
    }
    // Skip owned windows (dialogs, tool windows) and native message boxes.
    if !unsafe { GetWindow(hwnd, GW_OWNER) }.is_null() || window_class(hwnd) == "#32770" {
        return 1;
    }
    let title = window_text(hwnd);
    if title.is_empty() {
        return 1;
    }
    if title == "Nextflux" {
        search.preferred = Some(hwnd);
        return 0;
    }
    if title.contains("Nextflux") && search.fallback.is_none() {
        search.fallback = Some(hwnd);
    }
    1
}

#[cfg(windows)]
fn find_main_window(pid: u32) -> Option<windows_sys::Win32::Foundation::HWND> {
    let mut search = MainWindowSearch {
        pid,
        preferred: None,
        fallback: None,
    };
    unsafe {
        EnumWindows(
            Some(enum_main_window_proc),
            &mut search as *mut MainWindowSearch as windows_sys::Win32::Foundation::LPARAM,
        );
    }
    search.preferred.or(search.fallback)
}

#[cfg(windows)]
fn activate_window(hwnd: windows_sys::Win32::Foundation::HWND, pid: u32) {
    unsafe {
        // The newly launched process normally holds foreground rights; hand
        // them to the existing instance so it may raise its own window.
        AllowSetForegroundWindow(pid);
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
        } else {
            ShowWindow(hwnd, SW_SHOW);
        }
        let current_thread = GetCurrentThreadId();
        let foreground = GetForegroundWindow();
        let foreground_thread = if foreground.is_null() {
            0
        } else {
            GetWindowThreadProcessId(foreground, std::ptr::null_mut())
        };
        let target_thread = GetWindowThreadProcessId(hwnd, std::ptr::null_mut());
        let attached_foreground = foreground_thread != 0
            && foreground_thread != current_thread
            && AttachThreadInput(current_thread, foreground_thread, 1) != 0;
        let attached_target = target_thread != 0
            && target_thread != current_thread
            && AttachThreadInput(current_thread, target_thread, 1) != 0;
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        SetFocus(hwnd);
        if attached_target {
            AttachThreadInput(current_thread, target_thread, 0);
        }
        if attached_foreground {
            AttachThreadInput(current_thread, foreground_thread, 0);
        }
        if GetForegroundWindow() != hwnd {
            SwitchToThisWindow(hwnd, 1);
        }
        if GetForegroundWindow() != hwnd {
            // Last resort: at least flash the taskbar button so the user can
            // see where the already running window is.
            let flash = FLASHWINFO {
                cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
                hwnd,
                dwFlags: FLASHW_ALL | FLASHW_TIMERNOFG,
                uCount: 3,
                dwTimeout: 0,
            };
            FlashWindowEx(&flash);
        }
    }
}

/// Returns true when the running instance's main window was found and asked to
/// come to the foreground.
#[cfg(windows)]
fn activate_existing_instance(lock_path: &Path) -> bool {
    let Some(pid) = read_lock_pid(lock_path) else {
        return false;
    };
    if pid == std::process::id() {
        return false;
    }
    let Some(hwnd) = find_main_window(pid) else {
        return false;
    };
    activate_window(hwnd, pid);
    true
}

#[cfg(not(windows))]
fn activate_existing_instance(_lock_path: &Path) -> bool {
    false
}

fn read_fixed_runtime_version(runtime_dir: &Path) -> Option<String> {
    let version_file = runtime_dir.join("VERSION.txt");
    let content = fs::read_to_string(version_file).ok()?;
    content
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.starts_with('#'))
        .map(str::to_string)
}

#[cfg(windows)]
fn read_registry_webview2_version(
    root: windows_sys::Win32::System::Registry::HKEY,
    subkey: &str,
) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    let subkey_wide: Vec<u16> = std::ffi::OsStr::new(subkey)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let value_wide: Vec<u16> = "pv".encode_utf16().chain(std::iter::once(0)).collect();
    let mut buffer = [0u16; 128];
    let mut size = (buffer.len() * std::mem::size_of::<u16>()) as u32;
    let result = unsafe {
        RegGetValueW(
            root,
            subkey_wide.as_ptr(),
            value_wide.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if result != 0 {
        return None;
    }
    let chars = ((size as usize) / 2).min(buffer.len());
    let value = String::from_utf16_lossy(&buffer[..chars]);
    let trimmed = value.trim_matches('\0').trim();
    if trimmed.is_empty() || trimmed == "0.0.0.0" {
        None
    } else {
        Some(trimmed.to_string())
    }
}

#[cfg(windows)]
pub fn system_webview2_version() -> Option<String> {
    const CLIENT: &str = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    let candidates = [
        (HKEY_LOCAL_MACHINE, format!("SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{CLIENT}")),
        (HKEY_LOCAL_MACHINE, format!("SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{CLIENT}")),
        (HKEY_CURRENT_USER, format!("Software\\Microsoft\\EdgeUpdate\\Clients\\{CLIENT}")),
    ];
    for (root, subkey) in candidates {
        if let Some(version) = read_registry_webview2_version(root, &subkey) {
            return Some(version);
        }
    }
    None
}

#[cfg(not(windows))]
pub fn system_webview2_version() -> Option<String> {
    None
}

pub fn show_native_message(title: &str, message: &str, warning: bool) {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let title_wide: Vec<u16> = std::ffi::OsStr::new(title)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let message_wide: Vec<u16> = std::ffi::OsStr::new(message)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let icon = if warning { MB_ICONWARNING } else { MB_ICONERROR };
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                message_wide.as_ptr(),
                title_wide.as_ptr(),
                MB_OK | icon | MB_TOPMOST,
            );
        }
    }
    #[cfg(not(windows))]
    {
        let _ = warning;
        eprintln!("{title}: {message}");
    }
}

#[allow(dead_code)]
pub fn read_yes_no(title: &str, message: &str) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let title_wide: Vec<u16> = std::ffi::OsStr::new(title)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let message_wide: Vec<u16> = std::ffi::OsStr::new(message)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let result = unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                message_wide.as_ptr(),
                title_wide.as_ptr(),
                MB_OKCANCEL | MB_ICONWARNING | MB_TOPMOST,
            )
        };
        result == 1
    }
    #[cfg(not(windows))]
    {
        let _ = (title, message);
        false
    }
}

#[cfg(test)]
mod tests {
    use super::format_utc;

    #[test]
    fn formats_utc_timestamp() {
        assert_eq!(format_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_utc(1_767_225_600), "2026-01-01T00:00:00Z");
    }
}
