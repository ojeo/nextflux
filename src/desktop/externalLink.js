import { isDesktopRuntime, openExternalUrl } from "./runtime.js";

const INSTALLED_KEY = "__nextfluxDesktopExternalLinkHandler";

/**
 * Opens article and UI links in the system browser. The Rust navigation guard
 * and new-window handler provide the same policy as defense in depth.
 */
export function installExternalLinkHandler() {
  if (!isDesktopRuntime() || window[INSTALLED_KEY]) return;
  window[INSTALLED_KEY] = true;

  document.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const target = event.target;
      const anchor =
        target instanceof Element ? target.closest("a[href]") : null;
      if (!anchor) return;
      // Settings/OPML export uses a temporary blob download link.
      if (anchor.hasAttribute("download")) return;
      const href = anchor.getAttribute("href");
      if (!href) return;
      let url;
      try {
        url = new URL(href, window.location.href);
      } catch {
        event.preventDefault();
        return;
      }
      if (!["http:", "https:"].includes(url.protocol)) {
        event.preventDefault();
        return;
      }
      // Keep same-origin routes inside the app (React Router links etc.).
      if (url.origin === window.location.origin) return;
      event.preventDefault();
      event.stopPropagation();
      void openExternalUrl(url.href).catch((error) => {
        console.warn("Unable to open external link", error);
      });
    },
    true,
  );
}

