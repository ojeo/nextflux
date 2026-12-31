import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { MOCK_TOKEN, startMockMiniflux } from "./mock-miniflux.mjs";

const ROOT = "F:/Workspace/miniflux_win";
const SUITE = path.join(ROOT, ".test-runtime", "mark-all-read-" + Date.now());
const MOCK_PORT = 18093;
const CDP_PORT = 9333;
const SHOTS = path.join(ROOT, "nextflux", "docs", "test-evidence", "nf-ui-002");
const LONG_NAME = "超长订阅源名称：这是一个用来验证说明文字能够自动换行而不会撑破确认弹窗边界的测试订阅源";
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

// ---- page-side functions (serialized and evaluated in WebView) ----
function pagePopupInfo() {
  const t = document.querySelector('[data-testid="mark-all-read-trigger"]');
  const p = document.querySelector('[data-slot="confirm-popover-content"]');
  if (!t || !p) return null;
  const c = p.querySelector('[data-slot="confirm-popover-confirm"]');
  const cl = p.querySelector('[data-slot="confirm-popover-cancel"]');
  const tr = t.getBoundingClientRect();
  const pr = p.getBoundingClientRect();
  const cr = c.getBoundingClientRect();
  const a = document.activeElement;
  const desc = p.querySelector("p");
  const descRect = desc ? desc.getBoundingClientRect() : null;
  const hit = document.elementFromPoint(tr.left + tr.width / 2, tr.top + tr.height / 2);
  const panel = document.querySelector(".article-list-panel");
  return {
    text: p.innerText,
    trigger: { left: tr.left, top: tr.top, right: tr.right, bottom: tr.bottom, width: tr.width, height: tr.height },
    popup: { left: pr.left, top: pr.top, right: pr.right, bottom: pr.bottom, width: pr.width, height: pr.height },
    confirm: { left: cr.left, top: cr.top, right: cr.right, bottom: cr.bottom, disabled: c.disabled, busy: c.getAttribute("aria-busy"), text: c.innerText },
    cancelText: cl ? cl.innerText : "",
    focusSlot: a ? a.getAttribute("data-slot") : null,
    focusText: a ? (a.innerText || "") : "",
    hitInTrigger: Boolean(hit && t.contains(hit)),
    hitInConfirm: Boolean(hit && c.contains(hit)),
    insideListPanel: Boolean(panel && panel.contains(p)),
    descWidth: descRect ? descRect.width : 0,
    descHeight: descRect ? descRect.height : 0,
    descOverflow: desc ? desc.scrollWidth > desc.clientWidth + 1 : false,
    popupOverflow: p.scrollWidth > p.clientWidth + 1,
    bg: getComputedStyle(p).backgroundColor,
    color: getComputedStyle(p).color,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  };
}
function pagePopupExists() {
  return Boolean(document.querySelector('[data-slot="confirm-popover-content"]'));
}
function pageTriggerDisabled() {
  const t = document.querySelector('[data-testid="mark-all-read-trigger"]');
  return t ? t.disabled : null;
}
function pageHeaderCount() {
  const h = document.querySelector(".article-list-header");
  if (!h) return -1;
  const m = h.innerText.match(/[0-9]+/);
  if (m) return Number(m[0]);
  return /无未读|No unread/i.test(h.innerText) ? 0 : -1;
}
function pageCenter(selector) {
  const el = document.querySelector(selector);
  if (!el) throw new Error("missing: " + selector);
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
function pagePath() {
  return location.pathname;
}
function pageListScrollTop() {
  const v = document.querySelector('.article-list-content [data-slot="scroll-area-viewport"]');
  return v ? v.scrollTop : -1;
}
function pageSetListScroll(top) {
  const v = document.querySelector('.article-list-content [data-slot="scroll-area-viewport"]');
  if (!v) throw new Error("list viewport missing");
  v.scrollTop = top;
  return v.scrollTop;
}
function pageFirstCardInfo() {
  const el = document.querySelector("[data-article-id]");
  if (!el) return null;
  return { id: el.getAttribute("data-article-id") };
}
function pageArticleContent() {
  const el = document.querySelector(".article-content");
  return el ? el.innerText : "";
}
function pageBodyText() {
  return document.body.innerText;
}
function pageScrollWidth() {
  const el = document.querySelector('[data-slot="confirm-popover-content"] p');
  return el ? { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, height: el.getBoundingClientRect().height } : null;
}
function pageClickTokenAuth() {
  const button = [...document.querySelectorAll("button")].find((b) => /API Token|Token Auth/i.test(b.innerText));
  if (!button) throw new Error("token auth button missing");
  button.click();
  return true;
}
function pageSubmitForm() {
  document.querySelector("form").requestSubmit();
  return true;
}
function pageClickFilter(labels) {
  const tab = [...document.querySelectorAll('[data-slot="tabs-trigger"]')].find((el) => labels.includes(el.textContent.trim()));
  if (!tab) throw new Error("filter tab missing: " + labels.join("/"));
  tab.click();
  return true;
}
function pageClickLink(href) {
  const a = [...document.querySelectorAll("a[href]")].find((el) => el.getAttribute("href") === href);
  if (!a) throw new Error("link missing: " + href);
  a.click();
  return true;
}
function pageExpandCategory(id) {
  const link = document.querySelector('[data-category-id="' + id + '"]');
  if (!link) throw new Error("category link missing: " + id);
  const item = link.closest("li") || link.parentElement;
  const trigger = item ? item.querySelector("button") : null;
  if (trigger) trigger.click();
  return Boolean(trigger);
}
function pageDoubleConfirm() {
  const b = document.querySelector('[data-slot="confirm-popover-confirm"]');
  if (!b) throw new Error("confirm button missing");
  b.click();
  b.click();
  return true;
}
function pageConfirmClick() {
  const b = document.querySelector('[data-slot="confirm-popover-confirm"]');
  if (!b) throw new Error("confirm button missing");
  b.click();
  return true;
}
function pageDbName() {
  const state = JSON.parse(localStorage.getItem("accounts:v1"));
  const active = state.accounts.find((a) => a.id === state.activeAccountId);
  return active.databaseName;
}
function pageTriggerSync(dbName) {
  localStorage.removeItem(dbName + ":lastSyncTime");
  document.dispatchEvent(new Event("visibilitychange"));
  return true;
}
function pageSetTheme(mode) {
  localStorage.setItem("theme", JSON.stringify({ themeMode: mode, lightTheme: "light", darkTheme: "dark" }));
  return true;
}
function pageWaitText(needle) {
  return document.body.innerText.includes(needle);
}

async function main() {
  fs.mkdirSync(SUITE, { recursive: true });
  fs.mkdirSync(SHOTS, { recursive: true });
  assert.ok(fs.existsSync(sourceExe), "portable EXE not found: " + sourceExe);
  console.log("exe=", sourceExe);
  const mock = await startMockMiniflux({ port: MOCK_PORT, basePath: "/miniflux" });
  const dir = path.join(SUITE, "mark-all-read");
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, "Nextflux.exe");
  fs.copyFileSync(sourceExe, exe);
  let app = null;
  let cdp = null;
  const results = [];
  try {
    const control = async (body) => {
      const res = await fetch(mock.origin + "/__test/control", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 200, "mock control failed");
    };
    const clearLogs = async () => {
      await fetch(mock.origin + "/__test/clear-logs");
    };
    const serverState = async () => (await (await fetch(mock.origin + "/__test/state")).json());
    const markLogs = (state) => state.logs.filter((l) => l.path.endsWith("/mark-all-as-read"));
    const unreadInFeed = (state, feedId) => state.entries.filter((e) => e.feed_id === feedId && e.status === "unread").length;
    const unreadAll = (state) => state.entries.filter((e) => e.status === "unread").length;

    // Rename feed 102 before login so the long name is part of the synced data.
    await control({ renameFeed: { id: 102, title: LONG_NAME } });
    app = launchApp(exe, "C:/Windows", CDP_PORT);
    cdp = await connectCdp(CDP_PORT);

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
        await sleep(250);
      }
      throw new Error("Timed out waiting for " + fn.name + (lastError ? ": " + lastError.message : ""));
    };
    const waitPopupOpen = async () => {
      await waitForPage(pagePopupExists);
      await sleep(250);
    };
    const waitPopupClosed = () => waitForPage(() => !document.querySelector('[data-slot="confirm-popover-content"]'));
    const popupInfo = async () => {
      const info = await evalFn0(pagePopupInfo);
      assert.ok(info, "confirmation popover is not rendered");
      return info;
    };
    const mouseClick = async (x, y) => {
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
    };
    const clickSelector = async (selector) => {
      const point = await evalFn(pageCenter, selector);
      await mouseClick(point.x, point.y);
      return point;
    };
    const clickTrigger = () => clickSelector('[data-testid="mark-all-read-trigger"]');
    const doubleClickTrigger = async () => {
      const point = await evalFn(pageCenter, '[data-testid="mark-all-read-trigger"]');
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 2 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 2 });
    };
    const pressEscape = async () => {
      const key = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };
      await cdp.send("Input.dispatchKeyEvent", Object.assign({ type: "keyDown" }, key));
      await cdp.send("Input.dispatchKeyEvent", Object.assign({ type: "keyUp" }, key));
    };
    const clickFilter = (value) => evalFn(pageClickFilter, { unread: ["未读", "Unread"], all: ["全部", "All"] }[value]);
    const clickLink = (href) => evalFn(pageClickLink, href);
    const shot = async (name) => {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(path.join(SHOTS, name), Buffer.from(data, "base64"));
    };
    const reload = async () => {
      await cdp.send("Page.reload");
      await sleep(1200);
      await waitForPage(() => location.pathname !== "/login" && Boolean(document.querySelector(".article-list-header")) && Boolean(document.querySelector('[data-testid="mark-all-read-trigger"]')), 30000);
      await sleep(900);
    };
    const triggerSync = async () => {
      const dbName = await evalFn0(pageDbName);
      await evalFn(pageTriggerSync, dbName);
    };
    const fillInput = async (selector, value) => {
      const script = "(() => { const element = document.querySelector(" + JSON.stringify(selector) + "); if (!element) throw new Error('missing input'); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(element, " + JSON.stringify(value) + "); element.dispatchEvent(new Event('input', { bubbles: true })); return true; })()";
      await cdp.evalJs(script);
    };
    const check = async (name, fn) => {
      try {
        const detail = await fn();
        results.push({ name, status: "pass", detail: detail ?? null });
        console.log("PASS", name, detail ? JSON.stringify(detail).slice(0, 300) : "");
      } catch (error) {
        results.push({ name, status: "fail", detail: String(error && error.stack ? error.stack : error) });
        console.log("FAIL", name, String(error && error.message ? error.message : error));
      }
    };

    // ---------- login ----------
    await waitForPage(() => location.pathname === "/login" && Boolean(document.querySelector("#serverUrl")), 30000);
    await evalFn0(pageClickTokenAuth);
    await waitForPage(() => Boolean(document.querySelector("#token")));
    await fillInput("#serverUrl", "http://127.0.0.1:" + MOCK_PORT + "/miniflux");
    await fillInput("#token", MOCK_TOKEN);
    await sleep(250);
    await evalFn0(pageSubmitForm);
    await waitForPage(() => location.pathname === "/" && document.body.innerText.includes("Test Article 44"), 30000);
    await waitForPage(() => Boolean(localStorage.getItem(Object.keys(localStorage).find((k) => k.endsWith(":lastSyncTime")) || "none")), 30000);
    await sleep(900);

    // expand both categories so feed links are rendered
    await evalFn(pageExpandCategory, 1);
    await evalFn(pageExpandCategory, 2);
    await waitForPage(() => Boolean(document.querySelector('a[href="/feed/101"]')) && Boolean(document.querySelector('a[href="/feed/102"]')));

    // ---------- Phase A: no mutation interactions ----------
    await clickFilter("unread");
    await waitForPage(() => document.body.innerText.includes("Test Article 44"));
    await sleep(500);

    await check("C01/C03/C27 打开弹窗：仅打开、焦点在取消、确认按钮不覆盖触发点、真实未读 30", async () => {
      await clearLogs();
      await clickTrigger();
      await waitPopupOpen();
      const info = await popupInfo();
      assert.match(info.text, /全部标记为已读？|Mark all as read\?/);
      assert.match(info.text, /30/);
      assert.equal(info.focusSlot, "confirm-popover-cancel", "initial focus should be on cancel");
      assert.ok(info.hitInTrigger, "trigger center should still hit the trigger");
      assert.equal(info.hitInConfirm, false, "trigger center must not hit confirm");
      assert.ok(info.popup.top - info.trigger.bottom >= 6, "popup gap too small: " + (info.popup.top - info.trigger.bottom));
      assert.ok(Math.abs(info.popup.right - info.trigger.right) <= 2, "popup not end-aligned");
      assert.ok(info.confirm.top >= info.trigger.bottom, "confirm overlaps trigger vertically");
      const overlap = !(info.confirm.left >= info.trigger.right || info.confirm.right <= info.trigger.left || info.confirm.top >= info.trigger.bottom || info.confirm.bottom <= info.trigger.top);
      assert.equal(overlap, false, "confirm click area overlaps trigger");
      assert.ok(info.popup.width >= 320 && info.popup.width <= 360, "popup width out of range: " + info.popup.width);
      assert.equal(info.insideListPanel, false, "popup should be portaled outside the article list panel");
      assert.equal(info.descOverflow, false, "description overflows horizontally");
      assert.equal(info.popupOverflow, false, "popup overflows horizontally");
      assert.equal(markLogs(await serverState()).length, 0, "opening the popup must not send mark requests");
      await shot("01-open-global.png");
      return { focus: info.focusSlot, gap: info.popup.top - info.trigger.bottom, width: info.popup.width };
    });
    await pressEscape();
    await waitPopupClosed();

    await check("C02 双击触发按钮不执行批量标记已读", async () => {
      await clearLogs();
      const before = await serverState();
      await doubleClickTrigger();
      await sleep(600);
      if (await evalFn0(pagePopupExists)) {
        await pressEscape();
        await waitPopupClosed();
      }
      const after = await serverState();
      assert.equal(markLogs(after).length, 0);
      assert.equal(unreadAll(after), unreadAll(before));
      return { logs: markLogs(after).length };
    });

    await check("C04 点击取消：关闭且状态不变", async () => {
      await clearLogs();
      await clickTrigger();
      await waitPopupOpen();
      await clickSelector('[data-slot="confirm-popover-cancel"]');
      await waitPopupClosed();
      assert.equal(markLogs(await serverState()).length, 0);
      assert.equal(unreadAll(await serverState()), 30);
      return true;
    });

    await check("C05 点击右上角关闭：关闭且状态不变", async () => {
      await clearLogs();
      await clickTrigger();
      await waitPopupOpen();
      await clickSelector('[data-slot="confirm-popover-close"]');
      await waitPopupClosed();
      assert.equal(markLogs(await serverState()).length, 0);
      assert.equal(unreadAll(await serverState()), 30);
      return true;
    });

    await check("C06 点击弹窗外部：关闭", async () => {
      await clearLogs();
      await clickTrigger();
      await waitPopupOpen();
      await clickSelector(".article-list-header span.font-semibold");
      await waitPopupClosed();
      assert.equal(markLogs(await serverState()).length, 0);
      return true;
    });

    await check("C07 按 Esc：关闭", async () => {
      await clearLogs();
      await clickTrigger();
      await waitPopupOpen();
      await pressEscape();
      await waitPopupClosed();
      assert.equal(markLogs(await serverState()).length, 0);
      return true;
    });

    await check("C12/不阻挡界面：弹窗打开时可直接点击侧栏切换订阅源，旧弹窗关闭", async () => {
      await clearLogs();
      await clickTrigger();
      await waitPopupOpen();
      await clickSelector('a[href="/feed/101"]');
      await waitForPage(() => location.pathname === "/feed/101");
      await waitPopupClosed();
      assert.equal(markLogs(await serverState()).length, 0);
      await waitForPage(() => document.body.innerText.includes("Test Article 27") || document.body.innerText.includes("Test Article 29") || document.body.innerText.includes("Test Article 30"));
      return true;
    });

    await check("C20 长订阅源名称：说明换行且弹窗不溢出，真实计数 10", async () => {
      await clickLink("/feed/102");
      await waitForPage(() => location.pathname === "/feed/102");
      await sleep(500);
      await clearLogs();
      await clickTrigger();
      await waitPopupOpen();
      const info = await popupInfo();
      assert.ok(info.text.includes(LONG_NAME.slice(0, 14)), "long feed name missing from description");
      assert.match(info.text, /10/);
      assert.equal(info.descOverflow, false, "description overflows horizontally");
      assert.ok(info.descHeight > 36, "description should wrap onto multiple lines: " + info.descHeight);
      assert.equal(info.popupOverflow, false);
      await shot("02-open-long-feed-name.png");
      await pressEscape();
      await waitPopupClosed();
      assert.equal(markLogs(await serverState()).length, 0);
      return { descHeight: info.descHeight, popupWidth: info.popup.width };
    });

    await check("分类范围说明：真实未读 20", async () => {
      await clickLink("/category/1");
      await waitForPage(() => location.pathname === "/category/1");
      await sleep(500);
      await clickFilter("unread");
      await sleep(400);
      await clearLogs();
      await clickTrigger();
      await waitPopupOpen();
      const info = await popupInfo();
      assert.match(info.text, /Tech/);
      assert.match(info.text, /20/);
      const header = await evalFn0(pageHeaderCount);
      assert.equal(header, 20);
      await pressEscape();
      await waitPopupClosed();
      return { header };
    });

    await check("C18/C19 深色主题：弹窗样式随主题变量变化", async () => {
      const lightInfo = await (async () => {
        await clickLink("/");
        await waitForPage(() => location.pathname === "/");
        await sleep(400);
        await clickTrigger();
        await waitPopupOpen();
        const info = await popupInfo();
        await pressEscape();
        await waitPopupClosed();
        return info;
      })();
      await evalFn(pageSetTheme, "dark");
      await reload();
      await clickFilter("unread");
      await sleep(500);
      await clickTrigger();
      await waitPopupOpen();
      const darkInfo = await popupInfo();
      assert.notEqual(darkInfo.bg, lightInfo.bg, "popup background did not change with dark theme");
      await shot("03-open-dark.png");
      await pressEscape();
      await waitPopupClosed();
      await evalFn(pageSetTheme, "light");
      await reload();
      await clickFilter("unread");
      await sleep(500);
      return { bg: darkInfo.bg };
    });

    await check("C16/C17 窄窗口边界：弹窗自动收窄且不超出窗口", async () => {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 330, height: 640, deviceScaleFactor: 1, mobile: false });
      await sleep(700);
      await clickTrigger();
      await waitPopupOpen();
      const info = await popupInfo();
      assert.ok(info.popup.width <= 340 && info.popup.width <= info.viewport.width - 16 + 1, "popup width: " + info.popup.width + " viewport: " + info.viewport.width);
      assert.ok(info.popup.left >= 7.5, "popup left outside viewport: " + info.popup.left);
      assert.ok(info.popup.right <= info.viewport.width - 7.5, "popup right outside viewport: " + info.popup.right);
      assert.ok(info.popup.top >= 7.5, "popup top outside viewport: " + info.popup.top);
      assert.ok(info.popup.bottom <= info.viewport.height - 7.5, "popup bottom outside viewport: " + info.popup.bottom);
      assert.equal(info.insideListPanel, false);
      await shot("04-open-narrow.png");
      await pressEscape();
      await waitPopupClosed();
      await cdp.send("Emulation.clearDeviceMetricsOverride");
      await sleep(600);
      return { width: info.popup.width, viewport: info.viewport };
    });

    // ---------- Phase B: partial failure / rollback ----------
    await check("C10/C11 部分订阅源失败：提示与实际结果一致、失败源回滚、弹窗保持并可重试", async () => {
      await clickLink("/");
      await waitForPage(() => location.pathname === "/" && document.body.innerText.includes("Test Article 44"));
      await sleep(500);
      await control({ failFeedIds: [101], markAllDelayMs: 0 });
      await clearLogs();
      await clickTrigger();
      await waitPopupOpen();
      const before = await popupInfo();
      assert.match(before.text, /30/);
      await evalFn0(pageConfirmClick);
      await waitForPage(() => document.body.innerText.includes("1 个订阅源标记已读失败") || /mock feed failure/.test(document.body.innerText) || document.body.innerText.includes("标记已读失败"), 15000);
      await waitForPage(() => !document.querySelector('[data-slot="confirm-popover-confirm"]').getAttribute("aria-busy") || document.querySelector('[data-slot="confirm-popover-confirm"]').getAttribute("aria-busy") === "false", 15000);
      await sleep(300);
      const state = await serverState();
      assert.equal(unreadInFeed(state, 101), 20, "failed feed should be rolled back on the server");
      assert.equal(unreadInFeed(state, 102), 0, "succeeded feed should stay read on the server");
      const after = await evalFn0(pageHeaderCount);
      assert.equal(after, 20, "header count after partial failure: " + after);
      const info = await popupInfo();
      assert.match(info.text, /20/, "popup should show updated real count 20");
      assert.equal(info.confirm.disabled, false, "confirm should be enabled again after failure");
      assert.equal(await evalFn0(pagePopupExists), true, "popup should stay open after failure");
      await control({ failFeedIds: [] });
      await pressEscape();
      await waitPopupClosed();
      return { serverUnread101: 20, serverUnread102: 0, headerAfter: after };
    });

    await check("C21 当前未读为 0：触发按钮禁用且不打开弹窗", async () => {
      await clickLink("/feed/102");
      await waitForPage(() => location.pathname === "/feed/102");
      await sleep(500);
      assert.equal(await evalFn0(pageHeaderCount), 0);
      assert.equal(await evalFn0(pageTriggerDisabled), true, "trigger should be disabled at zero unread");
      await clearLogs();
      await evalFn0(() => {
        const t = document.querySelector('[data-testid="mark-all-read-trigger"]');
        t.click();
        return true;
      });
      await sleep(400);
      assert.equal(await evalFn0(pagePopupExists), false);
      assert.equal(markLogs(await serverState()).length, 0);
      return true;
    });

    // ---------- Phase C: success, double-confirm guard, reading session compatibility ----------
    await check("C08/C09/C23-C26 确认成功（含加载防重复）且阅读会话/滚动/正文保持", async () => {
      await clickLink("/feed/101");
      await waitForPage(() => location.pathname === "/feed/101");
      await sleep(500);
      await clickFilter("unread");
      await sleep(400);
      assert.equal(await evalFn0(pageHeaderCount), 20);
      const first = await evalFn0(pageFirstCardInfo);
      assert.ok(first, "no article card");
      await evalFn0(() => {
        const card = document.querySelector("[data-article-id]");
        if (!card) throw new Error("article card missing");
        card.click();
        return true;
      });
      await sleep(600);
      const navDebug = await evalFn0(() => ({
        path: location.pathname,
        cards: document.querySelectorAll("[data-article-id]").length,
        content: (document.querySelector(".article-content") || {}).innerText || "",
        header: (document.querySelector(".article-list-header") || {}).innerText || "",
      }));
      if (!navDebug.path.includes("/article/")) {
        throw new Error("card click did not navigate: " + JSON.stringify(navDebug));
      }
      await waitForPage(() => location.pathname.includes("/article/") && document.querySelector(".article-content") && document.querySelector(".article-content").innerText.trim().length > 0, 20000);
      await sleep(900);
      const pathBefore = await evalFn0(pagePath);
      const contentBefore = await evalFn0(pageArticleContent);
      const scrollBefore = await evalFn(pageSetListScroll, 140);
      await sleep(450);
      const scrollSet = await evalFn0(pageListScrollTop);
      const countBefore = await evalFn0(pageHeaderCount);
      await control({ markAllDelayMs: 700 });
      await clearLogs();
      await clickTrigger();
      await waitPopupOpen();
      const info = await popupInfo();
      assert.ok(info.text.includes(String(countBefore)), "popup count " + countBefore + " missing");
      await evalFn0(pageDoubleConfirm);
      await sleep(200);
      const loadingInfo = await popupInfo();
      assert.equal(loadingInfo.confirm.busy, "true", "confirm should be busy during request");
      assert.equal(loadingInfo.confirm.disabled, true, "confirm should be disabled during request");
      assert.match(loadingInfo.confirm.text, /正在处理|Processing/);
      await waitPopupClosed();
      await waitForPage(() => {
        const h = document.querySelector(".article-list-header");
        if (!h) return false;
        const m = h.innerText.match(/[0-9]+/);
        return m ? Number(m[0]) === 0 : /无未读|No unread/i.test(h.innerText);
      }, 20000);
      await sleep(500);
      const state = await serverState();
      assert.equal(state.entries.filter((e) => e.status === "unread").length, 0, "server entries not all read");
      const logs = markLogs(state);
      const byFeed = {};
      for (const log of logs) {
        byFeed[log.path] = (byFeed[log.path] || 0) + 1;
      }
      assert.equal(byFeed["/miniflux/v1/feeds/101/mark-all-as-read"], 1, "feed 101 requests: " + JSON.stringify(byFeed));
      assert.equal(logs.length, 1, "duplicate or unexpected requests detected: " + JSON.stringify(byFeed));
      const pathAfter = await evalFn0(pagePath);
      const contentAfter = await evalFn0(pageArticleContent);
      const scrollAfter = await evalFn0(pageListScrollTop);
      assert.equal(pathAfter, pathBefore, "current article route changed");
      assert.equal(contentAfter, contentBefore, "current article content changed");
      assert.ok(Math.abs(scrollAfter - scrollSet) <= 2, "list scroll position changed: " + scrollSet + " -> " + scrollAfter);
      const sidebar = await evalFn0(() => ({ f101: Boolean(document.querySelector('a[href="/feed/101"]')), f102: Boolean(document.querySelector('a[href="/feed/102"]')) }));
      assert.equal(sidebar.f101, true, "zero-unread feed 101 should remain in the unread session");
      // NF-READ-002：从零未读源切到有未读源后，旧零未读源会隐藏；当前选中的零未读源保留。
      assert.equal(sidebar.f102, false, "previously hidden zero-unread feed should stay hidden");
      const cardStill = await evalFn0(() => Boolean(document.querySelector("[data-article-id]")));
      assert.equal(cardStill, true, "read article should remain in the unread reading session list when on article route");
      assert.equal(await evalFn0(pageTriggerDisabled), true, "trigger should be disabled after all read");
      await shot("05-after-success-session-retained.png");
      await control({ markAllDelayMs: 0 });
      return { countBefore, scroll: [scrollSet, scrollAfter], requests: byFeed };
    });

    // ---------- Phase D: live count reaches zero while popup is open ----------
    await check("C22 弹窗期间后台同步使真实未读变 0：说明更新且确认按钮禁用", async () => {
      await control({ restoreUnread: [101] });
      await triggerSync();
      await waitForPage(() => {
        const h = document.querySelector(".article-list-header");
        return h && Number((h.innerText.match(/[0-9]+/) || [])[0]) === 20;
      }, 25000);
      await waitForPage(() => {
        const t = document.querySelector('[data-testid="mark-all-read-trigger"]');
        return t && !t.disabled;
      }, 15000);
      await clickTrigger();
      await waitPopupOpen();
      const before = await popupInfo();
      assert.match(before.text, /20/);
      await control({ markFeedsRead: [101] });
      await triggerSync();
      await waitForPage(() => {
        const p = document.querySelector('[data-slot="confirm-popover-content"]');
        const c = document.querySelector('[data-slot="confirm-popover-confirm"]');
        return Boolean(p && c && c.disabled && /(?:^|[^0-9])0\s*(?:篇|unread)/i.test(p.innerText));
      }, 25000);
      const after = await popupInfo();
      assert.equal(after.confirm.disabled, true, "confirm should be disabled after live count reaches 0");
      assert.equal(await evalFn0(pagePopupExists), true, "popup should remain open with disabled confirm");
      await shot("06-open-zero-after-sync.png");
      await pressEscape();
      await waitPopupClosed();
      await sleep(400);
      assert.equal(await evalFn0(pageTriggerDisabled), true);
      return { beforeText: before.text.slice(0, 40), confirmDisabled: after.confirm.disabled };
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
