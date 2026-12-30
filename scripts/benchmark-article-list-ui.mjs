import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { generateDataset } from "./benchmark-article-list/dataset.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const OUT = path.join(ROOT, "docs", "perf", "raw");
const DATASET_SOURCE = path.join(ROOT, "scripts", "benchmark-article-list", "dataset.js");

function parseArgs(argv) {
  const args = { sizes: [1000, 10000, 100000], reps: 30, label: "ui-run", seed: 20260401, functional: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--functional") args.functional = true;
    else if (argv[i] === "--label") args.label = argv[++i];
    else if (argv[i] === "--reps") args.reps = Number(argv[++i]);
    else if (argv[i] === "--seed") args.seed = Number(argv[++i]);
    else if (argv[i] === "--sizes") args.sizes = argv[i + 1].split(",").map(Number).filter(Boolean), i += 1;
  }
  return args;
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };

function startServer() {
  if (!fs.existsSync(path.join(DIST, "index.html"))) throw new Error("dist/ missing; run npm run build first");
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://localhost");
      const pathname = decodeURIComponent(url.pathname);
      if (pathname === "/__dataset.js") {
        res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
        fs.createReadStream(DATASET_SOURCE).pipe(res);
        return;
      }
      if (pathname === "/__blank.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<!doctype html><html><body>blank seed page</body></html>");
        return;
      }
      let filePath = path.join(DIST, pathname === "/" ? "index.html" : pathname);
      if (!filePath.startsWith(DIST)) { res.writeHead(403); res.end(); return; }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        if (!path.extname(pathname)) {
          filePath = path.join(DIST, "index.html");
        } else { res.writeHead(404); res.end("not found"); return; }
      }
      res.writeHead(200, { "content-type": MIME[path.extname(filePath)] || "application/octet-stream", "cache-control": "no-store" });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function findBrowser() {
  const candidates = [process.env.CHROME_PATH, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].filter(Boolean);
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
  throw new Error("No Chrome/Edge found; set CHROME_PATH");
}

function waitForFile(file, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (fs.existsSync(file)) { clearInterval(timer); resolve(fs.readFileSync(file, "utf8")); }
      else if (Date.now() - start > timeoutMs) { clearInterval(timer); reject(new Error("timeout " + file)); }
    }, 100);
  });
}

class Cdp {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.nextId = 1; this.pending = new Map(); this.listeners = new Map(); }
  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (event) => reject(new Error("ws error " + event.message)));
      this.ws.addEventListener("message", (event) => {
        const msg = JSON.parse(event.data);
        if (msg.id) {
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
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
  on(method, handler) { const arr = this.listeners.get(method) || []; arr.push(handler); this.listeners.set(method, arr); }
  close() { this.ws?.close(); }
}

async function openBrowser(browserPath, initialUrl) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nextflux-ui-bench-"));
  const child = spawn(browserPath, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    "--disable-background-networking", "--disable-component-update", "--disable-sync", "--metrics-recording-only",
    "--mute-audio", "--hide-scrollbars", "--enable-precise-memory-info", "--window-size=1440,960",
    "--user-data-dir=" + profileDir, "--remote-debugging-port=0", "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = ""; child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  let devtoolsPort;
  try { devtoolsPort = Number((await waitForFile(path.join(profileDir, "DevToolsActivePort"))).split("\n")[0]); }
  catch (error) { child.kill(); throw new Error(error.message + " :: " + stderr); }
  const target = await (await fetch("http://127.0.0.1:" + devtoolsPort + "/json/new?about:blank", { method: "PUT" })).json();
  const client = new Cdp(target.webSocketDebuggerUrl);
  await client.connect();
  const consoleErrors = [];
  await client.send("Runtime.enable");
  await client.send("Page.enable");
  await client.send("Network.enable");
  await client.send("Network.setBlockedURLs", { urls: ["*/v1/*"] });
  await client.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  client.on("Runtime.exceptionThrown", (params) => consoleErrors.push("exception: " + (params.exceptionDetails?.exception?.description || params.exceptionDetails?.text)));
  client.on("Runtime.consoleAPICalled", (params) => { if (params.type === "error") consoleErrors.push(params.args.map((a) => a.value ?? a.description ?? "").join(" ")); });
  const evaluate = async (expression) => {
    const response = await client.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (response.exceptionDetails) throw new Error("Page exception: " + (response.exceptionDetails.exception?.description || response.exceptionDetails.text));
    return response.result?.value;
  };
  const navigate = async (url) => {
    await client.send("Page.navigate", { url });
    await waitFor("document.readyState === 'complete'", 30000);
  };
  const waitFor = async (expr, timeoutMs) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try { if (await evaluate(expr)) return true; } catch { /* navigation in progress */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Timed out waiting for: " + expr + " :: " + consoleErrors.slice(-5).join(" | "));
  };
  const close = () => { client.close(); child.kill(); try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ } };
  try {
    const version = await client.send("Browser.getVersion");
    await navigate(initialUrl);
    return { evaluate, navigate, waitFor, close, version, consoleErrors, send: (method, params) => client.send(method, params) };
  } catch (error) {
    close();
    throw error;
  }
}

function expectedIdsForScale(size, seed) {
  // Content generation consumes the deterministic RNG, so keep it enabled to
  // reproduce the exact records written by seedInPage.
  const dataset = generateDataset(size, { seed, anomalies: false });
  const visibleFeeds = dataset.feeds.filter((feed) => !feed.hide_globally);
  const feedIdsFor = (scope) => {
    if (scope.startsWith("feed")) return [Number(scope.slice(4))];
    if (scope.startsWith("category")) {
      const categoryId = Number(scope.slice(8));
      return visibleFeeds.filter((feed) => feed.categoryId === categoryId).map((feed) => feed.id);
    }
    return visibleFeeds.map((feed) => feed.id);
  };
  const scopes = ["feed3", "feed8", "category1", "category3", "global"];
  const result = {};
  for (const scope of scopes) {
    const feedIds = new Set(feedIdsFor(scope));
    result[scope] = {};
    for (const filter of ["all", "unread", "starred"]) {
      const rows = dataset.articles.filter((article) => feedIds.has(article.feedId) && article.status !== "removed" && (filter !== "unread" || article.status === "unread") && (filter !== "starred" || article.starred === 1));
      rows.sort((a, b) => (a.published_at === b.published_at ? b.id - a.id : a.published_at < b.published_at ? 1 : -1));
      result[scope][filter] = rows.slice(0, 30).map((article) => article.id);
    }
  }
  return { expected: result, stats: dataset.stats };
}

async function seedInPage(size, seed) {
  const { generateDataset } = await import("/__dataset.js");
  const dataset = generateDataset(size, { seed, anomalies: false });
  const accounts = JSON.parse(localStorage.getItem("accounts:v1"));
  const account = accounts.accounts.find((item) => item.id === accounts.activeAccountId);
  const dbName = account.databaseName;
  const db = await new Promise((resolve, reject) => { const request = indexedDB.open(dbName); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  const write = (storeName, rows) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    const store = tx.objectStore(storeName);
    for (const row of rows) store.put(row);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  const startedAt = performance.now();
  await write("feeds", dataset.feeds);
  await write("categories", dataset.categories);
  const chunkSize = 1000;
  for (let offset = 0; offset < dataset.articles.length; offset += chunkSize) {
    await write("articles", dataset.articles.slice(offset, offset + chunkSize));
  }
  db.close();
  return { dbName, seedMs: Math.round(performance.now() - startedAt), stats: dataset.stats };
}

async function uiRunInPage(config) {
  const expected = config.expected;
  const reps = config.reps;
  const longTasks = [];
  const observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) longTasks.push({ startTime: Math.round(entry.startTime), duration: Math.round(entry.duration * 100) / 100 }); });
  try { observer.observe({ entryTypes: ["longtask"] }); } catch { /* unsupported */ }
  const firstId = (scope, filter) => {
    const ids = expected[scope]?.[filter];
    if (!ids || !ids.length) throw new Error("no expected ids for " + scope + "/" + filter);
    return ids[0];
  };
  const linkAction = (href, scope, filter) => ({ type: "link", href, expectedId: firstId(scope, filter), label: href + " [" + filter + "]" });
  const tabAction = (tab, scope, filter) => ({ type: "tab", tab, expectedId: firstId(scope, filter), label: "tab:" + tab + " [" + filter + "]" });
  const clickAction = (action) => {
    if (action.type === "link") {
      const element = document.querySelector('.article-list-panel') && document.querySelector(`a[href="${action.href}"]`);
      if (!element) throw new Error("link not found: " + action.href);
      element.click();
      return;
    }
    const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
    const wanted = action.tab.toLowerCase();
    const tab = tabs.find((item) => (item.getAttribute("data-value") || "").toLowerCase() === wanted || (item.textContent || "").trim().toLowerCase() === wanted);
    if (!tab) throw new Error("tab not found: " + action.tab + " available=" + tabs.map((item) => JSON.stringify({ value: item.getAttribute("data-value"), text: (item.textContent || "").trim() })).join(","));
    tab.click();
  };
  const waitForFirst = (expectedId, timeoutMs = 15000) => {
    const started = performance.now();
    return new Promise((resolve) => {
      let settled = false;
      let observerNode = null;
      let interval = null;
      let timeout = null;
      const finish = (value) => { if (settled) return; settled = true; observerNode?.disconnect(); if (interval) clearInterval(interval); if (timeout) clearTimeout(timeout); resolve(value); };
      const matches = () => {
        const container = document.querySelector(".article-list-content");
        if (!container) return false;
        if (container.querySelector(".animate-spin")) return false;
        const cards = container.querySelectorAll("[data-article-id]");
        return cards.length > 0 && Number(cards[0].dataset.articleId) === Number(expectedId);
      };
      const onMatch = () => {
        const domAt = performance.now();
        observerNode?.disconnect(); if (interval) clearInterval(interval);
        requestAnimationFrame(() => requestAnimationFrame(() => finish({ timeout: false, domMs: domAt - started, totalMs: performance.now() - started })));
      };
      const check = () => { if (!settled && matches()) onMatch(); };
      observerNode = new MutationObserver(check);
      observerNode.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-article-id", "class"] });
      interval = setInterval(check, 25);
      timeout = setTimeout(() => finish({ timeout: true, totalMs: performance.now() - started }), timeoutMs);
      check();
    });
  };
  const perform = async (action) => {
    const currentFirst = document.querySelector(".article-list-content [data-article-id]")?.dataset.articleId;
    if (currentFirst !== undefined && Number(currentFirst) === Number(action.expectedId)) {
      throw new Error("action would not change the first article: " + action.label + " first=" + currentFirst);
    }
    const started = performance.now();
    clickAction(action);
    const wait = await waitForFirst(action.expectedId);
    return {
      label: action.label,
      ms: Math.round(wait.totalMs * 100) / 100,
      commitMs: wait.domMs !== undefined ? Math.round(wait.domMs * 100) / 100 : null,
      paintMs: wait.domMs !== undefined ? Math.round((wait.totalMs - wait.domMs) * 100) / 100 : null,
      timeout: Boolean(wait.timeout),
      wallMs: Math.round((performance.now() - started) * 100) / 100,
    };
  };
  const scenario = async (coldAction, hotActions, warmup = 2) => {
    const cold = await perform(coldAction);
    for (let i = 0; i < warmup; i += 1) await perform(hotActions[i % hotActions.length]);
    const samples = [];
    for (let i = 0; i < reps; i += 1) samples.push(await perform(hotActions[i % hotActions.length]));
    return { cold, warmup, samples };
  };
  // Driver already verified the initial route is global/all with the expected first article.
  const results = {};
  // 1) feed switch in all view
  results.ui_feed_all_desc = await scenario(linkAction("/feed/8", "feed8", "all"), [linkAction("/feed/3", "feed3", "all"), linkAction("/feed/8", "feed8", "all")]);
  // 2) filter unread (setup), then feed switch in unread view
  await perform(tabAction("unread", "feed8", "unread"));
  results.ui_feed_unread_desc = await scenario(linkAction("/feed/3", "feed3", "unread"), [linkAction("/feed/8", "feed8", "unread"), linkAction("/feed/3", "feed3", "unread")]);
  // 3) category switch (small vs many feeds) in unread view
  results.ui_category_unread_desc = await scenario(linkAction("/category/1", "category1", "unread"), [linkAction("/category/3", "category3", "unread"), linkAction("/category/1", "category1", "unread")]);
  // 4) global vs feed switch in unread view (start from category 3 so the cold
  //    transition has a distinct first article from global).
  await perform(linkAction("/category/3", "category3", "unread"));
  results.ui_global_unread_desc = await scenario(linkAction("/", "global", "unread"), [linkAction("/feed/8", "feed8", "unread"), linkAction("/", "global", "unread")]);
  // 5) filter switch unread <-> starred within feed 3
  await perform(linkAction("/feed/3", "feed3", "unread"));
  results.ui_filter_switch_feed3 = await scenario(tabAction("starred", "feed3", "starred"), [tabAction("unread", "feed3", "unread"), tabAction("starred", "feed3", "starred")]);
  observer.disconnect();
  return {
    results,
    longTasks: { count: longTasks.length, maxDuration: longTasks.length ? Math.max(...longTasks.map((task) => task.duration)) : 0, samples: longTasks.slice(0, 300) },
    memory: performance.memory ? { usedJSHeapSize: performance.memory.usedJSHeapSize, totalJSHeapSize: performance.memory.totalJSHeapSize, jsHeapSizeLimit: performance.memory.jsHeapSizeLimit } : null,
    finalUrl: location.pathname,
  };
}

async function functionalChecksInPage(config) {
  const expected = config.expected;
  const failures = [];
  const checks = [];
  const assert = (condition, message) => { checks.push({ ok: Boolean(condition), message }); if (!condition) failures.push(message); };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitFor = async (predicate, timeoutMs = 8000) => { const start = performance.now(); while (performance.now() - start < timeoutMs) { try { if (predicate()) return true; } catch { /* retry */ } await sleep(25); } return false; };
  const firstCardId = () => Number(document.querySelector('.article-list-content [data-article-id]')?.dataset.articleId ?? NaN);
  const cardIds = () => Array.from(document.querySelectorAll('.article-list-content [data-article-id]')).map((el) => Number(el.dataset.articleId));
  const clickTab = (name) => { const tabs = Array.from(document.querySelectorAll('[role="tab"]')); const tab = tabs.find((item) => (item.textContent || '').trim().toLowerCase() === name); if (!tab) throw new Error('tab not found ' + name); tab.click(); };
  const clickLink = (href) => { const el = document.querySelector(`a[href="${href}"]`); if (!el) throw new Error('link not found ' + href); el.click(); };
  const clickRefresh = () => { const button = document.querySelector('button[aria-label="Refresh list"]'); if (!button) throw new Error('refresh button not found'); button.click(); };
  const accounts = JSON.parse(localStorage.getItem('accounts:v1'));
  const account = accounts.accounts.find((item) => item.id === accounts.activeAccountId);
  const dbName = account.databaseName;
  const idbWrite = (fn) => new Promise((resolve, reject) => { const request = indexedDB.open(dbName); request.onsuccess = () => { const db = request.result; const tx = db.transaction('articles', 'readwrite'); fn(tx.objectStore('articles')); tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => { db.close(); reject(tx.error); }; tx.onabort = () => { db.close(); reject(tx.error); }; }; request.onerror = () => reject(request.error); });
  const unreadIds = expected.feed3.unread;
  clickTab('unread');
  await waitFor(() => firstCardId() === unreadIds[0]);
  assert(firstCardId() === unreadIds[0], 'feed3 unread first card before reading: ' + firstCardId());
  // Click the first unread article: it should be marked read but stay at the same position.
  const readId = firstCardId();
  document.querySelector(`.article-list-content [data-article-id="${readId}"]`).click();
  const markedRead = await waitFor(() => { const title = document.querySelector(`.article-list-content [data-article-id="${readId}"] .card-title`); return Boolean(title && title.className.includes('text-muted-foreground')); });
  assert(markedRead, 'clicked article shows read style while staying in session');
  assert(firstCardId() === readId, 'clicked article keeps its first position');
  const bodyShown = await waitFor(() => { const el = document.querySelector('.article-view-content'); return Boolean(el && (el.innerText || '').trim().length > 0); });
  assert(bodyShown, 'offline article body renders from local cache');
  clickLink('/feed/3');
  await waitFor(() => location.pathname === '/feed/3');
  await sleep(200);
  assert(firstCardId() === readId, 'returning to list keeps read article in place');
  // Explicit refresh rebuilds from real state and drops the already-read entry.
  clickRefresh();
  await waitFor(() => firstCardId() === unreadIds[1]);
  assert(firstCardId() === unreadIds[1], 'explicit refresh drops the already-read entry, first=' + firstCardId() + ' expected=' + unreadIds[1]);
  assert(!cardIds().includes(readId), 'read entry removed after explicit refresh');
  // Simulate a background-sync insert by writing to IndexedDB, then refresh.
  const newId = 900000001;
  await idbWrite((store) => store.put({ id: newId, feedId: 3, title: '新增文章 ' + newId, author: '', url: 'https://example.test/new/' + newId, content: '<p>新文章正文</p>', status: 'unread', starred: 0, published_at: '2027-01-01T00:00:00.000Z', created_at: '2027-01-01T00:00:00.000Z', reading_time: 1, enclosures: [] }));
  clickRefresh();
  await waitFor(() => firstCardId() === newId);
  assert(firstCardId() === newId, 'refresh shows the newly inserted article at the head');
  // Delete the new record and refresh: the session prunes it and shows the next real entry.
  await idbWrite((store) => store.delete(newId));
  clickRefresh();
  await waitFor(() => firstCardId() === unreadIds[1]);
  assert(firstCardId() === unreadIds[1], 'deleted record is pruned and next entry appears: ' + firstCardId() + ' expected ' + unreadIds[1]);
  assert(!cardIds().includes(newId), 'deleted record removed from DOM');
  assert(new Set(cardIds()).size === cardIds().length, 'no duplicate ids in the session');
  clickTab('starred');
  await waitFor(() => firstCardId() === expected.feed3.starred[0]);
  assert(firstCardId() === expected.feed3.starred[0], 'starred filter after mutations');
  return { checksRun: checks.length, checks, failures };
}
function summarize(samples, key) {
  const values = samples.map((sample) => sample[key]).filter((value) => typeof value === "number").sort((a, b) => a - b);
  if (!values.length) return { n: 0, p50: null, p95: null, mean: null, min: null, max: null };
  const q = (p) => { const pos = (values.length - 1) * p; const base = Math.floor(pos); const rest = pos - base; const next = values[Math.min(base + 1, values.length - 1)]; return Math.round((values[base] + (next - values[base]) * rest) * 100) / 100; };
  const sum = values.reduce((total, value) => total + value, 0);
  return { n: values.length, p50: q(0.5), p95: q(0.95), mean: Math.round((sum / values.length) * 100) / 100, min: values[0], max: values[values.length - 1] };
}
function summarizeScenario(scenario) {
  return {
    cold: scenario.cold,
    n: scenario.samples.length,
    timeouts: scenario.samples.filter((sample) => sample.timeout).length,
    total: summarize(scenario.samples, "ms"),
    commit: summarize(scenario.samples, "commitMs"),
    paint: summarize(scenario.samples, "paintMs"),
    samples: scenario.samples,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const browserPath = findBrowser();
  const { server, port } = await startServer();
  const base = "http://127.0.0.1:" + port;
  fs.mkdirSync(OUT, { recursive: true });
  const aggregate = { environment: { timestamp: new Date().toISOString(), node: process.version, platform: process.platform + " " + os.release(), cpu: os.cpus()[0]?.model, cpuCount: os.cpus().length, totalMemoryBytes: os.totalmem(), browser: null, browserVersion: null }, runs: [] };
  try {
    for (const size of args.sizes) {
      console.error("[ui] open browser size=" + size);
      const page = await openBrowser(browserPath, base + "/");
      console.error("[ui] browser ready");
      try {
        const serverUrl = "http://127.0.0.1:9";
        const accountId = JSON.stringify([serverUrl, "1"]);
        const databaseName = "minifluxReader:" + encodeURIComponent(accountId);
        const account = { id: accountId, serverUrl, username: "bench", password: "", userId: "1", token: "bench-token", authType: "token", hasCredentials: true, databaseName };
        await page.evaluate("localStorage.clear(); localStorage.setItem('accounts:v1', " + JSON.stringify(JSON.stringify({ accounts: [account], activeAccountId: accountId })) + "); localStorage.setItem('i18nextLng', 'en-US'); localStorage.setItem('settings', JSON.stringify({ defaultExpandCategory: true, showUnreadByDefault: false })); true");
        console.error("[ui] localStorage set");
        await page.navigate(base + "/");
        console.error("[ui] navigated app");
        await page.waitFor("indexedDB.databases().then((dbs) => dbs.some((db) => db.name && db.name.startsWith('minifluxReader:')) && !!document.querySelector('.article-list-panel'))", 30000);
        console.error("[ui] app shell ready");
        await new Promise((resolve) => setTimeout(resolve, 500));
        // Seed without any running app live queries.
        await page.navigate(base + "/__blank.html");
        console.error("[ui] blank page ready, seeding");
        const seeded = await page.evaluate("(" + seedInPage.toString() + ")(" + size + ", " + JSON.stringify(args.seed) + ")");
        console.error("[ui] seeded, ms=" + seeded.seedMs);
        await page.navigate(base + "/");
        console.error("[ui] navigated seeded app");
        const scale = expectedIdsForScale(size, args.seed);
        console.error("[ui] expected ids computed");
        const globalFirst = scale.expected.global.all[0];
        await page.waitFor("!!document.querySelector('a[href=\"/feed/3\"]') && !document.querySelector('.article-list-content .animate-spin') && document.querySelector('.article-list-content [data-article-id]')?.dataset.articleId === '" + globalFirst + "'", 60000);
        console.error("[ui] app ready, running scenarios");
        const result = await page.evaluate("(" + uiRunInPage.toString() + ")(" + JSON.stringify({ expected: scale.expected, reps: args.reps }) + ")");
        let functional = null;
        if (args.functional && size === args.sizes[0]) {
          // Preload the lazily imported article body chunk while the static
          // assets are still reachable (the real PWA precaches it via the
          // service worker; this harness blocks only /v1 API calls).
          await page.evaluate("(async () => { const card = document.querySelector('.article-list-content [data-article-id]'); if (card) { card.click(); await new Promise((resolve) => setTimeout(resolve, 1200)); const link = document.querySelector('a[href=\"/feed/3\"]'); if (link) link.click(); await new Promise((resolve) => setTimeout(resolve, 500)); } return true; })()");
          await page.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
          await new Promise((resolve) => setTimeout(resolve, 200));
          functional = await page.evaluate("(" + functionalChecksInPage.toString() + ")(" + JSON.stringify({ expected: scale.expected, reps: args.reps }) + ")");
          console.log("functional checks=" + functional.checksRun + " failures=" + functional.failures.length);
          for (const check of functional.checks) console.log("  " + (check.ok ? "PASS" : "FAIL") + " " + check.message);
        }
        const scenarios = {};
        for (const [name, scenarioResult] of Object.entries(result.results)) scenarios[name] = summarizeScenario(scenarioResult);
        const report = {
          size,
          seed: args.seed,
          reps: args.reps,
          dataset: { stats: seeded.stats, seedMs: seeded.seedMs },
          environment: { ...aggregate.environment, browser: page.version.product, browserVersion: page.version.revision || null, userAgent: page.version.userAgent }, 
          scenarios,
          functional,
          longTasks: result.longTasks,
          memory: result.memory,
          pageErrors: page.consoleErrors.slice(0, 20),
        };
        aggregate.runs.push(report);
        const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
        const rawPath = path.join(OUT, args.label + "-" + size + "-" + timestamp + ".json");
        fs.writeFileSync(rawPath, JSON.stringify(report, null, 2));
        console.log("\n# UI size=" + size + " seedMs=" + seeded.seedMs + " db=" + seeded.dbName);
        console.log("scenario | cold ms | p50 | p95 | commit p50/p95 | paint p50/p95 | n | timeouts");
        for (const [name, summary] of Object.entries(scenarios)) {
          console.log(name + " | " + summary.cold.ms + " | " + summary.total.p50 + " | " + summary.total.p95 + " | " + summary.commit.p50 + "/" + summary.commit.p95 + " | " + summary.paint.p50 + "/" + summary.paint.p95 + " | " + summary.n + " | " + summary.timeouts);
        }
        console.log("longTasks=" + JSON.stringify({ count: result.longTasks.count, maxDuration: result.longTasks.maxDuration }));
        console.log("raw=" + rawPath);
      } catch (error) {
        console.error("[ui] size failed: " + error.message);
        const relevant = page.consoleErrors.filter((line) => !line.includes("getIcon") && !line.includes("sync.run")).slice(-12);
        for (const line of relevant) console.error("[ui] pageError " + line.slice(0, 600));
        throw error;
      } finally { page.close(); }
    }
    const aggPath = path.join(OUT, args.label + "-aggregate-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json");
    fs.writeFileSync(aggPath, JSON.stringify(aggregate, null, 2));
    console.log("aggregate=" + aggPath);
  } finally { server.close(); }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });