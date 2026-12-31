import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { MOCK_TOKEN, startMockMiniflux } from "./mock-miniflux.mjs";

const ROOT = "F:/Workspace/miniflux_win";
const SUITE = path.join(ROOT, ".test-runtime", "auto-hide-" + Date.now());
const MOCK_PORT = 18095;
const CDP_PORT = 9335;
const SHOTS = path.join(ROOT, "nextflux", "docs", "test-evidence", "nf-ui-003");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}
const defaultExe = path.join(ROOT, "release", "Nextflux-Portable-x64", "Nextflux.exe");
const targetExe = path.join(ROOT, "nextflux", "src-tauri", "target", "release", "nextflux.exe");
const sourceExe = argValue("--exe") || (fs.existsSync(defaultExe) ? defaultExe : targetExe);

function launchApp(exe, cwd, cdpPort) {
  const env = { ...process.env };
  delete env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER;
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=" + cdpPort;
  const child = spawn(exe, [], { cwd, env, stdio: "ignore", windowsHide: false });
  child.on("error", (error) => console.error("launch error", error));
  return child;
}
async function waitExit(child, timeoutMs = 15000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  try {
    await Promise.race([
      once(child, "exit"),
      sleep(timeoutMs).then(() => {
        throw new Error("timeout");
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}
async function closeGracefully(child) {
  if (!child || child.exitCode !== null) return true;
  try {
    execFileSync("taskkill.exe", ["/PID", String(child.pid)], { stdio: "ignore", windowsHide: true });
  } catch {}
  if (await waitExit(child, 15000)) return true;
  try {
    execFileSync("taskkill.exe", ["/F", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true });
  } catch {}
  return waitExit(child, 5000);
}
async function waitForCdp(port, timeoutMs = 30000) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch("http://127.0.0.1:" + port + "/json/list");
      if (response.ok) {
        const list = await response.json();
        const page = list.find((item) => item.type === "page");
        if (page && page.webSocketDebuggerUrl) return page;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(350);
  }
  throw new Error("CDP did not become ready: " + (lastError ? lastError.message : "timeout"));
}
async function connectCdp(port) {
  const page = await waitForCdp(port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(JSON.stringify(message.error)));
      else item.resolve(message.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evalJs = async (expression) => {
    const result = await send("Runtime.evaluate", {
      expression: "(async () => { return (" + expression + "); })()",
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result ? result.result.value : undefined;
  };
  await send("Runtime.enable");
  await send("Page.enable");
  return { ws, send, evalJs };
}

// ---- page-side functions ----
function pageBarInfo() {
  const bar = document.querySelector(".article-filter-bar");
  const panel = document.querySelector(".article-list-panel");
  const viewport = document.querySelector('.article-list-content [data-slot="scroll-area-viewport"]');
  const footer = document.querySelector(".article-list-footer");
  if (!bar || !panel || !viewport || !footer) return null;
  const br = bar.getBoundingClientRect();
  const pr = panel.getBoundingClientRect();
  const vr = viewport.getBoundingClientRect();
  const style = getComputedStyle(bar);
  const tabs = [...bar.querySelectorAll('[data-slot="tabs-trigger"]')];
  const footerChildren = [...footer.children];
  return {
    visible: bar.getAttribute("data-visible"),
    opacity: style.opacity,
    pointerEvents: style.pointerEvents,
    transform: style.transform,
    transitionDuration: style.transitionDuration,
    transitionProperty: style.transitionProperty,
    bar: { left: br.left, top: br.top, right: br.right, bottom: br.bottom, width: br.width, height: br.height },
    panel: { left: pr.left, top: pr.top, right: pr.right, bottom: pr.bottom, width: pr.width, height: pr.height },
    viewport: { top: vr.top, bottom: vr.bottom, height: vr.height, clientHeight: viewport.clientHeight, scrollHeight: viewport.scrollHeight, scrollTop: viewport.scrollTop },
    footerOpacity: getComputedStyle(footer).opacity,
    footerHasVisibleAttr: footer.hasAttribute("data-visible"),
    audioDock: footerChildren[0] ? { tag: footerChildren[0].tagName, insideBar: bar.contains(footerChildren[0]), rect: footerChildren[0].getBoundingClientRect().toJSON() } : null,
    filterBarIsFooterChild: footerChildren[1] === bar,
    tabs: tabs.map((el) => ({ text: el.textContent.trim(), active: el.hasAttribute("data-active"), tabIndex: el.tabIndex })),
    path: location.pathname,
    settings: JSON.parse(localStorage.getItem("settings") || "{}").autoHideArticleFilterBar,
    media: {
      primaryHover: matchMedia("(hover: hover)").matches,
      primaryFine: matchMedia("(pointer: fine)").matches,
      anyHover: matchMedia("(any-hover: hover)").matches,
      anyFine: matchMedia("(any-pointer: fine)").matches,
      coarse: matchMedia("(pointer: coarse)").matches,
    },
  };
}
function pageHitAtToolbarCenter() {
  const bar = document.querySelector(".article-filter-bar");
  if (!bar) return null;
  const r = bar.getBoundingClientRect();
  const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { insideBar: Boolean(el && bar.contains(el)), tag: el ? el.tagName : null, className: el ? String(el.className).slice(0, 80) : null };
}
function pageClickFilter(labels) {
  const tab = [...document.querySelectorAll(".article-filter-bar [data-slot='tabs-trigger']")].find((el) => labels.includes(el.textContent.trim()));
  if (!tab) throw new Error("filter tab missing: " + labels.join("/"));
  tab.click();
  return true;
}
function pageSetSettings(patch) {
  const current = JSON.parse(localStorage.getItem("settings") || "{}");
  localStorage.setItem("settings", JSON.stringify({ ...current, ...patch }));
  return true;
}
function pageSetListScroll(top) {
  const v = document.querySelector('.article-list-content [data-slot="scroll-area-viewport"]');
  if (!v) throw new Error("list viewport missing");
  v.scrollTop = top;
  return v.scrollTop;
}
function pageFocusLastHeaderButton() {
  const buttons = [...document.querySelectorAll(".article-list-header button")];
  const last = buttons[buttons.length - 1];
  if (!last) throw new Error("header button missing");
  last.focus();
  return { text: last.textContent.trim().slice(0, 20), label: last.getAttribute("aria-label") };
}
function pageExpandCategory(id) {
  const link = document.querySelector('[data-category-id="' + id + '"]');
  if (!link) return false;
  const item = link.closest("li") || link.parentElement;
  const trigger = item ? item.querySelector("button") : null;
  if (trigger) trigger.click();
  return Boolean(trigger);
}
function pageLinkCenter(href) {
  const a = document.querySelector('a[href="' + href + '"]');
  if (!a) throw new Error("link missing: " + href);
  const r = a.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
function pageFocusBeforeFilterBar() {
  const bar = document.querySelector(".article-filter-bar");
  const trigger = bar.querySelector('[data-slot="tabs-trigger"]');
  const focusables = [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')]
    .filter((el) => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length > 0 && !bar.contains(el));
  let prev = null;
  for (const el of focusables) {
    if (el.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_FOLLOWING) prev = el;
  }
  if (!prev) throw new Error("no focusable element before the filter bar");
  prev.focus();
  return { tag: prev.tagName, text: (prev.textContent || "").trim().slice(0, 20), slot: prev.getAttribute("data-slot") };
}
function pageActiveElement() {
  const el = document.activeElement;
  const bar = document.querySelector(".article-filter-bar");
  return {
    insideBar: Boolean(bar && el && bar.contains(el)),
    tag: el ? el.tagName : null,
    text: el ? (el.textContent || "").trim().slice(0, 30) : "",
    slot: el ? el.getAttribute("data-slot") : null,
  };
}
function pageSettingsSwitch() {
  const input = document.querySelector("#autoHideArticleFilterBar");
  if (!input) return null;
  const root = input.matches('[role="switch"]') ? input : input.parentElement?.querySelector('[role="switch"]');
  if (!root) return null;
  return { checked: root.getAttribute("aria-checked"), role: root.getAttribute("role"), label: root.getAttribute("aria-label") };
}
function pageSettingsSwitchCenter() {
  const input = document.querySelector("#autoHideArticleFilterBar");
  if (!input) throw new Error("auto-hide switch input missing");
  const root = input.matches('[role="switch"]') ? input : input.parentElement?.querySelector('[role="switch"]');
  if (!root) throw new Error("auto-hide switch root missing");
  // The appearance list is scrollable; bring the switch into view before clicking.
  root.scrollIntoView({ block: "center" });
  const r = root.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
function pageOpenSettingsFromMenu() {
  const button = document.querySelector(".profile-button button");
  if (!button) throw new Error("profile button missing");
  button.click();
  return true;
}
function pageClickByText(selector, labels) {
  const el = [...document.querySelectorAll(selector)].find((node) => labels.some((label) => node.textContent.trim().includes(label)));
  if (!el) throw new Error("missing element with text: " + labels.join("/") + " for " + selector);
  el.click();
  return true;
}
async function main() {
  fs.mkdirSync(SUITE, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  assert.ok(fs.existsSync(sourceExe), "portable EXE not found: " + sourceExe);
  console.log("exe=", sourceExe);
  const mock = await startMockMiniflux({ port: MOCK_PORT, basePath: "/miniflux" });
  const dir = path.join(SUITE, "auto-hide");
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, "Nextflux.exe");
  fs.copyFileSync(sourceExe, exe);
  let app = null;
  let cdp = null;
  const results = [];
  try {
    app = launchApp(exe, "C:/Windows", CDP_PORT);
    cdp = await connectCdp(CDP_PORT);
    // Make the motion preference deterministic regardless of the host OS setting.
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
    });

    const evalFn = (fn, ...args) =>
      cdp.evalJs("(" + fn.toString() + ")(" + args.map((a) => JSON.stringify(a)).join(",") + ")");
    const evalFn0 = (fn) => cdp.evalJs("(" + fn.toString() + ")()");
    const waitForPage = async (fn, timeoutMs = 20000) => {
      const started = Date.now();
      let lastError;
      while (Date.now() - started < timeoutMs) {
        try {
          const value = await evalFn0(fn);
          if (value) return value;
        } catch (error) {
          lastError = error;
        }
        await sleep(200);
      }
      throw new Error("Timed out waiting for " + fn.name + (lastError ? ": " + lastError.message : ""));
    };
    const barInfo = async () => {
      const info = await evalFn0(pageBarInfo);
      assert.ok(info, "filter bar is not rendered");
      return info;
    };
    const waitBar = async (expected, timeoutMs = 3500) => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const value = await evalFn0(() => {
          const el = document.querySelector(".article-filter-bar");
          return el ? el.getAttribute("data-visible") : null;
        });
        if (value === String(expected)) return true;
        await sleep(80);
      }
      throw new Error("filter bar did not become visible=" + expected);
    };
    const mouseMove = async (x, y) => {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    };
    const mouseClick = async (x, y) => {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    };
    const pressKey = async (key, code, vk, modifiers = 0) => {
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
    };
    const pressTab = () => pressKey("Tab", "Tab", 9);
    const pressEscape = () => pressKey("Escape", "Escape", 27);
    const shot = async (name) => {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(data, "base64"));
    };
    const dialogOpen = () => evalFn0(() => Boolean(document.querySelector('[data-slot="dialog-content"]')));
    const closeSettings = async () => {
      for (let i = 0; i < 3; i += 1) {
        if (!(await dialogOpen())) return;
        await pressEscape();
        await sleep(450);
      }
      if (await dialogOpen()) {
        await evalFn0(() => {
          const close = document.querySelector('[data-slot="dialog-content"] [data-slot="dialog-close"]');
          if (close) close.click();
          return true;
        });
        await sleep(600);
      }
      assert.equal(await dialogOpen(), false, "settings dialog did not close");
    };
    const openSettingsAppearance = async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (await evalFn0(() => Boolean(document.querySelector("#autoHideArticleFilterBar")))) return;
        if (await dialogOpen()) await closeSettings();
        if (await evalFn0(() => Boolean(document.querySelector('[data-slot="morph-dropdown-menu-content"]')))) {
          await pressEscape();
          await sleep(350);
        }
        const profile = await evalFn0(() => {
          const b = document.querySelector(".profile-button button");
          if (!b) throw new Error("profile button missing");
          const r = b.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        await mouseClick(profile.x, profile.y);
        await sleep(650);
        const item = await evalFn0(() => {
          const items = [...document.querySelectorAll('[role="menuitem"]')];
          const target = items.find((el) => ["设置", "Settings"].some((t) => el.textContent.trim().includes(t)));
          if (!target) return null;
          const r = target.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        if (!item) {
          await sleep(500);
          continue;
        }
        await mouseClick(item.x, item.y);
        await sleep(700);
        const clicked = await evalFn0(() => {
          const buttons = [...document.querySelectorAll("button")];
          const target = buttons.find((b) => ["外观", "Appearance"].some((t) => b.textContent.trim().includes(t)));
          if (!target) return false;
          target.click();
          return true;
        });
        if (clicked) {
          await sleep(500);
          if (await evalFn0(() => Boolean(document.querySelector("#autoHideArticleFilterBar")))) return;
        }
        await sleep(500);
      }
      const diag = await evalFn0(() => ({
        dialog: Boolean(document.querySelector('[data-slot="dialog-content"]')),
        menu: Boolean(document.querySelector('[data-slot="morph-dropdown-menu-content"]')),
        body: document.body.innerText.slice(0, 160),
      }));
      throw new Error("could not open Appearance settings: " + JSON.stringify(diag));
    };
    const check = async (name, fn) => {
      try {
        const detail = await fn();
        results.push({ name, status: "pass", detail: detail ?? null });
        console.log("PASS", name, detail ? JSON.stringify(detail).slice(0, 260) : "");
      } catch (error) {
        results.push({ name, status: "fail", detail: String(error && error.stack ? error.stack : error) });
        console.log("FAIL", name, String(error && error.message ? error.message : error));
      }
    };
    const reload = async (settleMs = 900) => {
      await cdp.send("Page.reload");
      await sleep(1200);
      await waitForPage(() => location.pathname !== "/login" && Boolean(document.querySelector(".article-list-header")) && Boolean(document.querySelector(".article-filter-bar")) && Boolean(document.querySelector('.article-list-content [data-slot="scroll-area-viewport"]')), 30000);
      if (settleMs) await sleep(settleMs);
    };
    const fillInput = async (selector, value) => {
      const script = "(() => { const element = document.querySelector(" + JSON.stringify(selector) + "); if (!element) throw new Error('missing input'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(element, " + JSON.stringify(value) + "); element.dispatchEvent(new Event('input', { bubbles: true })); return true; })()";
      await cdp.evalJs(script);
    };
    const awayPoint = async () => {
      const info = await barInfo();
      return { x: info.panel.left + info.panel.width / 2, y: info.panel.top + 130 };
    };
    const wakePoint = async () => {
      const info = await barInfo();
      // Inside the invisible zone (toolbar width + 24px each side, 68px tall),
      // slightly above the toolbar itself to prove the wake zone is separate.
      return { x: info.bar.left + info.bar.width / 2, y: info.panel.bottom - 62 };
    };
    const toolbarPoint = async () => {
      const info = await barInfo();
      return { x: info.bar.left + info.bar.width / 2, y: info.bar.top + info.bar.height / 2 };
    };

    // ---------- login ----------
    await waitForPage(() => location.pathname === "/login" && Boolean(document.querySelector("#serverUrl")), 30000);
    await evalFn0(() => {
      const button = [...document.querySelectorAll("button")].find((b) => /API Token|Token Auth/i.test(b.innerText));
      if (!button) throw new Error("token auth button missing");
      button.click();
      return true;
    });
    await waitForPage(() => Boolean(document.querySelector("#token")));
    await fillInput("#serverUrl", "http://127.0.0.1:" + MOCK_PORT + "/miniflux");
    await fillInput("#token", MOCK_TOKEN);
    await sleep(250);
    await evalFn0(() => {
      document.querySelector("form").requestSubmit();
      return true;
    });
    await waitForPage(() => location.pathname === "/" && document.body.innerText.includes("Test Article 44"), 30000);
    await waitForPage(() => Boolean(localStorage.getItem(Object.keys(localStorage).find((k) => k.endsWith(":lastSyncTime")) || "none")), 30000);
    await sleep(900);
    // Use "all" so the list has enough entries to scroll on desktop and mobile.
    await evalFn(pageClickFilter, ["全部", "All"]);
    await sleep(1200);
    await waitForPage(() => Boolean(document.querySelector(".article-filter-bar")) && Boolean(document.querySelector('.article-list-content [data-slot="scroll-area-viewport"]')));

    // ================= Desktop (mouse) =================
    await check("D01 首次进入：工具栏默认显示，仅筛选工具栏位于独立包装内，音频挂载节点在包装外", async () => {
      // Reload and capture the very first visible state before the 1s timer can fire.
      await cdp.send("Page.reload");
      let initial = null;
      let ready = false;
      const started = Date.now();
      while (Date.now() - started < 20000) {
        const state = await evalFn0(() => {
          const bar = document.querySelector(".article-filter-bar");
          if (!bar) return null;
          const viewport = document.querySelector('.article-list-content [data-slot="scroll-area-viewport"]');
          return {
            visible: bar.getAttribute("data-visible"),
            scrollable: Boolean(viewport && viewport.scrollHeight > viewport.clientHeight + 10),
          };
        });
        if (state) {
          if (initial === null) initial = state.visible;
          if (state.scrollable) { ready = true; break; }
        }
        await sleep(40);
      }
      assert.ok(ready, "article list did not render");
      assert.equal(initial, "true", "bar must be visible when first entering the list");
      const wake = await wakePoint();
      await mouseMove(wake.x, wake.y);
      await waitBar("true", 1500);
      await sleep(250);
      const info = await barInfo();
      assert.equal(info.visible, "true");
      assert.equal(info.opacity, "1");
      assert.equal(info.pointerEvents, "auto");
      assert.equal(info.tabs.length, 3);
      assert.deepEqual(info.tabs.map((t) => t.text), ["收藏", "未读", "全部"]);
      assert.equal(info.footerOpacity, "1");
      assert.equal(info.footerHasVisibleAttr, false);
      assert.equal(info.filterBarIsFooterChild, true);
      assert.equal(info.audioDock.insideBar, false);
      assert.match(info.transitionProperty, /opacity/);
      assert.match(info.transitionProperty, /transform/);
      assert.ok(info.transitionDuration.includes("0.18s"));
      assert.equal(info.settings, true);
      assert.equal(info.media.primaryHover, true);
      assert.equal(info.media.primaryFine, true);
      return { bar: info.bar, viewport: info.viewport };
    });

    await check("D02 鼠标离开工具栏及唤醒区域 1 秒后自动隐藏，不拦截底部点击且不改变布局与滚动位置", async () => {
      await evalFn(pageSetListScroll, 300);
      await sleep(250);
      const wake = await wakePoint();
      await mouseMove(wake.x, wake.y);
      await waitBar("true", 1500);
      const before = await barInfo();
      const away = await awayPoint();
      await mouseMove(away.x, away.y);
      await sleep(450);
      assert.equal((await barInfo()).visible, "true", "should still be visible before 1s");
      await waitBar("false", 1400);
      await sleep(300);
      const after = await barInfo();
      assert.equal(after.opacity, "0");
      assert.equal(after.pointerEvents, "none");
      assert.notEqual(after.transform, "none");
      assert.equal(after.footerOpacity, "1", "footer/audio container must not be hidden");
      assert.equal(after.audioDock.insideBar, false);
      assert.deepEqual(after.panel, before.panel, "panel layout changed");
      for (const key of ["top", "bottom", "height", "clientHeight", "scrollTop"]) {
        assert.equal(after.viewport[key], before.viewport[key], "viewport " + key + " changed");
      }
      assert.equal(after.path, before.path);
      const hit = await evalFn0(pageHitAtToolbarCenter);
      assert.equal(hit.insideBar, false, "hidden toolbar still intercepts pointer: " + JSON.stringify(hit));
      await shot("01-desktop-hidden.png");
      return { hit, transform: after.transform, scrollTop: after.viewport.scrollTop };
    });

    await check("D03 工具栏隐藏后，鼠标在文章列表其他区域移动不会触发显示", async () => {
      const info = await barInfo();
      const away = await awayPoint();
      for (const dy of [0, 40, 80, 120]) {
        await mouseMove(away.x + dy - 40, away.y + dy);
        await sleep(120);
      }
      await sleep(500);
      assert.equal((await barInfo()).visible, "false");
      return true;
    });

    await check("D04 鼠标进入底部中央隐形唤醒区域立即显示（无需点击，区域宽度=工具栏宽度+48px）", async () => {
      const info = await barInfo();
      const zone = { left: info.bar.left + info.bar.width / 2 - info.bar.width / 2 - 24, right: info.bar.left + info.bar.width / 2 + info.bar.width / 2 + 24, top: info.panel.bottom - 68, bottom: info.panel.bottom };
      // Just outside the horizontal edge first: must not show.
      await mouseMove(zone.left - 6, zone.top + 12);
      await sleep(400);
      assert.equal((await barInfo()).visible, "false", "outside horizontal edge must not wake");
      await mouseMove(zone.left + 3, zone.top + 12);
      await waitBar("true", 1200);
      await sleep(260);
      assert.equal((await barInfo()).opacity, "1");
      await shot("02-desktop-wake-zone.png");
      return { zone };
    });

    await check("D05 鼠标停留在工具栏区域内时保持显示（超过 2.5 秒）", async () => {
      const p = await toolbarPoint();
      await mouseMove(p.x, p.y);
      await sleep(2700);
      const info = await barInfo();
      assert.equal(info.visible, "true");
      assert.equal(info.opacity, "1");
      return true;
    });

    await check("D06 鼠标离开后 0.5 秒仍显示、满 1 秒后隐藏", async () => {
      const away = await awayPoint();
      await mouseMove(away.x, away.y);
      await sleep(450);
      assert.equal((await barInfo()).visible, "true");
      await waitBar("false", 1400);
      return true;
    });

    await check("D07 倒计时期间重新进入唤醒区域会立即取消隐藏计时器", async () => {
      const wake = await wakePoint();
      await mouseMove(wake.x, wake.y);
      await waitBar("true", 1000);
      const away = await awayPoint();
      await mouseMove(away.x, away.y);
      await sleep(450);
      await mouseMove(wake.x, wake.y);
      await waitBar("true", 500);
      await sleep(2500);
      assert.equal((await barInfo()).visible, "true", "re-entry must cancel the pending hide");
      return true;
    });

    await check("D08 键盘 Tab 进入工具栏自动显示并保持，焦点离开后按当前策略重新隐藏", async () => {
      const away = await awayPoint();
      await mouseMove(away.x, away.y);
      await waitBar("false", 3000);
      const focused = await evalFn0(pageFocusBeforeFilterBar);
      await sleep(100);
      let entered = false;
      for (let i = 0; i < 6; i += 1) {
        await pressTab();
        await sleep(120);
        const active = await evalFn0(pageActiveElement);
        if (active.insideBar) {
          entered = true;
          break;
        }
      }
      assert.equal(entered, true, "Tab did not move focus into the filter bar");
      await waitBar("true", 1200);
      await sleep(2700);
      assert.equal((await barInfo()).visible, "true", "keyboard-focused bar must stay visible");
      await shot("03-desktop-keyboard-focus.png");
      // Tab out of the toolbar (three triggers max), then it must hide after 1s.
      let left = false;
      for (let i = 0; i < 6; i += 1) {
        await pressTab();
        await sleep(120);
        const active = await evalFn0(pageActiveElement);
        if (!active.insideBar) {
          left = true;
          break;
        }
      }
      assert.equal(left, true, "focus did not leave the filter bar");
      await waitBar("false", 3500);
      return { focused, entered, left };
    });

    await check("D09 自动隐藏/显示不影响列表滚动位置与路由；点击筛选仍正常更新 filter/选中态", async () => {
      const info0 = await barInfo();
      const scrollBefore = info0.viewport.scrollTop;
      assert.ok(scrollBefore > 100, "precondition: list should be scrolled: " + scrollBefore);
      const wake = await wakePoint();
      await mouseMove(wake.x, wake.y);
      await waitBar("true", 1000);
      const mid = await barInfo();
      assert.ok(Math.abs(mid.viewport.scrollTop - scrollBefore) <= 1, "wake changed scroll position");
      const away = await awayPoint();
      await mouseMove(away.x, away.y);
      await waitBar("false", 3500);
      const hidden = await barInfo();
      assert.ok(Math.abs(hidden.viewport.scrollTop - scrollBefore) <= 1, "hide changed scroll position: " + scrollBefore + " -> " + hidden.viewport.scrollTop);
      assert.equal(hidden.path, info0.path, "route changed");
      // Wake again and click the "未读" tab with the real mouse.
      await mouseMove(wake.x, wake.y);
      await waitBar("true", 1000);
      const tabPoint = await evalFn0(() => {
        const tab = [...document.querySelectorAll(".article-filter-bar [data-slot='tabs-trigger']")].find((el) => ["未读", "Unread"].includes(el.textContent.trim()));
        if (!tab) throw new Error("unread tab missing");
        const r = tab.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await mouseMove(tabPoint.x, tabPoint.y);
      await mouseClick(tabPoint.x, tabPoint.y);
      await sleep(900);
      const info = await barInfo();
      assert.equal(info.tabs.find((t) => t.text === "未读").active, true, "unread filter not selected");
      assert.equal(info.visible, "true", "bar must stay visible after selecting a filter");
      await sleep(2300);
      assert.equal((await barInfo()).visible, "true", "mouse still inside the toolbar must keep it visible");
      await shot("04-desktop-filter-selected.png");
      await mouseMove(away.x, away.y);
      await waitBar("false", 3500);
      assert.equal((await barInfo()).path, info0.path, "route changed");
      return { activeTab: "未读", scrollBefore };
    });

    await check("D10 Reduced Motion 下过渡被禁用，自动隐藏逻辑仍正常", async () => {
      await evalFn(pageSetSettings, { reduceMotion: true });
      await reload();
      let info = await barInfo();
      assert.equal(info.transitionDuration, "0s", "transition should be disabled: " + info.transitionDuration);
      const away = await awayPoint();
      await mouseMove(away.x, away.y);
      await waitBar("false", 3500);
      const wake = await wakePoint();
      await mouseMove(wake.x, wake.y);
      await waitBar("true", 1200);
      await evalFn(pageSetSettings, { reduceMotion: false });
      await reload();
      info = await barInfo();
      assert.ok(info.transitionDuration.includes("0.18s"), "transition should be restored: " + info.transitionDuration);
      // System preference: prefers-reduced-motion: reduce also disables transitions.
      await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await sleep(400);
      info = await barInfo();
      assert.equal(info.transitionDuration, "0s", "system reduced motion should disable transition");
      await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
      await sleep(400);
      info = await barInfo();
      assert.ok(info.transitionDuration.includes("0.18s"), "transition should return: " + info.transitionDuration);
      return true;
    });

    await check("D11 外观设置开关可关闭自动隐藏：关闭后始终显示并取消计时器，再开启恢复", async () => {
      // Open settings via the profile menu and go to Appearance.
      await openSettingsAppearance();
      const sw = await evalFn0(pageSettingsSwitch);
      assert.ok(sw, "auto-hide switch missing");
      assert.equal(sw.checked, "true");
      await shot("05-settings-switch.png");
      // Toggle off through the real UI switch.
      const swPoint = await evalFn0(pageSettingsSwitchCenter);
      await mouseClick(swPoint.x, swPoint.y);
      await sleep(400);
      assert.equal((await evalFn0(pageSettingsSwitch)).checked, "false");
      await closeSettings();
      const away = await awayPoint();
      await mouseMove(away.x, away.y);
      await sleep(2600);
      const info = await barInfo();
      assert.equal(info.settings, false);
      assert.equal(info.visible, "true", "bar must stay visible when auto-hide is disabled");
      assert.equal(info.opacity, "1");
      // Re-enable through the UI and confirm the strategy resumes.
      await openSettingsAppearance();
      const swPoint2 = await evalFn0(pageSettingsSwitchCenter);
      await mouseClick(swPoint2.x, swPoint2.y);
      await sleep(400);
      assert.equal((await evalFn0(pageSettingsSwitch)).checked, "true");
      await closeSettings();
      const away2 = await awayPoint();
      await mouseMove(away2.x, away2.y);
      await waitBar("false", 3500);
      return { checked: sw.checked };
    });

    await check("D12 切换订阅源不触发工具栏显示；切换筛选仍会显示", async () => {
      const hasFeedLinks = () => Boolean(document.querySelector('a[href="/feed/101"]')) && Boolean(document.querySelector('a[href="/feed/102"]'));
      if (!(await evalFn0(hasFeedLinks))) {
        await evalFn(pageExpandCategory, 1);
        await evalFn(pageExpandCategory, 2);
        await waitForPage(hasFeedLinks, 8000);
      }
      const clickLink = (href) =>
        evalFn((href) => {
          const a = document.querySelector('a[href="' + href + '"]');
          if (!a) throw new Error("link missing: " + href);
          a.click();
          return true;
        }, href);
      // Start hidden with the pointer away from the list.
      const away = await awayPoint();
      await mouseMove(away.x, away.y);
      await waitBar("false", 3000);
      await clickLink("/feed/101");
      await waitForPage(() => location.pathname.includes("/feed/101"), 8000);
      await sleep(1600);
      assert.equal((await barInfo()).visible, "false", "switching to feed 101 must not show the bar");
      await shot("10-desktop-feed-switch-hidden.png");
      // Switch to feed 102 while the bar is still hidden.
      await clickLink("/feed/102");
      await waitForPage(() => location.pathname.includes("/feed/102"), 8000);
      await sleep(1600);
      assert.equal((await barInfo()).visible, "false", "switching to feed 102 must not show the bar");
      // Switching the filter still reveals the bar.
      await evalFn(pageClickFilter, ["未读", "Unread"]);
      await waitBar("true", 1200);
      // Switching feeds again while visible must not re-show it; it hides after 1s.
      await clickLink("/feed/101");
      await waitForPage(() => location.pathname.includes("/feed/101"), 8000);
      await sleep(1600);
      assert.equal((await barInfo()).visible, "false", "feed switch must not re-show the bar");
      // Opening an article keeps the hidden state.
      await evalFn0(() => {
        const card = document.querySelector("[data-article-id]");
        if (!card) throw new Error("article card missing");
        card.click();
        return true;
      });
      await waitForPage(() => location.pathname.includes("/article/"), 8000);
      await sleep(900);
      assert.equal((await barInfo()).visible, "false", "opening an article must not reveal the bar");
      // Switching feeds while an article is open (articleId becomes empty) must not reveal it.
      await clickLink("/feed/102");
      await waitForPage(() => location.pathname === "/feed/102", 8000);
      await sleep(1600);
      assert.equal((await barInfo()).visible, "false", "leaving an article for another feed must not reveal the bar");
      // Returning from an article to the same feed's list does reveal it.
      await clickLink("/feed/101");
      await waitForPage(() => location.pathname === "/feed/101", 8000);
      await sleep(500);
      await evalFn0(() => {
        const card = document.querySelector("[data-article-id]");
        if (!card) throw new Error("article card missing");
        card.click();
        return true;
      });
      await waitForPage(() => location.pathname.includes("/article/"), 8000);
      await sleep(600);
      await clickLink("/feed/101");
      await waitForPage(() => location.pathname === "/feed/101", 8000);
      await waitBar("true", 1500);
      const awayAfterReturn = await awayPoint();
      await mouseMove(awayAfterReturn.x, awayAfterReturn.y);
      await waitBar("false", 2500);
      return true;
    });

    // ================= Mobile (touch) =================
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });

    const touchSwipe = async (fromY, toY, steps = 10) => {
      const info = await barInfo();
      const x = info.panel.left + info.panel.width / 2;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: fromY }] });
      for (let i = 1; i <= steps; i += 1) {
        const y = fromY + ((toY - fromY) * i) / steps;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
        await sleep(18);
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sleep(150);
    };

    await check("M01 移动端模拟：输入设备识别为触摸（hover none / pointer coarse），首次进入默认显示", async () => {
      await cdp.send("Page.reload");
      let info = null;
      let firstVisible = null;
      const started = Date.now();
      while (Date.now() - started < 20000) {
        const state = await evalFn0(() => {
          const bar = document.querySelector(".article-filter-bar");
          const panel = document.querySelector(".article-list-panel");
          const viewport = document.querySelector('.article-list-content [data-slot="scroll-area-viewport"]');
          if (!bar || !panel || !viewport) return null;
          return {
            visible: bar.getAttribute("data-visible"),
            primaryHover: matchMedia("(hover: hover)").matches,
            primaryFine: matchMedia("(pointer: fine)").matches,
            coarse: matchMedia("(pointer: coarse)").matches,
            scrollHeight: viewport.scrollHeight,
            clientHeight: viewport.clientHeight,
          };
        });
        if (state) {
          if (firstVisible === null) firstVisible = state.visible;
          if (state.scrollHeight > state.clientHeight + 10) { info = state; break; }
        }
        await sleep(40);
      }
      assert.ok(info, "mobile list did not render");
      assert.equal(firstVisible, "true", "bar must be visible on first entry before the 1s timer");
      assert.equal(info.primaryHover, false);
      assert.equal(info.primaryFine, false);
      assert.equal(info.coarse, true);
      assert.ok(info.scrollHeight > info.clientHeight, "list is not scrollable");
      await shot("06-mobile-initial.png");
      // With no user operation, touch mode hides the bar after 1s.
      await waitBar("false", 3500);
      return info;
    });

    await check("M02 向上滑动手指（向下浏览）超过 24px 隐藏；程序化滚动不触发显示", async () => {
      await evalFn(pageSetListScroll, 0);
      await sleep(200);
      const before = await barInfo();
      await touchSwipe(before.viewport.bottom - 120, before.viewport.bottom - 420, 12);
      const after = await barInfo();
      assert.ok(after.viewport.scrollTop > before.viewport.scrollTop + 24, "touch swipe did not scroll down: " + before.viewport.scrollTop + " -> " + after.viewport.scrollTop);
      await waitBar("false", 1200);
      // Programmatic scroll (sync / layout / scrollTo) must not wake the bar.
      await evalFn(pageSetListScroll, 40);
      await sleep(350);
      await evalFn(pageSetListScroll, 300);
      await sleep(450);
      assert.equal((await barInfo()).visible, "false", "programmatic scroll woke the bar");
      await shot("07-mobile-hidden.png");
      return { scroll: [before.viewport.scrollTop, after.viewport.scrollTop] };
    });

    await check("M03 向下滑动手指（向上浏览）超过 16px 显示，停止后约 1 秒自动隐藏", async () => {
      const before = await barInfo();
      const startY = before.viewport.top + 180;
      await touchSwipe(startY, startY + 140, 8);
      const after = await barInfo();
      assert.ok(after.viewport.scrollTop < before.viewport.scrollTop - 16, "touch swipe did not scroll up: " + before.viewport.scrollTop + " -> " + after.viewport.scrollTop);
      await waitBar("true", 800);
      await sleep(250);
      assert.equal((await barInfo()).visible, "true", "should remain visible until the 1s idle timer");
      await shot("08-mobile-shown.png");
      await waitBar("false", 1600);
      return { scroll: [before.viewport.scrollTop, after.viewport.scrollTop] };
    });

    await check("M04 持续向上浏览时保持显示，停止后重新开始完整 1 秒倒计时", async () => {
      await evalFn(pageSetListScroll, 400);
      await sleep(200);
      await touchSwipe(500, 620, 8);
      await waitBar("true", 1000);
      // Keep issuing upward gestures less than 1s apart.
      for (let i = 0; i < 4; i += 1) {
        await sleep(250);
        const info = await barInfo();
        if (info.viewport.scrollTop > 0) {
          const from = info.viewport.top + 320;
          await touchSwipe(from, from + 90, 6);
        } else {
          // At the top, a downward finger swipe still counts as user activity.
          const from = info.viewport.top + 200;
          await touchSwipe(from, from + 60, 6);
        }
        await sleep(300);
        assert.equal((await barInfo()).visible, "true", "continuous upward browsing hid the bar");
      }
      // Stop: a full 1s idle window starts after the last user activity.
      await waitBar("false", 2200);
      return true;
    });

    await check("M05 列表位于顶部时，向下滑动手势仍可唤醒（无 scrollTop 变化，不阻止原生滚动）", async () => {
      await evalFn(pageSetListScroll, 0);
      await sleep(250);
      assert.equal((await barInfo()).visible, "false");
      const info = await barInfo();
      const x = info.panel.left + info.panel.width / 2;
      const startY = info.viewport.top + 180;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: startY }] });
      for (let i = 1; i <= 6; i += 1) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: startY + i * 8 }] });
        await sleep(20);
      }
      await waitBar("true", 800);
      const mid = await barInfo();
      assert.equal(mid.viewport.scrollTop, 0, "top boundary should stay at scrollTop 0");
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await shot("09-mobile-top-gesture.png");
      await waitBar("false", 3200);
      return true;
    });

    await check("M06 触摸/点击筛选工具栏保持显示并更新筛选，操作完成后重新开始完整 1 秒倒计时", async () => {
      await evalFn(pageSetListScroll, 200);
      await sleep(200);
      await touchSwipe(420, 560, 8);
      await waitBar("true", 1000);
      const tabPoint = await evalFn0(() => {
        const tab = [...document.querySelectorAll(".article-filter-bar [data-slot='tabs-trigger']")].find((el) => ["全部", "All"].includes(el.textContent.trim()));
        const r = tab.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: tabPoint.x, y: tabPoint.y }] });
      await sleep(80);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sleep(350);
      const info = await barInfo();
      assert.equal(info.tabs.find((t) => t.text === "全部").active, true, "all filter not active after touch tap");
      assert.equal(info.visible, "true");
      await sleep(300);
      assert.equal((await barInfo()).visible, "true", "bar should stay visible until the 1s idle timer after the tap");
      await waitBar("false", 1400);
      return true;
    });

    await check("M07 关闭自动隐藏设置后移动端始终显示，向下滚动也不会隐藏", async () => {
      await evalFn(pageSetSettings, { autoHideArticleFilterBar: false });
      await reload();
      await sleep(2400);
      let info = await barInfo();
      assert.equal(info.settings, false);
      assert.equal(info.visible, "true");
      assert.equal(info.opacity, "1");
      const before = await barInfo();
      await touchSwipe(before.viewport.bottom - 100, before.viewport.bottom - 420, 12);
      await sleep(600);
      info = await barInfo();
      assert.equal(info.visible, "true", "disabled auto-hide must not hide on scroll");
      await evalFn(pageSetSettings, { autoHideArticleFilterBar: true });
      return true;
    });

    fs.writeFileSync(path.join(SHOTS, "results.json"), JSON.stringify(results, null, 2));
    const failed = results.filter((r) => r.status === "fail");
    console.log("SUMMARY", JSON.stringify({ total: results.length, passed: results.length - failed.length, failed: failed.length }));
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    if (cdp) {
      try {
        cdp.ws.close();
      } catch {}
    }
    await closeGracefully(app);
    await mock.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
