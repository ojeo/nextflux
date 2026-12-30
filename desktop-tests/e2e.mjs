import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import {
  MOCK_PASSWORD,
  MOCK_TOKEN,
  MOCK_USERNAME,
  startMockMiniflux,
} from "./mock-miniflux.mjs";
import {
  AI_E2E_KEY,
  AI_SUMMARY_TEXT,
  startMockAiGateway,
} from "./mock-ai-gateway.mjs";

const ROOT = "F:\\Workspace\\miniflux_win";
const SUITE = path.join(ROOT, ".test-runtime", `e2e-suite-${Date.now()}`);
const MOCK_PORT = 18090;
const AI_PORT = 18091;
const CDP_PORT = 9330;
const SECRETS = [MOCK_TOKEN, MOCK_PASSWORD, "sk-e2e-secret", AI_E2E_KEY];

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

const defaultExe = path.join(
  ROOT,
  "release",
  "Nextflux-Portable-x64",
  "Nextflux.exe",
);
const targetExe = path.join(
  ROOT,
  "nextflux",
  "src-tauri",
  "target",
  "release",
  "nextflux.exe",
);
const sourceExe = argValue("--exe") || (fs.existsSync(defaultExe) ? defaultExe : targetExe);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function powershell(script) {
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ${script}`],
    { encoding: "utf8", windowsHide: true },
  ).trim();
}

function getProcessInfo(pid) {
  const output = powershell(
    `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { @{ alive = $true; title = $p.MainWindowTitle; handle = [int64]$p.MainWindowHandle } | ConvertTo-Json -Compress } else { '{\"alive\":false}' }`,
  );
  return JSON.parse(output || '{"alive":false}');
}

function moveWindow(pid, x, y, width, height) {
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class NextfluxWin32 {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")]
  public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")]
  public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", SetLastError=true)]
  public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
  public static bool MoveForPid(int pid, int x, int y, int w, int h) {
    bool ok = false;
    EnumWindows((hwnd, l) => {
      uint p; GetWindowThreadProcessId(hwnd, out p);
      if (p == (uint)pid && IsWindowVisible(hwnd)) { ok = MoveWindow(hwnd, x, y, w, h, true); return false; }
      return true;
    }, IntPtr.Zero);
    return ok;
  }
}
"@
[NextfluxWin32]::MoveForPid(${pid}, ${x}, ${y}, ${width}, ${height}) | Out-Null
`;
  powershell(script);
}

function getWindowState(pid) {
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class NextfluxWinState {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  public static IntPtr Find(int pid) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == (uint)pid && IsWindowVisible(h)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static bool Minimized(int pid) { var h = Find(pid); return h != IntPtr.Zero && IsIconic(h); }
  public static bool Foreground(int pid) { var h = Find(pid); return h != IntPtr.Zero && GetForegroundWindow() == h; }
  public static void Minimize(int pid) { var h = Find(pid); if (h != IntPtr.Zero) ShowWindow(h, 6); }
}
"@
@{ minimized = [NextfluxWinState]::Minimized(${pid}); foreground = [NextfluxWinState]::Foreground(${pid}); } | ConvertTo-Json -Compress
`;
  return JSON.parse(powershell(script) || '{"minimized":false,"foreground":false}');
}

function minimizeWindow(pid) {
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class NextfluxMinimize {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int cmd);
  public static void Minimize(int pid) {
    EnumWindows((h, l) => {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p == (uint)pid && IsWindowVisible(h)) { ShowWindow(h, 6); return false; }
      return true;
    }, IntPtr.Zero);
  }
}
"@
[NextfluxMinimize]::Minimize(${pid})
`;
  powershell(script);
}

function copyTree(source, destination) {
  const script = `
if (Test-Path -LiteralPath ${JSON.stringify(destination)}) { Remove-Item -Recurse -Force -LiteralPath ${JSON.stringify(destination)} }
Copy-Item -LiteralPath ${JSON.stringify(source)} -Destination ${JSON.stringify(destination)} -Recurse -Force
`;
  powershell(script);
}

async function waitExit(child, timeoutMs = 15000) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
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
    execFileSync("taskkill.exe", ["/PID", String(child.pid)], {
      stdio: "ignore",
      windowsHide: true,
    });
  } catch {
    // Already exited or window had no message loop yet.
  }
  if (await waitExit(child, 15000)) return true;
  try {
    execFileSync("taskkill.exe", ["/F", "/PID", String(child.pid)], {
      stdio: "ignore",
      windowsHide: true,
    });
  } catch {}
  return waitExit(child, 5000);
}

function launchApp(exe, cwd, cdpPort) {
  const env = { ...process.env };
  delete env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER;
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = `--remote-debugging-port=${cdpPort}`;
  const child = spawn(exe, [], {
    cwd,
    env,
    stdio: "ignore",
    windowsHide: false,
  });
  child.on("error", (error) => {
    console.error("launch error", error);
  });
  return child;
}

async function waitForCdp(port, timeoutMs = 30000) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (response.ok) {
        const list = await response.json();
        const page = list.find((item) => item.type === "page");
        if (page?.webSocketDebuggerUrl) return page;
      }
    } catch (error) {
      lastError = error;
    }
    await sleep(350);
  }
  throw new Error(`CDP did not become ready: ${lastError?.message || "timeout"}`);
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
  const events = [];
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(JSON.stringify(message.error)));
      else item.resolve(message.result);
    } else if (message.method) {
      events.push(message);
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
      expression: `(async () => { return (${expression}); })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(JSON.stringify(result.exceptionDetails));
    }
    return result.result?.value;
  };
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.enable");
  return { ws, send, evalJs, events };
}

async function waitFor(cdp, expression, timeoutMs = 20000) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      if (await cdp.evalJs(expression)) return true;
    } catch (error) {
      lastError = error;
    }
    await sleep(300);
  }
  throw new Error(`Timed out waiting for: ${expression} (${lastError?.message || ""})`);
}

async function fillInput(cdp, selector, value) {
  await cdp.evalJs(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    if (!element) throw new Error("missing input ${selector}");
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(element, ${JSON.stringify(value)});
    element.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
}

function scanSecrets(dir, secrets) {
  const findings = [];
  const secretBuffers = secrets.map((secret) => ({
    secret,
    buffer: Buffer.from(secret, "utf8"),
  }));
  const visit = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile()) {
        let stat;
        try {
          stat = fs.statSync(full);
        } catch {
          continue;
        }
        if (stat.size > 50 * 1024 * 1024) continue;
        let data;
        try {
          data = fs.readFileSync(full);
        } catch {
          continue;
        }
        for (const { secret, buffer } of secretBuffers) {
          if (data.includes(buffer)) {
            findings.push({ file: full, secret });
          }
        }
      }
    }
  };
  visit(dir);
  return findings;
}

function copyDir(source, destination) {
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true, force: true });
}

const results = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: "pass", detail: detail ?? null });
    console.log("PASS", name, detail ? JSON.stringify(detail).slice(0, 300) : "");
  } catch (error) {
    results.push({ name, status: "fail", detail: String(error?.stack || error) });
    console.log("FAIL", name, String(error?.message || error));
  }
}

async function main() {
  fs.mkdirSync(SUITE, { recursive: true });
  console.log("exe=", sourceExe);
  console.log("suite=", SUITE);
  assert.ok(fs.existsSync(sourceExe), "portable EXE not found");

  let mock = await startMockMiniflux({ port: MOCK_PORT, basePath: "/miniflux" });
  let aiGateway = null;
  let app = null;
  let cdp = null;
  let currentDir = path.join(SUITE, "便携 测试 目录");
  fs.mkdirSync(currentDir, { recursive: true });
  const exeName = "Nextflux.exe";
  let exe = path.join(currentDir, exeName);
  fs.copyFileSync(sourceExe, exe);

  try {
    aiGateway = await startMockAiGateway({ port: AI_PORT });
    app = launchApp(exe, "C:\\Windows", CDP_PORT);
    cdp = await connectCdp(CDP_PORT);

    await check("D03/D06 首次启动登录页与便携数据目录", async () => {
      await waitFor(cdp, `location.pathname === "/login" && Boolean(document.querySelector("#serverUrl"))`);
      const dataDir = path.join(currentDir, "data");
      for (const sub of ["webview", "config", "credentials", "cache", "logs"]) {
        assert.ok(fs.existsSync(path.join(dataDir, sub)), `missing data/${sub}`);
      }
      assert.ok(fs.existsSync(path.join(dataDir, "logs", "nextflux.log")));
      // Guard: WebView2 must not import Edge autofill data into the fresh
      // portable profile, and no account may be pre-populated.
      const prefill = await cdp.evalJs(`(() => {
        const accounts = JSON.parse(localStorage.getItem("accounts:v1") || "null");
        return {
          serverUrl: document.querySelector("#serverUrl")?.value || "",
          username: document.querySelector("#username")?.value || "",
          password: document.querySelector("#password")?.value || "",
          token: document.querySelector("#token")?.value || "",
          accountCount: accounts?.accounts?.length || 0,
        };
      })()`);
      assert.equal(prefill.serverUrl, "", "server URL was auto-filled");
      assert.equal(prefill.username, "", "username was auto-filled");
      assert.equal(prefill.password, "", "password was auto-filled");
      assert.equal(prefill.token, "", "token was auto-filled");
      assert.equal(prefill.accountCount, 0, "test profile already had an account");
      assert.equal(fs.readdirSync(path.join(dataDir, "credentials")).length, 0, "fresh profile had credential files");
      const sw = await cdp.evalJs(`navigator.serviceWorker.getRegistrations().then(r => r.length)`);
      assert.equal(sw, 0);
      return { dataDir, serviceWorkers: sw, prefill };
    });

    await check("D18 登录前 localStorage 无明文凭据", async () => {
      const storage = await cdp.evalJs(`JSON.stringify({local: {...localStorage}, session: {...sessionStorage}})`);
      for (const secret of [MOCK_TOKEN, MOCK_PASSWORD]) {
        assert.ok(!storage.includes(secret), "secret found before login");
      }
      return true;
    });

    await check("D14 无效 Token 被拒绝且不创建工作区", async () => {
      const clicked = await cdp.evalJs(`(() => {
        const button = Array.from(document.querySelectorAll("button")).find(b => /API Token|Token Auth/.test(b.innerText));
        if (!button) throw new Error("token auth button missing");
        button.click();
        return true;
      })()`);
      assert.equal(clicked, true);
      await waitFor(cdp, `Boolean(document.querySelector("#token"))`);
      await fillInput(cdp, "#serverUrl", `http://127.0.0.1:${MOCK_PORT}/miniflux`);
      await fillInput(cdp, "#token", "wrong-token");
      await sleep(250);
      await cdp.evalJs(`(() => { document.querySelector("form").requestSubmit(); return true; })()`);
      await sleep(1800);
      const state = await cdp.evalJs(`({path: location.pathname, text: document.body.innerText, accounts: localStorage.getItem("accounts:v1")})`);
      assert.equal(state.path, "/login");
      assert.ok(/认证失败|invalid|HTTP 401/i.test(state.text), "no authentication error shown");
      assert.ok(!state.accounts || !state.accounts.includes("\"hasCredentials\":true"), "invalid login saved an account");
      const logs = await (await fetch(`${mock.origin}/__test/logs`)).json();
      const meCalls = logs.filter((entry) => entry.path.endsWith("/v1/me"));
      assert.ok(meCalls.length >= 1);
      return { path: state.path };
    });

    let accountId = null;
    await check("D13/D14 Token 登录、子路径与端口、账户元数据不存密文", async () => {
      await fillInput(cdp, "#token", MOCK_TOKEN);
      await sleep(250);
      await cdp.evalJs(`(() => { document.querySelector("form").requestSubmit(); return true; })()`);
      await waitFor(cdp, `location.pathname === "/" && document.body.innerText.includes("Security Test Article")`, 30000);
      const info = await cdp.evalJs(`(() => {
        const accounts = JSON.parse(localStorage.getItem("accounts:v1"));
        const active = accounts.accounts.find(a => a.id === accounts.activeAccountId);
        return { path: location.pathname, accounts, active, allStorage: JSON.stringify({...localStorage}) + JSON.stringify({...sessionStorage}) };
      })()`);
      assert.equal(info.active.username, MOCK_USERNAME);
      assert.equal(info.active.serverUrl, `http://127.0.0.1:${MOCK_PORT}/miniflux`);
      assert.equal(info.active.hasCredentials, true);
      assert.equal(info.active.token, "");
      assert.equal(info.active.password, "");
      for (const secret of [MOCK_TOKEN, MOCK_PASSWORD]) {
        assert.ok(!info.allStorage.includes(secret), `secret leaked to storage: ${secret}`);
      }
      accountId = info.active.id;
      return { accountId };
    });

    await check("D13/D15 同步分页、分类、订阅源与文章缓存", async () => {
      const logs = await (await fetch(`${mock.origin}/__test/logs`)).json();
      const api = logs.filter((entry) => entry.path.startsWith("/miniflux/v1/"));
      const entriesCalls = api.filter((entry) => entry.path.endsWith("/v1/entries"));
      assert.ok(entriesCalls.some((entry) => entry.query.includes("before_entry_id=16")), "second page cursor request missing");
      assert.ok(entriesCalls.some((entry) => entry.query.includes("changed_after=")), "incremental replay request missing");
      assert.ok(api.some((entry) => entry.path.endsWith("/v1/feeds")));
      assert.ok(api.some((entry) => entry.path.endsWith("/v1/categories")));
      assert.ok(api.filter((entry) => entry.path.startsWith("/miniflux/v1/")).every((entry) => entry.hasAuthHeader));
      const cached = await cdp.evalJs(`(async () => {
        const state = JSON.parse(localStorage.getItem("accounts:v1"));
        const active = state.accounts.find((account) => account.id === state.activeAccountId);
        const db = await new Promise((resolve, reject) => {
          const request = indexedDB.open(active.databaseName);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const readAll = (store) => new Promise((resolve, reject) => {
          const request = db.transaction(store, "readonly").objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const feeds = await readAll("feeds");
        const categories = await readAll("categories");
        const articles = await readAll("articles");
        db.close();
        return {
          feedTitles: feeds.map((feed) => feed.title),
          categoryTitles: categories.map((category) => category.title),
          articleIds: articles.map((article) => article.id),
        };
      })()`);
      assert.ok(cached.feedTitles.includes("Nextflux Test Feed"));
      assert.ok(cached.feedTitles.includes("Second Test Feed"));
      assert.ok(cached.categoryTitles.includes("Tech"));
      assert.ok(cached.categoryTitles.includes("News"));
      assert.ok(cached.articleIds.includes(45));
      assert.ok(cached.articleIds.includes(1));
      const body = await cdp.evalJs(`document.body.innerText`);
      assert.ok(body.includes("Security Test Article"));
      assert.ok(!body.includes("window.__nextfluxXss"), "script text appeared in article preview");
      return { apiCalls: api.length, entryPages: entriesCalls.length, cachedArticles: cached.articleIds.length };
    });

    await check("D18 文章 HTML 净化、iframe 与危险协议处理", async () => {
      await cdp.evalJs(`(() => {
        const title = Array.from(document.querySelectorAll("h3")).find(el => el.textContent.trim() === "Security Test Article");
        if (!title) throw new Error("article card missing");
        let node = title;
        for (let i = 0; i < 6 && node; i += 1) {
          node.click();
          if (location.pathname.includes("/article/45")) break;
          node = node.parentElement;
        }
        return true;
      })()`);
      await waitFor(cdp, `location.pathname.includes("/article/45") && Boolean(document.querySelector(".article-content img[alt='safe image']"))`, 20000);
      await sleep(1000);
      const result = await cdp.evalJs(`(() => {
        const content = document.querySelector(".article-content");
        return {
          xss: window.__nextfluxXss ?? null,
          scripts: content.querySelectorAll("script").length,
          onAttrs: [...content.querySelectorAll("*")].flatMap(el => [...el.attributes].filter(a => a.name.toLowerCase().startsWith("on"))).length,
          badLinks: [...content.querySelectorAll("a")].filter(a => (a.getAttribute("href") || "").toLowerCase().startsWith("javascript:")).length,
          goodFrame: Boolean(content.querySelector("#good-frame")),
          badFrame: Boolean(content.querySelector("#bad-frame")),
          styled: Boolean(content.querySelector("#styled-paragraph")?.getAttribute("style")),
          iframeCount: content.querySelectorAll("iframe").length,
          safeImage: Boolean(content.querySelector("img[alt='safe image']")),
        };
      })()`);
      assert.equal(result.xss, null);
      assert.equal(result.scripts, 0);
      assert.equal(result.onAttrs, 0);
      assert.equal(result.badLinks, 0);
      assert.equal(result.goodFrame, true);
      assert.equal(result.badFrame, false);
      assert.equal(result.styled, true);
      assert.equal(result.safeImage, true);
      assert.equal(result.iframeCount, 1);
      const logs = await (await fetch(`${mock.origin}/__test/logs`)).json();
      const media = logs.filter((entry) => ["/image.png", "/embed", "/broken.png"].includes(entry.path) && !entry.path.startsWith("/miniflux"));
      assert.ok(media.some((entry) => entry.path === "/image.png"));
      assert.ok(media.some((entry) => entry.path === "/embed"));
      assert.ok(media.every((entry) => !entry.hasAuthHeader && !entry.hasToken));
      return result;
    });

    await check("D15 已读/未读与收藏写入", async () => {
      const before = (await (await fetch(`${mock.origin}/__test/state`)).json()).entries.find((entry) => entry.id === 45);
      const clickedRead = await cdp.evalJs(`(() => {
        const button = Array.from(document.querySelectorAll("button")).find(b => ["未读", "已读", "Mark as Unread", "Mark as Read"].includes((b.getAttribute("aria-label") || "").trim()));
        if (!button) throw new Error("read toggle missing");
        button.click();
        return true;
      })()`);
      assert.equal(clickedRead, true);
      await sleep(1400);
      const afterRead = (await (await fetch(`${mock.origin}/__test/state`)).json()).entries.find((entry) => entry.id === 45);
      assert.notEqual(afterRead.status, before.status);
      const starLabel = afterRead.starred ? "取消收藏" : "收藏";
      await cdp.evalJs(`(() => {
        const button = Array.from(document.querySelectorAll("button")).find(b => (b.getAttribute("aria-label") || "").trim() === ${JSON.stringify(starLabel)} || (b.getAttribute("aria-label") || "").trim() === "Star");
        if (!button) throw new Error("star button missing");
        button.click();
        return true;
      })()`);
      await sleep(1400);
      const afterStar = (await (await fetch(`${mock.origin}/__test/state`)).json()).entries.find((entry) => entry.id === 45);
      assert.equal(afterStar.starred, !afterRead.starred);
      return { beforeStatus: before.status, afterStatus: afterRead.status, starred: afterStar.starred };
    });

    await check("D17 外链使用系统浏览器且不离开主 WebView", async () => {
      const beforeLogs = await (await fetch(`${mock.origin}/__test/logs`)).json();
      const beforeOpened = beforeLogs.filter((entry) => entry.path === "/opened").length;
      const beforeUrl = await cdp.evalJs(`location.href`);
      await cdp.evalJs(`(() => { document.querySelector("#external-link").click(); return true; })()`);
      await sleep(2200);
      const afterUrl = await cdp.evalJs(`location.href`);
      assert.equal(afterUrl, beforeUrl);
      const afterLogs = await (await fetch(`${mock.origin}/__test/logs`)).json();
      const opened = afterLogs.filter((entry) => entry.path === "/opened");
      assert.ok(opened.length > beforeOpened, "system browser did not request the external URL");
      const newOnes = opened.slice(beforeOpened);
      assert.ok(newOnes.every((entry) => !entry.hasAuthHeader && !entry.hasToken), "external browser request carried Miniflux credentials");
      return { urlUnchanged: true, browserRequests: opened.length };
    });

    await check("D18 AI Key DPAPI 保存且不写入 LocalStorage", async () => {
      const saved = await cdp.evalJs(`window.__TAURI_INTERNALS__.invoke("ai_credential_save", { args: { apiKey: "sk-e2e-secret" } }).then(() => true)`);
      assert.equal(saved, true);
      const loaded = await cdp.evalJs(`window.__TAURI_INTERNALS__.invoke("ai_credential_load")`);
      assert.equal(loaded, "sk-e2e-secret");
      const storage = await cdp.evalJs(`JSON.stringify({...localStorage})`);
      assert.ok(!storage.includes("sk-e2e-secret"));
      return { loaded: true };
    });

    await check("D20 AI 配置与文章总结经原生通道（无 CORS 依赖）", async () => {
      // Open Settings from the account dropdown, then switch to the AI tab.
      const opened = await cdp.evalJs(`(() => {
        const profile = Array.from(document.querySelectorAll("button")).find(
          (button) => (button.innerText || "").includes(${JSON.stringify(`http://127.0.0.1:${MOCK_PORT}/miniflux`)}),
        );
        if (!profile) return false;
        profile.click();
        return true;
      })()`);
      assert.equal(opened, true, "profile menu trigger missing");
      await waitFor(cdp, `Array.from(document.querySelectorAll("[role=menuitem]")).some((item) => /设置|Settings/.test(item.textContent || ""))`);
      await cdp.evalJs(`(() => {
        const item = Array.from(document.querySelectorAll("[role=menuitem]")).find(
          (node) => /^(设置|Settings)$/.test((node.textContent || "").trim()),
        );
        if (!item) throw new Error("settings menu item missing");
        item.click();
        return true;
      })()`);
      await waitFor(cdp, `Array.from(document.querySelectorAll("button")).some((button) => (button.textContent || "").trim() === "AI")`);
      await cdp.evalJs(`(() => {
        const button = Array.from(document.querySelectorAll("button")).find(
          (node) => (node.textContent || "").trim() === "AI",
        );
        if (!button) throw new Error("AI settings tab missing");
        button.click();
        return true;
      })()`);
      await waitFor(cdp, `Boolean(document.querySelector("#aiApiKey"))`);
      await fillInput(cdp, "#aiApiKey", AI_E2E_KEY);
      await fillInput(cdp, "#aiBaseUrl", aiGateway.baseUrl);
      await fillInput(cdp, "#aiModel", "mock-model");
      await sleep(300);
      await cdp.evalJs(`(() => {
        const form = document.querySelector("#aiApiKey").closest("form");
        if (!form) throw new Error("AI settings form missing");
        form.requestSubmit();
        return true;
      })()`);
      await waitFor(
        cdp,
        `(() => {
          try {
            const settings = JSON.parse(localStorage.getItem("settings") || "{}");
            return settings.aiBaseUrl === ${JSON.stringify(aiGateway.baseUrl)};
          } catch {
            return false;
          }
        })()`,
        25000,
      );
      const savedState = await cdp.evalJs(`(() => {
        const settings = JSON.parse(localStorage.getItem("settings") || "{}");
        return {
          aiBaseUrl: settings.aiBaseUrl,
          aiModel: settings.aiModel,
          aiApiKey: settings.aiApiKey,
          storage: JSON.stringify({ ...localStorage }),
        };
      })()`);
      assert.equal(savedState.aiBaseUrl, aiGateway.baseUrl);
      assert.equal(savedState.aiModel, "mock-model");
      assert.equal(savedState.aiApiKey, "", "AI API key must not be written to localStorage");
      assert.ok(!savedState.storage.includes(AI_E2E_KEY), "AI API key leaked to storage");
      const storedKey = await cdp.evalJs(`window.__TAURI_INTERNALS__.invoke("ai_credential_load")`);
      assert.equal(storedKey, AI_E2E_KEY, "AI API key was not stored in DPAPI");
      assert.ok(fs.existsSync(path.join(currentDir, "data", "credentials", "ai-provider.bin")));
      const testRequests = aiGateway.requests.filter((entry) => entry.path === "/v1/chat/completions");
      assert.equal(testRequests.length, 1, "expected exactly one connection test request");
      assert.equal(testRequests[0].method, "POST");
      assert.equal(testRequests[0].origin, null, "connection test unexpectedly came from the WebView");
      assert.equal(testRequests[0].authValid, true);
      assert.equal(testRequests[0].body.stream, false);
      assert.equal(testRequests[0].body.maxTokens, 1);

      // Reload: the key must come back from DPAPI for the summary request.
      await cdp.send("Page.reload", { ignoreCache: true });
      await waitFor(
        cdp,
        `location.pathname.includes("/article/45") && Boolean(document.querySelector(".article-content img[alt='safe image']"))`,
        30000,
      );
      await waitFor(
        cdp,
        `Array.from(document.querySelectorAll("button")).some((button) => /AI 总结|AI Summary/.test(button.getAttribute("aria-label") || ""))`,
        20000,
      );
      await cdp.evalJs(`(() => {
        const button = Array.from(document.querySelectorAll("button")).find((node) =>
          /AI 总结|AI Summary/.test(node.getAttribute("aria-label") || ""),
        );
        if (!button) throw new Error("AI summarize button missing");
        button.click();
        return true;
      })()`);
      await waitFor(
        cdp,
        `(() => {
          const node = document.querySelector(".ai-summary");
          return Boolean(node && (node.innerText || "").includes(${JSON.stringify(AI_SUMMARY_TEXT)}));
        })()`,
        30000,
      );
      const summaryState = await cdp.evalJs(`(() => {
        const node = document.querySelector(".ai-summary");
        return {
          text: node?.innerText || "",
          bodyText: document.body.innerText,
          storage: JSON.stringify({ ...localStorage }),
        };
      })()`);
      assert.ok(summaryState.text.includes(AI_SUMMARY_TEXT), "summary text not rendered");
      assert.ok(!summaryState.text.includes("内部推理过程"), "reasoning content was not filtered");
      assert.ok(!/cors|failed to fetch|load failed/i.test(summaryState.bodyText), "CORS error text still shown");
      assert.ok(!summaryState.storage.includes(AI_E2E_KEY), "AI API key leaked to storage after summary");
      const streamRequests = aiGateway.requests.filter(
        (entry) => entry.path === "/v1/chat/completions" && entry.body.stream === true,
      );
      assert.equal(streamRequests.length, 1, "expected exactly one streaming summary request");
      assert.equal(streamRequests[0].origin, null, "summary request unexpectedly came from the WebView");
      assert.equal(streamRequests[0].authValid, true);
      assert.equal(streamRequests[0].body.messageCount, 2);
      assert.equal(streamRequests[0].body.hasArticleTitle, true);
      assert.equal(
        aiGateway.requests.filter((entry) => entry.method === "OPTIONS").length,
        0,
        "native AI transport must not send CORS preflight requests",
      );
      assert.ok(aiGateway.requests.every((entry) => entry.origin === null), "unexpected WebView-origin AI request");

      // Provider error bodies must surface as ordinary errors, not CORS failures.
      const nativeError = await cdp.evalJs(`window.__TAURI_INTERNALS__.invoke("ai_chat_test", { args: {
        baseUrl: ${JSON.stringify(aiGateway.baseUrl)},
        model: "mock-model",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 1,
        apiKey: "wrong-key",
      } }).then(() => "", (error) => String(error))`);
      assert.ok(nativeError.includes("invalid gateway api key"), `unexpected error: ${nativeError}`);
      assert.ok(aiGateway.requests.every((entry) => entry.origin === null), "error-path request came from the WebView");
      assert.equal(aiGateway.requests.filter((entry) => entry.method === "OPTIONS").length, 0);
      return {
        testRequests: testRequests.length,
        streamRequests: streamRequests.length,
        summary: AI_SUMMARY_TEXT,
        error: nativeError.slice(0, 120),
      };
    });

    await check("D19 窗口状态保存、数据解锁与凭据无明文", async () => {
      moveWindow(app.pid, 160, 110, 1120, 760);
      await sleep(700);
      const closed = await closeGracefully(app);
      assert.equal(closed, true);
      const statePath = path.join(currentDir, "data", "config", "window-state.json");
      assert.ok(fs.existsSync(statePath), "window-state.json missing");
      const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
      assert.ok(state.width > 900 && state.width < 1140, `unexpected window width ${state.width}`);
      assert.ok(state.height > 600 && state.height < 780, `unexpected window height ${state.height}`);
      const copied = path.join(SUITE, "data-copy-check");
      copyTree(path.join(currentDir, "data"), copied);
      assert.ok(fs.existsSync(path.join(copied, "webview", "EBWebView")));
      const findings = scanSecrets(path.join(currentDir, "data"), SECRETS);
      assert.deepEqual(findings, []);
      cdp.ws.close();
      cdp = null;
      app = null;
      return state;
    });

    await check("D18 日志脱敏（无 Token/密码/API Key）", async () => {
      const logFiles = fs.readdirSync(path.join(currentDir, "data", "logs"));
      for (const file of logFiles) {
        const content = fs.readFileSync(path.join(currentDir, "data", "logs", file), "utf8");
        for (const secret of SECRETS) assert.ok(!content.includes(secret));
        assert.ok(!/Authorization|x-auth-token/i.test(content));
      }
      return { logFiles };
    });

    // D07/D08: move the whole portable folder to a path with Chinese characters
    // and spaces on another drive, then run offline from a different CWD.
    const movedBase = path.join(os.tmpdir(), "Nextflux 便携 测试 " + Date.now());
    const movedDir = path.join(movedBase, "Nextflux-Portable-x64");
    fs.mkdirSync(movedBase, { recursive: true });
    copyTree(currentDir, movedDir);
    fs.rmSync(currentDir, { recursive: true, force: true });
    currentDir = movedDir;
    exe = path.join(currentDir, exeName);
    await mock.close();

    app = launchApp(exe, "C:\\Windows", CDP_PORT + 1);
    cdp = await connectCdp(CDP_PORT + 1);
    await check("D07/D08/D16 中文空格路径、不同盘符/工作目录、离线缓存可读", async () => {
      await waitFor(cdp, `location.pathname === "/" && document.body.innerText.includes("Security Test Article")`, 30000);
      const info = await cdp.evalJs(`({path: location.pathname, text: document.body.innerText, dataPath: "portable-moved"})`);
      assert.equal(info.path, "/");
      assert.ok(info.text.includes("Security Test Article"));
      assert.ok(!info.text.includes("登录到您的服务器"));
      const state = JSON.parse(fs.readFileSync(path.join(currentDir, "data", "config", "window-state.json"), "utf8"));
      assert.ok(fs.existsSync(path.join(currentDir, "data", "webview", "EBWebView")));
      return { movedDir: currentDir, windowState: state };
    });

    await check("D19 重启后窗口位置/大小恢复", async () => {
      await sleep(1500);
      const metrics = await cdp.evalJs(`({innerWidth: window.innerWidth, innerHeight: window.innerHeight, outerWidth: window.outerWidth, outerHeight: window.outerHeight, screenX: window.screenX, screenY: window.screenY})`);
      const state = JSON.parse(fs.readFileSync(path.join(currentDir, "data", "config", "window-state.json"), "utf8"));
      assert.ok(Math.abs(metrics.innerWidth - state.width) <= 48, `width not restored: ${metrics.innerWidth} vs ${state.width}`);
      assert.ok(Math.abs(metrics.innerHeight - state.height) <= 96, `height not restored: ${metrics.innerHeight} vs ${state.height}`);
      return { metrics, saved: state };
    });

    mock = await startMockMiniflux({ port: MOCK_PORT, basePath: "/miniflux" });
    await fetch(`${mock.origin}/__test/add-entry`, { method: "POST" });
    await check("D16 恢复网络后原有同步机制同步新文章", async () => {
      await waitFor(cdp, `document.body.innerText.includes("Security Test Article")`);
      const clicked = await cdp.evalJs(`(() => {
        const buttons = Array.from(document.querySelectorAll("button"));
        const sync = buttons.find(b => b.querySelector("svg.lucide-refresh-cw") || /同步|Sync/.test(b.getAttribute("aria-label") || ""));
        if (!sync) return false;
        sync.click();
        return true;
      })()`);
      assert.equal(clicked, true);
      await waitFor(cdp, `document.body.innerText.includes("New Entry 46")`, 30000);
      const logs = await (await fetch(`${mock.origin}/__test/logs`)).json();
      assert.ok(logs.some((entry) => entry.path.endsWith("/v1/entries") && entry.query.includes("changed_after=")));
      return { synced: true };
    });

    await check("D11 替换 EXE 升级后缓存与设置保留", async () => {
      const closed = await closeGracefully(app);
      assert.equal(closed, true);
      cdp.ws.close();
      cdp = null;
      app = null;
      fs.copyFileSync(sourceExe, exe);
      app = launchApp(exe, "C:\\Windows", CDP_PORT + 2);
      cdp = await connectCdp(CDP_PORT + 2);
      await waitFor(cdp, `location.pathname === "/" && document.body.innerText.includes("Security Test Article")`, 30000);
      const text = await cdp.evalJs(`document.body.innerText`);
      assert.ok(text.includes("Security Test Article"));
      assert.ok(text.includes("New Entry 46"));
      return true;
    });

    await check("D10 同目录单实例互斥、不同副本隔离", async () => {
      minimizeWindow(app.pid);
      await sleep(400);
      const before = getWindowState(app.pid);
      assert.equal(before.minimized, true, "first window was not minimized");
      const second = launchApp(exe, "C:\\Windows", CDP_PORT + 3);
      const secondExited = await waitExit(second, 15000);
      assert.equal(secondExited, true, "second instance did not exit after activating the existing window");
      assert.equal(second.exitCode, 0, "second instance should exit quietly with code 0");
      const secondInfo = getProcessInfo(second.pid);
      assert.equal(secondInfo.alive, false, "second instance must not stay open or show a prompt");
      const firstInfo = getProcessInfo(app.pid);
      assert.equal(firstInfo.alive, true);
      const after = getWindowState(app.pid);
      assert.equal(after.minimized, false, "existing window was not restored from minimized state");
      assert.equal(after.foreground, true, "existing window was not brought to the foreground");
      // A second copy in another directory is isolated and may run concurrently.
      const otherDir = path.join(SUITE, "other-copy");
      fs.mkdirSync(otherDir, { recursive: true });
      fs.copyFileSync(sourceExe, path.join(otherDir, exeName));
      const other = launchApp(path.join(otherDir, exeName), "C:\\Windows", CDP_PORT + 4);
      await sleep(3500);
      const otherInfo = getProcessInfo(other.pid);
      assert.equal(otherInfo.alive, true, "independent copy failed to start");
      assert.ok(fs.existsSync(path.join(otherDir, "data", "webview", "EBWebView")));
      await closeGracefully(other);
      return { secondExitCode: second.exitCode, restored: !after.minimized, foreground: after.foreground, independentCopyStarted: true };
    });

    await check("D09 不可写目录明确提示且不回退 AppData", async () => {
      const closed = await closeGracefully(app);
      assert.equal(closed, true);
      cdp.ws.close();
      cdp = null;
      app = null;
      const lockedDir = path.join(SUITE, "locked-copy");
      fs.mkdirSync(lockedDir, { recursive: true });
      fs.copyFileSync(sourceExe, path.join(lockedDir, exeName));
      // Deny writes only on data/ so the EXE itself can still be launched.
      fs.mkdirSync(path.join(lockedDir, "data"), { recursive: true });
      const user = process.env.USERNAME || os.userInfo().username;
      const appDataMarker = path.join(process.env.LOCALAPPDATA || "", "com.nextflux.desktop");
      const appDataExisted = fs.existsSync(appDataMarker);
      execFileSync("icacls.exe", [path.join(lockedDir, "data"), "/deny", `${user}:(OI)(CI)(W)`], {
        stdio: "ignore",
      });
      try {
        const blocked = launchApp(path.join(lockedDir, exeName), "C:\\Windows", CDP_PORT + 5);
        await sleep(2500);
        const info = getProcessInfo(blocked.pid);
        assert.equal(info.alive, true, "unwritable instance exited without a prompt");
        assert.match(info.title || "", /Nextflux/, "unwritable instance showed no native prompt");
        assert.ok(!fs.existsSync(path.join(lockedDir, "data", "logs")), "logs directory was created in a denied folder");
        if (!appDataExisted) {
          assert.ok(!fs.existsSync(appDataMarker), "unexpected AppData fallback directory");
        }
        await closeGracefully(blocked);
        return { title: info.title };
      } finally {
        execFileSync("icacls.exe", [path.join(lockedDir, "data"), "/remove:d", user], {
          stdio: "ignore",
        });
      }
    });

    console.log("SUITE_DONE");
  } finally {
    if (cdp) {
      try {
        cdp.ws.close();
      } catch {}
    }
    if (app) await closeGracefully(app);
    if (aiGateway) await aiGateway.close().catch(() => {});
    if (mock) await mock.close().catch(() => {});
    fs.writeFileSync(
      path.join(SUITE, "e2e-report.json"),
      JSON.stringify({ exe: sourceExe, suite: SUITE, results }, null, 2),
    );
  }

  const failed = results.filter((item) => item.status === "fail");
  console.log(`RESULT pass=${results.length - failed.length} fail=${failed.length}`);
  console.log("REPORT", path.join(SUITE, "e2e-report.json"));
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error("E2E fatal:", error);
  fs.writeFileSync(
    path.join(SUITE, "e2e-report.json"),
    JSON.stringify({ exe: sourceExe, suite: SUITE, results, fatal: String(error?.stack || error) }, null, 2),
  );
  process.exitCode = 1;
});
