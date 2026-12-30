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
const MOCK_PORT = 18094;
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

function startStaticServer(mockOrigin) {
  if (!fs.existsSync(path.join(DIST, "index.html"))) throw new Error("dist/ missing");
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

async function openBrowser(browserPath) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nextflux-feed-perf-"));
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
      "--window-size=1440,900",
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
    await fetch("http://127.0.0.1:" + devtoolsPort + "/json/new?about:blank", { method: "PUT" })
  ).json();
  const client = new Cdp(target.webSocketDebuggerUrl);
  await client.connect();
  const consoleErrors = [];
  await client.send("Runtime.enable");
  await client.send("Page.enable");
  await client.send("Network.enable");
  await client.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  client.on("Runtime.exceptionThrown", (params) => {
    consoleErrors.push(
      "exception: " +
        (params.exceptionDetails?.exception?.description || params.exceptionDetails?.text),
    );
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
  const waitFor = async (expression, timeoutMs = 30000) => {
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
        consoleErrors.slice(-3).join(" | "),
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
  return {
    evaluate,
    waitFor,
    navigate,
    close,
    consoleErrors,
    version: await client.send("Browser.getVersion"),
  };
}

async function seedDatabase(feedCount, categoryCount) {
  const accounts = JSON.parse(localStorage.getItem("accounts:v1"));
  const account = accounts.accounts.find((item) => item.id === accounts.activeAccountId);
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(account.databaseName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const categories = Array.from({ length: categoryCount }, (_, index) => ({
    id: index + 1,
    title: "Category " + String(index + 1).padStart(2, "0"),
    hide_globally: false,
  }));
  const now = Date.now();
  const feeds = Array.from({ length: feedCount }, (_, index) => {
    const id = index + 1;
    return {
      id,
      title: "Perf Feed " + String(id).padStart(4, "0"),
      url: "https://example.test/feed/" + id + ".xml",
      site_url: "https://example.test/",
      crawler: false,
      hide_globally: false,
      categoryId: ((id - 1) % categoryCount) + 1,
      parsing_error_count: 0,
      scraper_rules: "",
      keeplist_rules: "",
      blocklist_rules: "",
      rewrite_rules: "",
    };
  });
  const articles = feeds.map((feed, index) => ({
    id: index + 1,
    feedId: feed.id,
    title: "Perf Article " + (index + 1),
    author: "perf",
    url: "https://example.test/article/" + (index + 1),
    content: "<p>Performance test article " + (index + 1) + "</p>",
    status: "unread",
    starred: 0,
    published_at: new Date(now - index * 60_000).toISOString(),
    created_at: new Date(now - index * 60_000).toISOString(),
    reading_time: 1,
    enclosures: [],
  }));
  await new Promise((resolve, reject) => {
    const tx = db.transaction(["categories", "feeds", "articles"], "readwrite");
    categories.forEach((row) => tx.objectStore("categories").put(row));
    feeds.forEach((row) => tx.objectStore("feeds").put(row));
    articles.forEach((row) => tx.objectStore("articles").put(row));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  db.close();
  return { feedCount, categoryCount };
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
  return {
    total: articles.length,
    unread: articles.filter((article) => article.status === "unread").length,
  };
}

async function runSize(browserPath, base, feedCount, categoryCount) {
  const page = await openBrowser(browserPath);
  const result = {
    feedCount,
    categoryCount,
    browser: null,
    initialRenderMs: null,
    batchUpdateMs: null,
    sidebarMutations: null,
    markerPreserved: null,
    rowsAfter: null,
    uniqueIds: null,
    categoriesAfter: null,
    cleanup: null,
    db: null,
    pageErrors: [],
    ok: false,
  };
  try {
    result.browser = {
      product: page.version.product,
      revision: page.version.revision,
      userAgent: page.version.userAgent,
    };
    const serverUrl = base + "/miniflux";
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
      syncInterval: "0",
      readSessionCleanup: "onRefresh",
      unreadFeedVisibility: "session",
    };
    await page.navigate(base + "/__blank.html");
    await page.evaluate(
      "(function(){ localStorage.clear(); localStorage.setItem('accounts:v1', " +
        JSON.stringify(JSON.stringify({ accounts: [account], activeAccountId: accountId })) +
        "); localStorage.setItem('i18nextLng', 'en-US'); localStorage.setItem('settings', " +
        JSON.stringify(JSON.stringify(settings)) +
        "); localStorage.setItem(" +
        JSON.stringify(databaseName + ":lastSyncTime") +
        ", new Date().toISOString()); localStorage.setItem(" +
        JSON.stringify(databaseName + ":syncHistoryComplete:v1") +
        ", 'true'); return true; })()",
    );
    await page.navigate(base + "/");
    await page.waitFor("!!document.querySelector('.article-list-panel')", 30000);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await page.navigate(base + "/__blank.html");
    await page.evaluate(
      "(" + seedDatabase.toString() + ")(" + feedCount + ", " + categoryCount + ")",
    );
    const initialStart = Date.now();
    await page.navigate(base + "/");
    await page.waitFor(
      "document.querySelectorAll('a[href^=\"/feed/\"]').length === " + feedCount,
      120000,
    );
    await page.waitFor("document.querySelectorAll('[data-article-id]').length > 0", 60000);
    await new Promise((resolve) => setTimeout(resolve, 500));
    result.initialRenderMs = Date.now() - initialStart;

    // Test-only offline mode isolates the local batch update from network time.
    await page.evaluate(
      "(function(){ Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }); const rows=[...document.querySelectorAll('a[href^=\"/feed/\"]')]; rows.forEach((row)=>{ row.__nfMarker = row.getAttribute('href'); }); window.__nfMutations = 0; const viewport=document.querySelector('.sidebar [data-slot=\"scroll-area-viewport\"]') || document.body; window.__nfObserver = new MutationObserver((records)=>{ window.__nfMutations += records.length; }); window.__nfObserver.observe(viewport, { subtree: true, childList: true, attributes: true, characterData: true }); return rows.length; })()",
    );
    const opened = await page.evaluate(
      "(function(){ const header=document.querySelector('.article-list-header'); if(!header) return false; const btn=[...header.querySelectorAll('button')].find((b)=>b.querySelector('svg.lucide-circle-check')); if(!btn || btn.disabled) return false; btn.click(); return true; })()",
    );
    if (!opened) throw new Error("mark-all-read header button not found");
    await page.waitFor(
      "[...document.querySelectorAll('[role=\"menuitem\"]')].some((el)=>el.textContent.trim().toLowerCase().includes('mark all as read'))",
      10000,
    );
    const batchStart = Date.now();
    const clicked = await page.evaluate(
      "(function(){ const item=[...document.querySelectorAll('[role=\"menuitem\"]')].find((el)=>el.textContent.trim().toLowerCase().includes('mark all as read')); if(!item) return false; item.click(); return true; })()",
    );
    if (!clicked) throw new Error("mark-all-read menu item not found");
    await page.waitFor(
      "document.querySelectorAll('a[href^=\"/feed/\"][data-read-done=\"true\"]').length === " +
        feedCount,
      120000,
    );
    result.batchUpdateMs = Date.now() - batchStart;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const observed = await page.evaluate(
      "(function(){ window.__nfObserver?.disconnect(); const rows=[...document.querySelectorAll('a[href^=\"/feed/\"]')]; const ids=rows.map((row)=>row.getAttribute('href')); return { sidebarMutations: window.__nfMutations, markerPreserved: rows.filter((row)=>row.__nfMarker).length, rowsAfter: rows.length, uniqueIds: new Set(ids).size, categoriesAfter: document.querySelectorAll('a[href^=\"/category/\"]').length, cleanup: (function(){ const btn=document.querySelector('[data-clean-read-feeds]'); return btn ? { disabled: btn.disabled, label: btn.getAttribute('aria-label') } : null; })(), db: null }; })()",
    );
    Object.assign(result, observed);
    result.db = await page.evaluate("(" + readDbSummary.toString() + ")()");
    result.pageErrors = page.consoleErrors.slice();
    result.ok =
      result.rowsAfter === feedCount &&
      result.uniqueIds === feedCount &&
      result.markerPreserved === feedCount &&
      result.categoriesAfter === categoryCount &&
      result.db.unread === 0 &&
      result.cleanup?.disabled === false;
  } catch (error) {
    result.error = String(error?.stack || error);
  } finally {
    page.close();
  }
  return result;
}

async function main() {
  const browserPath = findBrowser();
  const mock = await startMockMiniflux({ port: MOCK_PORT });
  const { server, port } = await startStaticServer(mock.origin);
  const base = "http://127.0.0.1:" + port;
  fs.mkdirSync(OUT, { recursive: true });
  const results = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: process.platform,
      mock: mock.origin,
      viewport: "1440x900",
    },
    runs: [],
  };
  try {
    for (const feedCount of [100, 1000]) {
      const run = await runSize(browserPath, base, feedCount, 20);
      results.runs.push(run);
      console.log(
        "[perf] " +
          JSON.stringify({
            feedCount,
            ok: run.ok,
            initialRenderMs: run.initialRenderMs,
            batchUpdateMs: run.batchUpdateMs,
            sidebarMutations: run.sidebarMutations,
            markerPreserved: run.markerPreserved,
            rowsAfter: run.rowsAfter,
            uniqueIds: run.uniqueIds,
            db: run.db,
            cleanup: run.cleanup,
            error: run.error,
          }),
      );
    }
  } finally {
    await mock.close();
    await new Promise((resolve) => server.close(resolve));
  }
  results.ok = results.runs.every((run) => run.ok);
  fs.writeFileSync(path.join(OUT, "perf-report.json"), JSON.stringify(results, null, 2));
  console.log("[done] " + JSON.stringify({ ok: results.ok, runs: results.runs.map((run) => ({ feedCount: run.feedCount, ok: run.ok })) }));
  if (!results.ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
