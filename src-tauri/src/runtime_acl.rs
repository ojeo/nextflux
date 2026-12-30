use std::fs;
use std::path::{Path, PathBuf};

const ACL_MARKER: &str = "runtime-acl.marker";

/// Microsoft requires unpackaged Win32 apps using WebView2 Fixed Version 120+
/// on Windows 10 to grant the AppContainer SIDs RX on the runtime folder.
/// The same grant is harmless on Windows 11. We only touch the bundled
/// runtime directory (never global security settings) and record a marker in
/// the portable config directory.
pub fn ensure_fixed_runtime_acl(
    runtime_dir: &Path,
    config_dir: &Path,
    runtime_version: &str,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        let forced = std::env::var_os("NEXTFLUX_FORCE_RUNTIME_ACL").is_some();
        let build = windows_build_number();
        let required = build.map(|value| value < 22_000).unwrap_or(false);
        if !required && !forced {
            return Ok(());
        }
        let marker = config_dir.join(ACL_MARKER);
        if let Ok(existing) = fs::read_to_string(&marker) {
            if existing.trim() == runtime_version {
                return Ok(());
            }
        }

        let system_root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("C:\\Windows"));
        let icacls = system_root.join("System32").join("icacls.exe");
        if !icacls.is_file() {
            return Err(format!(
                "找不到系统工具 icacls.exe：{}。无法为内置 WebView2 Runtime 设置微软文档要求的 Windows 10 目录权限。",
                icacls.display()
            ));
        }
        // These are the exact SIDs and permissions from Microsoft's WebView2
        // Fixed Version distribution documentation.
        for sid in ["*S-1-15-2-2", "*S-1-15-2-1"] {
            let grant = format!("{sid}:(OI)(CI)(RX)");
            let output = std::process::Command::new(&icacls)
                .arg(runtime_dir)
                .args(["/grant", &grant, "/C", "/Q"])
                .output()
                .map_err(|error| format!("无法运行 icacls 为内置 WebView2 Runtime 授权：{error}"))?;
            if !output.status.success() {
                return Err(format!(
                    "无法为内置 WebView2 Runtime 授予 Windows 10 所需的 AppContainer 读取/执行权限（icacls 退出码 {}）：{}\n运行时目录：{}",
                    output.status.code().unwrap_or(-1),
                    String::from_utf8_lossy(&output.stderr).trim(),
                    runtime_dir.display()
                ));
            }
        }
        fs::write(&marker, format!("{runtime_version}\n"))
            .map_err(|error| format!("无法记录 WebView2 Runtime ACL 标记：{error}"))?;
    }
    #[cfg(not(windows))]
    {
        let _ = (runtime_dir, config_dir, runtime_version);
    }
    Ok(())
}

#[cfg(windows)]
fn windows_build_number() -> Option<u32> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};

    let subkey: Vec<u16> = std::ffi::OsStr::new("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion")
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let value: Vec<u16> = "CurrentBuildNumber".encode_utf16().chain(std::iter::once(0)).collect();
    let mut buffer = [0u16; 64];
    let mut size = (buffer.len() * std::mem::size_of::<u16>()) as u32;
    let result = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            subkey.as_ptr(),
            value.as_ptr(),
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
    let text = String::from_utf16_lossy(&buffer[..chars]);
    text.trim_matches('\0').trim().parse::<u32>().ok()
}

