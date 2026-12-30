export const DESKTOP_NOTICES_KEY = "nextflux:desktopNotices";

// The Tauri IPC bridge is injected before page scripts run. Detecting it this
// way keeps the web build free of Tauri runtime side effects.
export function isDesktopRuntime() {
  return (
    typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__)
  );
}

export async function invokeDesktop(command, payload) {
  if (!isDesktopRuntime()) {
    throw new Error("Desktop runtime is unavailable");
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return payload === undefined ? invoke(command) : invoke(command, payload);
}

export async function getDesktopInfo() {
  return invokeDesktop("desktop_info");
}

export async function openExternalUrl(url) {
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only HTTP/HTTPS links can be opened externally");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Links with embedded credentials are not allowed");
  }
  return invokeDesktop("open_external_url", {
    args: { url: parsed.href },
  });
}

export async function openDataDirectory() {
  return invokeDesktop("open_data_directory");
}

