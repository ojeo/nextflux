// Vite injects BASE_URL at build time (always with a trailing slash). Node
// unit tests import this module directly, where import.meta.env is absent.
function readBaseUrl() {
  try {
    return import.meta.env.BASE_URL || "/";
  } catch {
    return "/";
  }
}

export function joinAppBase(base, path = "/") {
  const normalizedBase = String(base || "/").endsWith("/")
    ? String(base || "/")
    : `${base}/`;
  const relative = String(path || "").replace(/^\/+/, "");
  return relative ? `${normalizedBase}${relative}` : normalizedBase;
}

export const APP_BASE = joinAppBase(readBaseUrl(), "/");

// Build a document URL for full-page redirects. Router navigations already
// apply the basename themselves and must keep using plain route paths.
export function withAppBase(path = "/") {
  return joinAppBase(APP_BASE, path);
}
