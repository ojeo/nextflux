import DOMPurify from "dompurify";

const BLOCKED_HOSTS = new Set([
  "tauri.localhost",
  "asset.localhost",
  "ipc.localhost",
]);

const DATA_IMAGE_PATTERN =
  /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);/i;

const CONFIG = {
  // DOMPurify 3 excludes iframe from its default allow-list. Article video
  // embeds need it, but every iframe src is validated below.
  ADD_TAGS: ["iframe"],
  FORBID_TAGS: [
    "script",
    "noscript",
    "object",
    "embed",
    "link",
    "meta",
    "base",
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "option",
    "template",
    "dialog",
    "frame",
    "frameset",
    "applet",
  ],
  FORBID_ATTR: ["srcdoc", "formaction", "action", "background", "ping"],
  FORBID_CONTENTS: ["script", "noscript", "style", "template"],
  ADD_ATTR: [
    "target",
    "loading",
    "decoding",
    "referrerpolicy",
    "allowfullscreen",
    "frameborder",
    "allow",
    "controls",
    "playsinline",
    "crossorigin",
    "preload",
    "loop",
    "muted",
    "poster",
    "srcset",
    "sizes",
    "type",
    "media",
    "kind",
    "srclang",
    "label",
    "default",
    "colspan",
    "rowspan",
    "align",
    "valign",
  ],
  ALLOW_DATA_ATTR: false,
};

let hookInstalled = false;

function hasScheme(value) {
  return /^[a-z][a-z0-9+.-]*:/i.test(value);
}

function isSafeUrl(value, { allowDataImage = false, allowAnchor = false } = {}) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (allowAnchor && trimmed.startsWith("#")) return true;
  if (DATA_IMAGE_PATTERN.test(trimmed)) return allowDataImage;
  const protocolRelative = trimmed.startsWith("//");
  if (!hasScheme(trimmed) && !protocolRelative) return false;
  let url;
  try {
    url = protocolRelative
      ? new URL(`https:${trimmed}`)
      : new URL(trimmed);
  } catch {
    return false;
  }
  if (!["http:", "https:"].includes(url.protocol)) return false;
  if (url.username || url.password) return false;
  if (BLOCKED_HOSTS.has(url.hostname.toLowerCase())) return false;
  return true;
}

function isSafeSrcset(value) {
  if (!value || /data:/i.test(value)) return false;
  return value
    .split(",")
    .map((candidate) => candidate.trim())
    .filter(Boolean)
    .every((candidate) => {
      const url = candidate.split(/\s+/)[0];
      return isSafeUrl(url);
    });
}

function installHook() {
  if (hookInstalled || typeof window === "undefined") return;
  hookInstalled = true;
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (!node || node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();

    // Defense in depth: DOMPurify already drops event handlers.
    for (const attr of Array.from(node.attributes)) {
      if (attr.name.toLowerCase().startsWith("on")) {
        node.removeAttribute(attr.name);
      }
    }

    if (tag === "a" || tag === "area") {
      const href = node.getAttribute("href");
      if (href !== null && !isSafeUrl(href, { allowAnchor: true })) {
        node.removeAttribute("href");
      }
      const safeHref = node.getAttribute("href");
      if (safeHref && !safeHref.startsWith("#")) {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer nofollow");
      }
    }

    if (
      tag === "img" ||
      tag === "source" ||
      tag === "video" ||
      tag === "audio" ||
      tag === "track"
    ) {
      const allowDataImage = tag === "img";
      for (const attribute of ["src", "poster"]) {
        if (!node.hasAttribute(attribute)) continue;
        const value = node.getAttribute(attribute);
        if (!isSafeUrl(value, { allowDataImage })) {
          node.removeAttribute(attribute);
        }
      }
      if (node.hasAttribute("srcset")) {
        const srcset = node.getAttribute("srcset");
        if (!isSafeSrcset(srcset)) node.removeAttribute("srcset");
      }
    }

    if (tag === "iframe") {
      const src = node.getAttribute("src");
      if (!src || !isSafeUrl(src)) {
        node.removeAttribute("src");
      } else {
        node.removeAttribute("srcdoc");
        node.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
      }
    }
  });
}

export function sanitizeArticleHtml(html) {
  if (typeof html !== "string" || !html) return "";
  installHook();
  return DOMPurify.sanitize(html, CONFIG);
}

