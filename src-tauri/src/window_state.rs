use crate::portable::{DEFAULT_HEIGHT, DEFAULT_WIDTH, MIN_HEIGHT, MIN_WIDTH};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{Monitor, WebviewWindow};

const WINDOW_STATE_FILE: &str = "window-state.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWindowState {
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default = "default_width")]
    pub width: f64,
    #[serde(default = "default_height")]
    pub height: f64,
    #[serde(default)]
    pub maximized: bool,
}

fn default_width() -> f64 {
    DEFAULT_WIDTH
}

fn default_height() -> f64 {
    DEFAULT_HEIGHT
}

impl Default for SavedWindowState {
    fn default() -> Self {
        Self {
            x: None,
            y: None,
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
            maximized: false,
        }
    }
}

pub fn load(config_dir: &Path) -> SavedWindowState {
    let path = config_dir.join(WINDOW_STATE_FILE);
    let Ok(content) = fs::read_to_string(&path) else {
        return SavedWindowState::default();
    };
    let Ok(mut state) = serde_json::from_str::<SavedWindowState>(&content) else {
        return SavedWindowState::default();
    };
    if !state.width.is_finite()
        || !state.height.is_finite()
        || state.width < MIN_WIDTH
        || state.height < MIN_HEIGHT
        || state.width > 10_000.0
        || state.height > 10_000.0
    {
        state.width = DEFAULT_WIDTH;
        state.height = DEFAULT_HEIGHT;
    }
    if let Some(x) = state.x {
        if !x.is_finite() || x.abs() > 100_000.0 {
            state.x = None;
        }
    }
    if let Some(y) = state.y {
        if !y.is_finite() || y.abs() > 100_000.0 {
            state.y = None;
        }
    }
    if state.x.is_none() || state.y.is_none() {
        state.x = None;
        state.y = None;
    }
    state
}

fn monitor_logical_rect(monitor: &Monitor) -> (f64, f64, f64, f64) {
    let scale = monitor.scale_factor();
    let pos = monitor.position();
    let size = monitor.size();
    (
        pos.x as f64 / scale,
        pos.y as f64 / scale,
        size.width as f64 / scale,
        size.height as f64 / scale,
    )
}

fn intersects_visible(x: f64, y: f64, w: f64, h: f64, monitors: &[Monitor]) -> bool {
    monitors.iter().any(|monitor| {
        let (mx, my, mw, mh) = monitor_logical_rect(monitor);
        let overlap_w = (x + w).min(mx + mw) - x.max(mx);
        let overlap_h = (y + h).min(my + mh) - y.max(my);
        overlap_w >= 100.0 && overlap_h >= 100.0
    })
}

/// Returns the initial outer position and inner size in logical pixels.
/// Saved geometry is kept only if at least 100x100 px is visible on a current
/// monitor; otherwise the window is centered on the primary monitor.
pub fn initial_geometry(
    saved: &SavedWindowState,
    monitors: &[Monitor],
    primary: Option<&Monitor>,
) -> (Option<(f64, f64)>, (f64, f64)) {
    let width = saved.width.clamp(MIN_WIDTH, 10_000.0);
    let height = saved.height.clamp(MIN_HEIGHT, 10_000.0);
    if let (Some(x), Some(y)) = (saved.x, saved.y) {
        if intersects_visible(x, y, width, height, monitors) {
            return (Some((x, y)), (width, height));
        }
    }
    let fallback = primary
        .or_else(|| monitors.first())
        .map(|monitor| {
            let scale = monitor.scale_factor();
            let work = monitor.work_area();
            (
                work.position.x as f64 / scale,
                work.position.y as f64 / scale,
                work.size.width as f64 / scale,
                work.size.height as f64 / scale,
            )
        });
    let Some((wx, wy, ww, wh)) = fallback else {
        return (None, (width, height));
    };
    let x = wx + ((ww - width) / 2.0).max(0.0);
    let y = wy + ((wh - height) / 2.0).max(0.0);
    (Some((x, y)), (width, height))
}

fn write_state_file(config_dir: &Path, state: &SavedWindowState) -> Result<(), String> {
    let path: PathBuf = config_dir.join(WINDOW_STATE_FILE);
    let tmp = config_dir.join("window-state.json.tmp");
    let json = serde_json::to_vec_pretty(state).map_err(|error| error.to_string())?;
    fs::write(&tmp, json).map_err(|error| format!("写入窗口状态失败：{error}"))?;
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    fs::rename(&tmp, &path).map_err(|error| format!("替换窗口状态失败：{error}"))
}

pub fn save(window: &WebviewWindow, config_dir: &Path) -> Result<(), String> {
    let scale = window.scale_factor().unwrap_or(1.0);
    let inner_size = window
        .inner_size()
        .map_err(|error| format!("读取窗口大小失败：{error}"))?;
    let outer_pos = window
        .outer_position()
        .map_err(|error| format!("读取窗口位置失败：{error}"))?;
    let maximized = window.is_maximized().unwrap_or(false);

    let mut logical_x = outer_pos.x as f64 / scale;
    let mut logical_y = outer_pos.y as f64 / scale;
    let mut logical_w = inner_size.width as f64 / scale;
    let mut logical_h = inner_size.height as f64 / scale;

    #[cfg(windows)]
    if maximized {
        // While maximized, outer_position/inner_size describe the maximized
        // window. Read the normal placement so unmaximizing next launch does
        // not leave a full-screen-sized normal window.
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetWindowPlacement, WINDOWPLACEMENT,
        };
        if let Ok(hwnd) = window.hwnd() {
            let mut placement: WINDOWPLACEMENT = unsafe { std::mem::zeroed() };
            placement.length = std::mem::size_of::<WINDOWPLACEMENT>() as u32;
            let ok = unsafe { GetWindowPlacement(hwnd.0, &mut placement) };
            if ok != 0 {
                let outer_width = placement.rcNormalPosition.right - placement.rcNormalPosition.left;
                let outer_height = placement.rcNormalPosition.bottom - placement.rcNormalPosition.top;
                let current_outer = window.outer_size().unwrap_or(inner_size);
                let frame_w = (current_outer.width as i32 - inner_size.width as i32).max(0);
                let frame_h = (current_outer.height as i32 - inner_size.height as i32).max(0);
                logical_x = placement.rcNormalPosition.left as f64 / scale;
                logical_y = placement.rcNormalPosition.top as f64 / scale;
                logical_w = ((outer_width - frame_w).max(1)) as f64 / scale;
                logical_h = ((outer_height - frame_h).max(1)) as f64 / scale;
            }
        }
    }

    let state = SavedWindowState {
        x: Some(logical_x),
        y: Some(logical_y),
        width: logical_w.max(MIN_WIDTH),
        height: logical_h.max(MIN_HEIGHT),
        maximized,
    };
    write_state_file(config_dir, &state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_and_clamps_invalid_sizes() {
        let state = SavedWindowState {
            x: Some(10.0),
            y: Some(10.0),
            width: 100.0,
            height: 100.0,
            maximized: false,
        };
        let (pos, size) = initial_geometry(&state, &[], None);
        // Without any monitor information let the OS place the window while
        // still using the safe default size.
        assert_eq!(pos, None);
        assert_eq!(size, (MIN_WIDTH, MIN_HEIGHT));
    }
}

