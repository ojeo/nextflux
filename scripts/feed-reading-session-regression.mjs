import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startMockMiniflux, MOCK_TOKEN, MOCK_USERNAME } from "../desktop-tests/mock-miniflux.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const OUT = path.join(ROOT, "docs", "test-evidence", "feed-reading-session");
const MOCK_PORT = 18093;
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};

function parseArgs(argv) {
  const args = { phase: "after", shots: true };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--phase") args.phase = argv[++i];
    else if (argv[i] === "--no-shots") args.shots = false;
  }
  if (!["before", "after"].includes(args.phase)) {
    throw new Error("--phase must be before or after");
  }
  return args;
}

function startStaticServer(mockOrigin) {
  if (!fs.existsSync(path.join(DIST, "index.html"))) {
    throw new Error("dist/ missing; run the Vite build first");
  }
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://localhost");
      const pathname = decodeURIComponent(url.pathname);
      if (pathname.startsWith("/miniflux/")) {
        const proxyReq = http.request(
          mockOrigin + req.url,
          { method: req.method, headers: { ...req.headers, host: new URL(mockOrigin).host } },
          (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
            proxyRes.pipe(res);
          },
        );
        proxyReq.on("error", () => {
          res.writeHead(502);
          res.end("mock unavailable");
        });
        req.pipe(proxyReq);
        return;
      }
      let filePath = path.join(DIST, pathname === "/" ? "index.html" : pathname);
      if (!filePath.startsWith(DIST)) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        if (!path.extname(pathname)) filePath = path.join(DIST, "index.html");
        else {
          res.writeHead(404);
          res.end("not found");
          return;
        }
      }
      res.writeHead(200, {
        "content-type": MIME[path.extname(filePath)] || "application/octet-stream",
        "cache-control": "no-store",
      });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
  throw new Error("No Chrome/Edge found; set CHROME_PATH");
}

function waitForFile(file, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (fs.existsSync(file)) {
        clearInterval(timer);
        resolve(fs.readFileSync(file, "utf8"));
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error("timeout " + file));
      }
    }, 100);
  });
}

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (event) => reject(new Error("ws error " + event.message)));
      this.ws.addEventListener("message", (event) => {
        const msg = JSON.parse(event.data);
        if (msg.id) {
          const pending = this.pending.get(msg.id);
          if (!pending) return;
          this.pending.delete(msg.id);
          if (msg.error) pending.reject(new Error(JSON.stringify(msg.error)));
          else pending.resolve(msg.result);
        } else if (msg.method) {
          for (const handler of this.listeners.get(msg.method) || []) handler(msg.params);
        }
      });
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, handler) {
    const list = this.listeners.get(method) || [];
    list.push(handler);
    this.listeners.set(method, list);
  }
  close() {
    this.ws?.close();
  }
}

async function openBrowser(browserPath, width, height) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nextflux-feed-session-"));
  const child = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--metrics-recording-only",
      "--mute-audio",
      "--force-device-scale-factor=1",
      "--window-size=" + width + "," + height,
      "--user-data-dir=" + profileDir,
      "--remote-debugging-port=0",
      "about:blank",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  let devtoolsPort;
  try {
    devtoolsPort = Number(
      (await waitForFile(path.join(profileDir, "DevToolsActivePort"))).split("\n")[0],
    );
  } catch (error) {
    child.kill();
    throw new Error(error.message + " :: " + stderr);
  }
  const target = await (
    await fetch("http://127.0.0.1:" + devtoolsPort + "/json/new?about:blank", {
      method: "PUT",
    })
  ).json();
  const client = new Cdp(target.webSocketDebuggerUrl);
  await client.connect();
  const consoleErrors = [];
  await client.send("Runtime.enable");
  await client.send("Page.enable");
  await client.send("Network.enable");
  await client.send("Log.enable");
  await client.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  client.on("Runtime.exceptionThrown", (params) => {
    consoleErrors.push(
      "exception: " +
        (params.exceptionDetails?.exception?.description ||
          params.exceptionDetails?.text),
    );
  });
  client.on("Runtime.consoleAPICalled", (params) => {
    if (params.type === "error") {
      consoleErrors.push(
        params.args
          .map((arg) => arg.value ?? arg.description ?? "")
          .join(" "),
      );
    }
  });
  const evaluate = async (expression) => {
    const response = await client.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (response.exceptionDetails) {
      throw new Error(
        "Page exception: " +
          (response.exceptionDetails.exception?.description ||
            response.exceptionDetails.text),
      );
    }
    return response.result?.value;
  };
  const waitFor = async (expression, timeoutMs = 20000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        if (await evaluate(expression)) return true;
      } catch {
        /* navigation in progress */
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(
      "Timed out waiting for: " +
        expression +
        " :: " +
        consoleErrors.slice(-5).join(" | "),
    );
  };
  const navigate = async (url) => {
    await client.send("Page.navigate", { url });
    await waitFor("document.readyState === 'complete'", 30000);
  };
  const close = () => {
    client.close();
    child.kill();
    try {
      fs.rmSync(profileDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  };
  const version = await client.send("Browser.getVersion");
  return {
    evaluate,
    waitFor,
    navigate,
    close,
    version,
    consoleErrors,
    send: (method, params) => client.send(method, params),
  };
}

async function settle(page, ms = 260) {
  await page.evaluate(
    "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, " +
      ms +
      "))))",
  );
}

async function screenshot(page, name) {
  const result = await page.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
  });
  fs.writeFileSync(path.join(OUT, name + ".png"), Buffer.from(result.data, "base64"));
}

function sidebarState() {
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const feeds = [...document.querySelectorAll('a[href^="/feed/"]')]
    .filter(visible)
    .map((link) => {
      const id = link.getAttribute("href").split("/")[2];
      return {
        id,
        active: link.getAttribute("data-active") || link.closest("[data-active]")?.getAttribute("data-active") || null,
        readDone: link.getAttribute("data-read-done"),
        hasReadCheck: Boolean(link.querySelector("svg.lucide-circle-check")),
        text: (link.textContent || "").trim(),
        title: link.getAttribute("aria-label"),
      };
    });
  const categories = [...document.querySelectorAll('a[href^="/category/"]')]
    .filter(visible)
    .map((link) => {
      const id = link.getAttribute("href").split("/")[2];
      return {
        id,
        active: link.getAttribute("data-active") || link.closest("[data-active]")?.getAttribute("data-active") || null,
        text: (link.textContent || "").trim(),
      };
    });
  const cleanup = document.querySelector("[data-clean-read-feeds]");
  return {
    pathname: location.pathname,
    feeds,
    categories,
    cleanup: cleanup
      ? { disabled: cleanup.disabled, label: cleanup.getAttribute("aria-label") }
      : null,
    totalUnread: (() => {
      const allText = document.body.innerText || "";
      const match = allText.match(/\b(\d+)\s+unread articles?\b/i);
      return match ? Number(match[1]) : null;
    })(),
  };
}

async function readDbSummary() {
  const accounts = JSON.parse(localStorage.getItem("accounts:v1") || "{}");
  const account = accounts.accounts.find((item) => item.id === accounts.activeAccountId);
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(account.databaseName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const articles = await new Promise((resolve, reject) => {
    const tx = db.transaction("articles", "readonly");
    const request = tx.objectStore("articles").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.close();
  const unread = {};
  for (const article of articles) {
    if (article.status === "unread") {
      unread[article.feedId] = (unread[article.feedId] || 0) + 1;
    }
  }
  return { unread, totalUnread: Object.values(unread).reduce((a, b) => a + b, 0) };
}

async function readServerSummary(mock) {
  const response = await fetch(mock.origin + "/__test/state");
  const state = await response.json();
  const unread = {};
  for (const entry of state.entries) {
    if (entry.status === "unread") {
      unread[entry.feed_id] = (unread[entry.feed_id] || 0) + 1;
    }
  }
  return { unread, totalUnread: Object.values(unread).reduce((a, b) => a + b, 0) };
}

async function markServerFeedRead(mock, feedId) {
  const state = await (await fetch(mock.origin + "/__test/state")).json();
  const ids = state.entries
    .filter((entry) => entry.feed_id === feedId && entry.status === "unread")
    .map((entry) => entry.id);
  if (!ids.length) return 0;
  const response = await fetch(mock.origin + "/miniflux/v1/entries", {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      "x-auth-token": MOCK_TOKEN,
    },
    body: JSON.stringify({ entry_ids: ids, status: "read" }),
  });
  if (!response.ok) throw new Error("mock mark read failed: " + response.status);
  return ids.length;
}

async function setupAccount(page, base, mock, serverUrl) {
  const accountId = JSON.stringify([serverUrl, "42"]);
  const databaseName = "minifluxReader:" + encodeURIComponent(accountId);
  const account = {
    id: accountId,
    serverUrl,
    username: MOCK_USERNAME,
    password: "",
    userId: "42",
    token: MOCK_TOKEN,
    authType: "token",
    hasCredentials: true,
    databaseName,
  };
  const settings = {
    showUnreadByDefault: true,
    defaultExpandCategory: true,
    reduceMotion: true,
    readSessionCleanup: "onRefresh",
    unreadFeedVisibility: "session",
  };
  await page.navigate(base + "/__blank.html");
  await page.evaluate(
    "(function(){ localStorage.clear(); localStorage.setItem('accounts:v1', " +
      JSON.stringify(JSON.stringify({ accounts: [account], activeAccountId: accountId })) +
      "); localStorage.setItem('i18nextLng', 'en-US'); localStorage.setItem('settings', " +
      JSON.stringify(JSON.stringify(settings)) +
      "); return true; })()",
  );
  await page.navigate(base + "/");
  await page.waitFor(
    "!!document.querySelector('a[href=\"/feed/101\"]') && document.querySelectorAll('[data-article-id]').length > 0",
    60000,
  );
  await settle(page, 800);
}

async function clickSidebarFeed(page, feedId) {
  const clicked = await page.evaluate(
    "(function(){ const links=[...document.querySelectorAll('a[href=\"/feed/" +
      feedId +
      "\"]')].filter((el)=>{const r=el.getBoundingClientRect(); return r.width>0 && r.height>0;}); if(!links.length) return false; links[0].click(); return true; })()",
  );
  if (!clicked) throw new Error("sidebar feed link not found: " + feedId);
  await page.waitFor("location.pathname.startsWith('/feed/" + feedId + "')", 10000);
  await settle(page);
}

async function clickHeaderMarkAllRead(page) {
  const opened = await page.evaluate(
    "(function(){ const header=document.querySelector('.article-list-header'); if(!header) return false; const btn=[...header.querySelectorAll('button')].find((b)=>b.querySelector('svg.lucide-circle-check')); if(!btn || btn.disabled) return false; btn.click(); return true; })()",
  );
  if (!opened) throw new Error("mark-all-read header button not found");
  await page.waitFor(
    "[...document.querySelectorAll('[role=\"menuitem\"]')].some((el)=>el.textContent.trim().toLowerCase().includes('mark all as read'))",
    10000,
  );
  const clicked = await page.evaluate(
    "(function(){ const item=[...document.querySelectorAll('[role=\"menuitem\"]')].find((el)=>el.textContent.trim().toLowerCase().includes('mark all as read')); if(!item) return false; item.click(); return true; })()",
  );
  if (!clicked) throw new Error("mark-all-read menu item not found");
  await settle(page, 500);
}

async function clickSidebarSync(page) {
  const clicked = await page.evaluate(
    "(function(){ const header=document.querySelector('.sidebar-header'); if(!header) return false; const btn=[...header.querySelectorAll('button')].find((b)=>b.querySelector('svg.lucide-refresh-cw')); if(!btn || btn.disabled) return false; btn.click(); return true; })()",
  );
  if (!clicked) throw new Error("sidebar sync button not found");
  await settle(page, 500);
}

async function openSettings(page) {
  const opened = await page.evaluate(
    "(function(){ const profile=document.querySelector('.profile-button button'); if(!profile) return false; profile.click(); return true; })()",
  );
  if (!opened) throw new Error("profile button not found");
  await page.waitFor(
    "[...document.querySelectorAll('[role=\"menuitem\"]')].some((el)=>el.textContent.trim() === 'Settings')",
    10000,
  );
  const clicked = await page.evaluate(
    "(function(){ const item=[...document.querySelectorAll('[role=\"menuitem\"]')].find((el)=>el.textContent.trim() === 'Settings'); if(!item) return false; item.click(); return true; })()",
  );
  if (!clicked) throw new Error("settings menu item not found");
  await page.waitFor(
    "!!document.querySelector('[data-slot=\"dialog-content\"]') && (document.body.innerText || '').includes('Unread feed visibility')",
    15000,
  );
  await settle(page);
}

async function closeSettings(page) {
  const closed = await page.evaluate(
    "(function(){ const btn=document.querySelector('[data-slot=\"dialog-content\"] [data-slot=\"dialog-close\"]'); if(!btn) return false; btn.click(); return true; })()",
  );
  if (!closed) throw new Error("settings close button not found");
  await page.waitFor("!document.querySelector('[data-slot=\"dialog-content\"]')", 10000);
  await settle(page);
}

async function selectSetting(page, labelText, optionText) {
  const opened = await page.evaluate(
    "(function(){ const label=[...document.querySelectorAll('[id$=\"-label\"]')].find((el)=>el.textContent.trim() === " +
      JSON.stringify(labelText) +
      "); if(!label) return false; const field=label.closest('[data-slot=\"field\"]') || label.parentElement?.parentElement?.parentElement; if(!field) return false; const trigger=field.querySelector('[data-slot=\"select-trigger\"]'); if(!trigger) return false; trigger.click(); return true; })()",
  );
  if (!opened) throw new Error("setting select not found: " + labelText);
  await page.waitFor(
    "[...document.querySelectorAll('[data-slot=\"select-item\"]')].some((el)=>el.textContent.trim().includes(" +
      JSON.stringify(optionText) +
      "))",
    10000,
  );
  const selected = await page.evaluate(
    "(function(){ const item=[...document.querySelectorAll('[data-slot=\"select-item\"]')].find((el)=>el.textContent.trim().includes(" +
      JSON.stringify(optionText) +
      ")); if(!item) return false; item.click(); return true; })()",
  );
  if (!selected) throw new Error("setting option not found: " + optionText);
  await settle(page, 400);
}

async function clickFilterTab(page, label) {
  const clicked = await page.evaluate(
    "(function(){ const footer=document.querySelector('.article-list-footer'); if(!footer) return false; const tab=[...footer.querySelectorAll('[role=\"tab\"]')].find((el)=>el.textContent.trim() === " +
      JSON.stringify(label) +
      "); if(!tab) return false; tab.click(); return true; })()",
  );
  if (!clicked) throw new Error("filter tab not found: " + label);
  await settle(page, 400);
}

async function toggleCategory(page, categoryId) {
  const selector = JSON.stringify('a[href="/category/' + categoryId + '"]');
  const clicked = await page.evaluate(
    "(function(){ const link=document.querySelector(" +
      selector +
      "); const item=link?.closest('[data-sidebar=\"menu-item\"]'); const btn=item?.querySelector('button[data-sidebar=\"menu-action\"]'); if(!btn) return false; btn.click(); return true; })()",
  );
  if (!clicked) throw new Error("category collapse trigger not found: " + categoryId);
  await settle(page, 300);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const browserPath = findBrowser();
  const mock = await startMockMiniflux({ port: MOCK_PORT });
  const { server, port } = await startStaticServer(mock.origin);
  const base = "http://127.0.0.1:" + port;
  fs.mkdirSync(OUT, { recursive: true });
  const results = {
    phase: args.phase,
    generatedAt: new Date().toISOString(),
    browser: null,
    mock: { origin: mock.origin, baseUrl: mock.baseUrl },
    assertions: [],
    steps: [],
    screenshots: [],
    pageErrors: [],
  };
  const assert = (name, ok, detail) => {
    results.assertions.push({ name, ok: Boolean(ok), detail: detail ?? null });
    console.log((ok ? "PASS " : "FAIL ") + name + (detail !== undefined ? " :: " + detail : ""));
  };
  const recordStep = async (name, page, extra = {}) => {
    const state = await page.evaluate("(" + sidebarState.toString() + ")()");
    const db = await page.evaluate("(" + readDbSummary.toString() + ")()");
    const serverState = await readServerSummary(mock);
    const entry = { name, sidebar: state, db, server: serverState, ...extra };
    results.steps.push(entry);
    console.log("[step] " + name + " " + JSON.stringify({ sidebar: state, db, server: serverState }));
    return entry;
  };
  const shot = async (page, name) => {
    if (!args.shots) return;
    await screenshot(page, name);
    results.screenshots.push(name + ".png");
    console.log("[shot] " + name);
  };
  const hasFeed = (state, id) => state.feeds.some((feed) => feed.id === String(id));
  const hasCategory = (state, id) => state.categories.some((cat) => cat.id === String(id));
  const feedById = (state, id) => state.feeds.find((feed) => feed.id === String(id));

  const page = await openBrowser(browserPath, 1440, 900);
  try {
    results.browser = {
      product: page.version.product,
      revision: page.version.revision,
      userAgent: page.version.userAgent,
    };
    await setupAccount(page, base, mock, base + "/miniflux");

    if (args.phase === "before") {
      const initial = await recordStep("initial", page);
      assert("baseline: both feeds and categories are visible", hasFeed(initial.sidebar, 101) && hasFeed(initial.sidebar, 102) && hasCategory(initial.sidebar, 1) && hasCategory(initial.sidebar, 2));
      await shot(page, "before-initial");

      await clickSidebarFeed(page, 101);
      await clickHeaderMarkAllRead(page);
      await page.waitFor(
        "!([...document.querySelectorAll('a[href=\"/feed/101\"]')].some((el)=>{const r=el.getBoundingClientRect(); return r.width>0 && r.height>0;}))",
        15000,
      );
      await settle(page);
      const feedZero = await recordStep("feed-101-zero", page);
      assert("baseline: zero-unread feed 101 disappears", !hasFeed(feedZero.sidebar, 101));
      assert("baseline: category Tech disappears with its last visible feed", !hasCategory(feedZero.sidebar, 1) && hasCategory(feedZero.sidebar, 2));
      assert("baseline: real unread counts are zero for feed 101", (feedZero.db.unread["101"] || 0) === 0, feedZero.db);
      await shot(page, "before-feed-zero");

      await clickSidebarFeed(page, 102);
      await clickHeaderMarkAllRead(page);
      await page.waitFor(
        "!([...document.querySelectorAll('a[href=\"/feed/102\"]')].some((el)=>{const r=el.getBoundingClientRect(); return r.width>0 && r.height>0;}))",
        15000,
      );
      await settle(page);
      const allZero = await recordStep("all-zero", page);
      assert("baseline: both feeds disappear after all unread are read", !hasFeed(allZero.sidebar, 101) && !hasFeed(allZero.sidebar, 102));
      assert("baseline: both categories disappear after all unread are read", allZero.sidebar.categories.length === 0);
      await shot(page, "before-category-zero");
    } else {
      const initial = await recordStep("initial", page);
      assert("after: both feeds and categories are visible in session mode", hasFeed(initial.sidebar, 101) && hasFeed(initial.sidebar, 102) && hasCategory(initial.sidebar, 1) && hasCategory(initial.sidebar, 2));
      assert("after: initial real unread counts match mock server", JSON.stringify(initial.db.unread) === JSON.stringify(initial.server.unread), { db: initial.db, server: initial.server });
      await shot(page, "after-initial");

      // Start on the positive feed 102 so feed 101 can become zero through a
      // background sync without a route change. It must remain in the session
      // until the user explicitly cleans it or navigates away from a zero source.
      await clickSidebarFeed(page, 102);
      await settle(page);
      const markedA = await markServerFeedRead(mock, 101);
      assert("F09: mock server marked feed 101 read for background sync", markedA > 0, markedA);
      await clickSidebarSync(page);
      await page.waitFor(
        "!!document.querySelector('a[href=\"/feed/101\"][data-read-done=\"true\"]')",
        20000,
      );
      await settle(page, 800);
      const backgroundZero = await recordStep("background-zero", page, { markedA });
      assert("F09: background zero-unread feed 101 stays visible while feed 102 is selected", hasFeed(backgroundZero.sidebar, 101) && feedById(backgroundZero.sidebar, 101).active !== "true");
      assert("new: zero-unread row shows numeric 0 instead of a check icon", feedById(backgroundZero.sidebar, 101).readDone === "true" && feedById(backgroundZero.sidebar, 101).text.endsWith("0") && feedById(backgroundZero.sidebar, 101).hasReadCheck === false, feedById(backgroundZero.sidebar, 101));
      assert("F09: real unread counts are feed 101=0 and feed 102=10", (backgroundZero.db.unread["101"] || 0) === 0 && (backgroundZero.db.unread["102"] || 0) === 10, backgroundZero.db);
      assert("F09: mock server counts are feed 101=0 and feed 102=10", (backgroundZero.server.unread["101"] || 0) === 0 && (backgroundZero.server.unread["102"] || 0) === 10, backgroundZero.server);
      assert("F13: cleanup is enabled for a non-protected zero-unread feed", backgroundZero.sidebar.cleanup && backgroundZero.sidebar.cleanup.disabled === false, backgroundZero.sidebar.cleanup);
      await shot(page, "after-background-zero");

      const beforeCleanupPath = backgroundZero.sidebar.pathname;
      const clickedCleanup = await page.evaluate(
        "(function(){ const btn=document.querySelector('[data-clean-read-feeds]'); if(!btn || btn.disabled) return false; btn.click(); return true; })()",
      );
      assert("F13/F14: cleanup button can be clicked", clickedCleanup);
      await page.waitFor(
        "!document.querySelector('a[href=\"/feed/101\"]') && !!document.querySelector('a[href=\"/feed/102\"]')",
        10000,
      );
      await settle(page);
      const cleaned = await recordStep("cleaned", page);
      assert("F13: cleanup removes zero-unread feed 101", !hasFeed(cleaned.sidebar, 101));
      assert("F14: cleanup protects currently selected positive feed 102", hasFeed(cleaned.sidebar, 102) && feedById(cleaned.sidebar, 102).active === "true");
      assert("F13: empty Tech category disappears, selected News category stays", !hasCategory(cleaned.sidebar, 1) && hasCategory(cleaned.sidebar, 2));
      assert("F14: cleanup does not change the route", cleaned.sidebar.pathname === beforeCleanupPath, { before: beforeCleanupPath, after: cleaned.sidebar.pathname });
      await shot(page, "after-cleanup");

      const added = await (
        await fetch(mock.origin + "/__test/add-entry", { method: "POST" })
      ).json();
      await clickSidebarSync(page);
      await page.waitFor(
        "!!document.querySelector('a[href=\"/feed/101\"]') && !!document.querySelector('a[href=\"/feed/102\"]')",
        20000,
      );
      await settle(page, 800);
      const readded = await recordStep("new-unread", page, { added });
      assert("F11/F16: newly unread feed 101 returns after sync", hasFeed(readded.sidebar, 101));
      assert("F11: feed 101 count is real and positive", (readded.db.unread["101"] || 0) === 1, readded.db);
      assert("F11: mock server received the new unread entry", (readded.server.unread["101"] || 0) === 1, readded.server);
      assert("F10/F16: existing selected positive feed 102 remains", hasFeed(readded.sidebar, 102) && feedById(readded.sidebar, 102).active === "true");
      assert("F16: Tech category returns with feed 101", hasCategory(readded.sidebar, 1));
      await shot(page, "after-new-unread");

      await clickSidebarFeed(page, 101);
      await clickHeaderMarkAllRead(page);
      await page.waitFor(
        "!!document.querySelector('a[href=\"/feed/101\"][data-read-done=\"true\"]')",
        15000,
      );
      await settle(page);
      const feedZero = await recordStep("feed-101-zero", page);
      assert("F02/F05: zero-unread feed 101 stays visible and selected", hasFeed(feedZero.sidebar, 101) && feedById(feedZero.sidebar, 101).active === "true");
      assert("F08: category Tech stays visible with zero-unread feed", hasCategory(feedZero.sidebar, 1));
      assert("new: selected zero-unread row shows numeric 0 and no check icon", feedById(feedZero.sidebar, 101).readDone === "true" && feedById(feedZero.sidebar, 101).text.endsWith("0") && feedById(feedZero.sidebar, 101).hasReadCheck === false, feedById(feedZero.sidebar, 101));
      assert("F02: real unread count for feed 101 is zero", (feedZero.db.unread["101"] || 0) === 0, feedZero.db);
      assert("F02: mock server status for feed 101 is read", (feedZero.server.unread["101"] || 0) === 0, feedZero.server);
      assert("F02: feed 102 real count stays unchanged", (feedZero.db.unread["102"] || 0) === 10, feedZero.db);
      await shot(page, "after-feed-zero");

      // F21/F28: collapsing a category must survive sync and viewport changes;
      // the session member is still retained when the category is reopened.
      await toggleCategory(page, 1);
      await page.waitFor(
        "!([...document.querySelectorAll('a[href=\"/feed/101\"]')].some((el)=>{const r=el.getBoundingClientRect(); return r.width>0 && r.height>0;}))",
        10000,
      );
      assert("F21: collapsing category Tech hides its feed rows", true);
      await page.send("Emulation.setDeviceMetricsOverride", {
        width: 1280,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settle(page, 300);
      const collapsedAfterResize = await page.evaluate(
        "!([...document.querySelectorAll('a[href=\"/feed/101\"]')].some((el)=>{const r=el.getBoundingClientRect(); return r.width>0 && r.height>0;}))",
      );
      assert("F21: window resize does not force a collapsed category open", collapsedAfterResize);
      await clickSidebarSync(page);
      await page.waitFor(
        "!([...document.querySelectorAll('a[href=\"/feed/101\"]')].some((el)=>{const r=el.getBoundingClientRect(); return r.width>0 && r.height>0;}))",
        15000,
      );
      await settle(page, 500);
      const collapsedAfterSync = await page.evaluate(
        "!([...document.querySelectorAll('a[href=\"/feed/101\"]')].some((el)=>{const r=el.getBoundingClientRect(); return r.width>0 && r.height>0;}))",
      );
      assert("F21/F28: manual category collapse survives a sync without auto-scroll", collapsedAfterSync);
      await page.send("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await settle(page, 300);
      await toggleCategory(page, 1);
      await page.waitFor(
        "!!document.querySelector('a[href=\"/feed/101\"][data-read-done=\"true\"]')",
        10000,
      );
      await settle(page, 300);
      const afterReopen = await recordStep("after-category-reopen", page);
      assert("F21: feed 101 session member survives collapse, sync and resize", hasFeed(afterReopen.sidebar, 101) && feedById(afterReopen.sidebar, 101).readDone === "true");

      // New behavior: leaving a fully-read selected feed for another feed hides
      // other zero-unread members. Feed 102 is positive and stays.
      await clickSidebarFeed(page, 102);
      await page.waitFor(
        "!document.querySelector('a[href=\"/feed/101\"]') && !!document.querySelector('a[href=\"/feed/102\"]')",
        10000,
      );
      await settle(page);
      const switched = await recordStep("switch-from-read", page);
      assert("new: switching from a zero-unread selected feed hides other zero-unread feeds", !hasFeed(switched.sidebar, 101));
      assert("new: empty Tech category hides with the removed zero feed", !hasCategory(switched.sidebar, 1) && hasCategory(switched.sidebar, 2));
      assert("new: newly selected positive feed 102 stays selected", hasFeed(switched.sidebar, 102) && feedById(switched.sidebar, 102).active === "true");
      assert("new: switch does not change real counts", (switched.db.unread["101"] || 0) === 0 && (switched.db.unread["102"] || 0) === 10, switched.db);
      await shot(page, "after-switch-from-read");

      await clickHeaderMarkAllRead(page);
      await page.waitFor(
        "!!document.querySelector('a[href=\"/feed/102\"][data-read-done=\"true\"]')",
        15000,
      );
      await settle(page);
      const allZero = await recordStep("all-zero", page);
      assert("F06/F08: selected zero-unread feed 102 remains visible", hasFeed(allZero.sidebar, 102) && feedById(allZero.sidebar, 102).active === "true");
      assert("new: selected zero-unread feed 102 shows numeric 0 and no check icon", feedById(allZero.sidebar, 102).text.endsWith("0") && feedById(allZero.sidebar, 102).hasReadCheck === false, feedById(allZero.sidebar, 102));
      assert("new: only the selected zero-unread feed remains after switching from a read feed", !hasFeed(allZero.sidebar, 101) && !hasCategory(allZero.sidebar, 1) && hasCategory(allZero.sidebar, 2));
      assert("F06: all real unread counts are zero", allZero.db.totalUnread === 0, allZero.db);
      assert("F06: mock server unread count is zero", allZero.server.totalUnread === 0, allZero.server);
      assert("F14: cleanup has no unprotected candidate and is disabled", allZero.sidebar.cleanup && allZero.sidebar.cleanup.disabled === true, allZero.sidebar.cleanup);
      await shot(page, "after-category-zero");

      // F30: a fresh page on a zero-unread feed route protects that real feed.
      await page.navigate(base + "/feed/101");
      await page.waitFor(
        "!!document.querySelector('a[href=\"/feed/101\"][data-read-done=\"true\"]') && !document.querySelector('a[href=\"/feed/102\"]')",
        20000,
      );
      await settle(page, 600);
      const zeroRoute = await recordStep("zero-route", page);
      assert("F30: direct zero-unread feed route keeps the selected feed", hasFeed(zeroRoute.sidebar, 101) && feedById(zeroRoute.sidebar, 101).active === "true" && feedById(zeroRoute.sidebar, 101).readDone === "true");
      assert("F30: zero-unread route shows numeric 0", feedById(zeroRoute.sidebar, 101).text.endsWith("0") && feedById(zeroRoute.sidebar, 101).hasReadCheck === false, feedById(zeroRoute.sidebar, 101));
      await shot(page, "after-zero-route-protected");

      // F17: leave the unread view and return; the sidebar session must rebuild
      // from real counts (all feeds are zero now, so the unread sidebar is empty).
      const wentRoot = await page.evaluate(
        "(function(){ const links=[...document.querySelectorAll('a[href=\"/\"]')].filter((el)=>{const r=el.getBoundingClientRect(); return r.width>0 && r.height>0;}); if(!links.length) return false; links[0].click(); return true; })()",
      );
      assert("F17: can navigate to the global article view", wentRoot);
      await page.waitFor("location.pathname === '/'", 10000);
      await settle(page);
      await clickFilterTab(page, "All");
      await settle(page, 500);
      const allView = await recordStep("filter-all", page);
      assert("F17/F18: all view ignores unread feed visibility setting", hasFeed(allView.sidebar, 101) && hasFeed(allView.sidebar, 102));
      await clickFilterTab(page, "Unread");
      await page.waitFor(
        "document.querySelectorAll('a[href^=\"/feed/\"]').length === 0",
        10000,
      );
      await settle(page);
      const reentered = await recordStep("filter-unread-reentered", page);
      assert("F17: re-entering unread rebuilds session from real zero counts", reentered.sidebar.feeds.length === 0);
      assert("F17: re-entered session keeps real zero counts", reentered.db.totalUnread === 0, reentered.db);
      assert("F13: cleanup is disabled when the session has no candidates", reentered.sidebar.cleanup && reentered.sidebar.cleanup.disabled === true, reentered.sidebar.cleanup);
      await shot(page, "after-reenter-unread");

      const addedAgain = await (
        await fetch(mock.origin + "/__test/add-entry", { method: "POST" })
      ).json();
      await clickSidebarSync(page);
      await page.waitFor(
        "!!document.querySelector('a[href=\"/feed/101\"]') && !document.querySelector('a[href=\"/feed/102\"]')",
        20000,
      );
      await settle(page, 800);
      const readdedAgain = await recordStep("new-unread-again", page, { addedAgain });
      assert("F11/F16: a cleaned feed with new unread returns again", hasFeed(readdedAgain.sidebar, 101) && (readdedAgain.db.unread["101"] || 0) === 1, readdedAgain.db);
      assert("F11: zero-unread feed 102 stays out of the rebuilt session", !hasFeed(readdedAgain.sidebar, 102));
      await shot(page, "after-new-unread-again");

      await openSettings(page);
      await shot(page, "after-settings-modes");
      await selectSetting(page, "Unread feed visibility", "Show all feeds");
      const allStored = await page.evaluate(
        "JSON.parse(localStorage.getItem('settings') || '{}').unreadFeedVisibility",
      );
      assert("F18/F24: all mode persists through the settings UI", allStored === "all", allStored);
      await closeSettings(page);
      await page.waitFor(
        "!!document.querySelector('a[href=\"/feed/101\"]') && !!document.querySelector('a[href=\"/feed/102\"]')",
        10000,
      );
      await settle(page);
      const allMode = await recordStep("all-mode", page);
      assert("F18/F31: all mode shows zero-unread feed 102 and positive feed 101", hasFeed(allMode.sidebar, 102) && hasFeed(allMode.sidebar, 101));
      assert("F18: all mode does not mark zero-unread feed as read-done", feedById(allMode.sidebar, 102).readDone === null);
      await shot(page, "after-all");

      await openSettings(page);
      await selectSetting(page, "Unread feed visibility", "Hide read feeds immediately");
      const strictStored = await page.evaluate(
        "JSON.parse(localStorage.getItem('settings') || '{}').unreadFeedVisibility",
      );
      assert("F18/F24: strict mode persists through the settings UI", strictStored === "strict", strictStored);
      await closeSettings(page);
      await page.waitFor(
        "!!document.querySelector('a[href=\"/feed/101\"]') && !document.querySelector('a[href=\"/feed/102\"]')",
        10000,
      );
      await settle(page);
      const strict = await recordStep("strict-mode", page);
      assert("F18: strict mode hides zero-unread feed 102 immediately", !hasFeed(strict.sidebar, 102));
      assert("F18: strict mode keeps positive feed 101", hasFeed(strict.sidebar, 101));
      await shot(page, "after-strict");

      await openSettings(page);
      await selectSetting(page, "Unread feed visibility", "Keep read feeds");
      const sessionStored = await page.evaluate(
        "JSON.parse(localStorage.getItem('settings') || '{}').unreadFeedVisibility",
      );
      assert("F18/F24: session mode persists through the settings UI", sessionStored === "session", sessionStored);
      await closeSettings(page);
      await page.waitFor(
        "!!document.querySelector('a[href=\"/feed/101\"]') && !document.querySelector('a[href=\"/feed/102\"]')",
        10000,
      );
      await settle(page);
      const sessionRebuilt = await recordStep("session-rebuilt", page);
      assert("F18: switching back to session clears old members and rebuilds from real counts", hasFeed(sessionRebuilt.sidebar, 101) && !hasFeed(sessionRebuilt.sidebar, 102));
      assert("F13: cleanup has no candidates and is disabled", sessionRebuilt.sidebar.cleanup && sessionRebuilt.sidebar.cleanup.disabled === true, sessionRebuilt.sidebar.cleanup);
      await shot(page, "after-session-rebuilt");

      const failed = results.assertions.filter((item) => !item.ok);
      assert("after: all browser assertions passed", failed.length === 0, failed.map((item) => item.name));
    }
    results.pageErrors = page.consoleErrors.slice();
    results.ok = results.assertions.every((item) => item.ok);
    fs.writeFileSync(
      path.join(OUT, args.phase + "-report.json"),
      JSON.stringify(results, null, 2),
    );
    console.log("[done] " + JSON.stringify({ phase: args.phase, ok: results.ok, assertions: results.assertions.length, failed: results.assertions.filter((item) => !item.ok).length, shots: results.screenshots.length }));
    if (!results.ok) process.exitCode = 1;
  } finally {
    page.close();
    await mock.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
