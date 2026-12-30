import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const OUT = path.join(ROOT, "docs", "test-evidence", "reading-width");
const ARTICLE_ID = 1;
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
  const args = { phase: "after", label: null, shots: true };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--phase") args.phase = argv[++i];
    else if (argv[i] === "--label") args.label = argv[++i];
    else if (argv[i] === "--no-shots") args.shots = false;
  }
  if (!["before", "after"].includes(args.phase)) throw new Error("--phase must be before or after");
  if (!args.label) args.label = args.phase;
  return args;
}

const TEST_SVGS = {
  "/__test/wide.svg":
    '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="#3b82f6"/><text x="80" y="470" font-size="72" fill="#ffffff">Wide test image 1600x900</text></svg>',
  "/__test/small.svg":
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60"><rect width="120" height="60" fill="#f59e0b"/><text x="8" y="36" font-size="14" fill="#111111">small 120x60</text></svg>',
};
const TEST_EMBED =
  '<!doctype html><html><body style="margin:0;background:#111;color:#fff;font-family:sans-serif"><div style="aspect-ratio:16/9;display:flex;align-items:center;justify-content:center;font-size:24px">Embedded iframe 16:9</div></body></html>';

function startServer() {
  if (!fs.existsSync(path.join(DIST, "index.html"))) {
    throw new Error("dist/ missing; run the Vite build first");
  }
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://localhost");
      const pathname = decodeURIComponent(url.pathname);
      if (pathname === "/__blank.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<!doctype html><html><body>blank seed page</body></html>");
        return;
      }
      if (pathname === "/__test/embed.html") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        res.end(TEST_EMBED);
        return;
      }
      if (TEST_SVGS[pathname]) {
        res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "no-store" });
        res.end(TEST_SVGS[pathname]);
        return;
      }
      if (pathname === "/feed.xml") {
        res.writeHead(200, { "content-type": "application/xml" });
        res.end("<rss version=\"2.0\"><channel><title>test</title></channel></rss>");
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
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nextflux-reading-width-"));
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
    devtoolsPort = Number((await waitForFile(path.join(profileDir, "DevToolsActivePort"))).split("\n")[0]);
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
  await client.send("Log.enable");
  await client.send("Network.setBlockedURLs", { urls: ["*/v1/*"] });
  await client.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  client.on("Runtime.exceptionThrown", (params) => {
    consoleErrors.push(
      "exception: " + (params.exceptionDetails?.exception?.description || params.exceptionDetails?.text),
    );
  });
  client.on("Runtime.consoleAPICalled", (params) => {
    if (params.type === "error") {
      consoleErrors.push(params.args.map((arg) => arg.value ?? arg.description ?? "").join(" "));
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
          (response.exceptionDetails.exception?.description || response.exceptionDetails.text),
      );
    }
    return response.result?.value;
  };
  const waitFor = async (expression, timeoutMs = 15000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        if (await evaluate(expression)) return true;
      } catch {
        /* navigation in progress */
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Timed out waiting for: " + expression + " :: " + consoleErrors.slice(-5).join(" | "));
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

async function seedPage(articleId) {
  const accounts = JSON.parse(localStorage.getItem("accounts:v1"));
  const account = accounts.accounts.find((item) => item.id === accounts.activeAccountId);
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(account.databaseName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const write = (storeName, rows) =>
    new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      rows.forEach((row) => store.put(row));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  const base = location.origin;
  const paragraphs = [];
  for (let i = 1; i <= 28; i += 1) {
    paragraphs.push(
      "<p>第 " +
        i +
        " 段：自适应阅读宽度让中文与 English mixed content 都能充分利用阅读面板的实际可用宽度，而不依赖固定字符数限制。The quick brown fox jumps over the lazy dog while the reader reflows naturally.</p>",
    );
  }
  const content = [
    "<h2>自适应阅读宽度测试</h2>",
    paragraphs[0],
    paragraphs[1],
    "<h3>标题与排版</h3>",
    paragraphs[2],
    paragraphs[3],
    "<blockquote><p>引用段落：宽度应由阅读区域决定，字号应由独立的基准字号设置决定。</p></blockquote>",
    "<ul><li>列表项一：宽度模式</li><li>列表项二：字号解耦</li></ul>",
    "<h3>长链接、代码与表格</h3>",
    '<p>长链接：<a href="https://example.test/very/long/path/segment">https://example.test/very/long/path/segment/with/a/lot/of/characters/that/should/wrap/inside/the/reading/column?query=adaptive-reading-width</a></p>',
    '<pre><code>function example(readingAreaWidth, fontSize) { return { width: readingAreaWidth, fontSize: fontSize, note: "this is a deliberately long code line that should scroll inside its own block instead of widening the whole reader panel" }; }</code></pre>',
    "<table><thead><tr><th>模式</th><th>设置值</th><th>预期宽度</th><th>列四</th><th>列五</th><th>列六</th><th>列七</th></tr></thead><tbody><tr><td>fluid</td><td>自适应</td><td>W</td><td>很长的表格单元格内容用来验证宽表格在自身容器内滚动</td><td>数据五</td><td>数据六</td><td>数据七</td></tr></tbody></table>",
    '<p><img src="' + base + '/__test/small.svg" alt="small test image" width="120" height="60"></p>',
    '<p><img src="' + base + '/__test/wide.svg" alt="wide test image"></p>',
    '<iframe src="' + base + '/__test/embed.html" title="embedded test"></iframe>',
    "<h3>更多段落</h3>",
    ...paragraphs.slice(4),
  ].join("");
  const feed = {
    id: 1,
    title: "本地测试订阅源",
    url: base + "/feed.xml",
    site_url: base,
    crawler: false,
    hide_globally: false,
    categoryId: 1,
    parsing_error_count: 0,
    scraper_rules: "",
    keeplist_rules: "",
    blocklist_rules: "",
    rewrite_rules: "",
  };
  const now = new Date("2026-12-01T08:00:00.000Z").toISOString();
  const articles = [
    {
      id: articleId,
      feedId: 1,
      title: "NF-UI-001 自适应阅读宽度测试文章",
      author: "测试作者",
      url: "https://example.test/articles/" + articleId,
      content,
      status: "unread",
      starred: 0,
      published_at: now,
      created_at: now,
      reading_time: 5,
      enclosures: [],
    },
    {
      id: articleId + 1,
      feedId: 1,
      title: "第二篇文章：阅读状态保持",
      author: "测试作者",
      url: "https://example.test/articles/" + (articleId + 1),
      content: "<p>第二篇文章正文，用于验证宽度调整不会切换文章。</p>",
      status: "unread",
      starred: 0,
      published_at: now,
      created_at: now,
      reading_time: 1,
      enclosures: [],
    },
  ];
  await write("categories", [{ id: 1, title: "测试分类", hide_globally: false }]);
  await write("feeds", [feed]);
  await write("articles", articles);
  db.close();
  return { dbName: account.databaseName, contentLength: content.length };
}

function measurePage() {
  const q = (selector) => document.querySelector(selector);
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
      left: r.left,
      right: r.right,
      top: r.top,
      bottom: r.bottom,
    };
  };
  const css = (el) => (el ? getComputedStyle(el) : null);
  const panel = q(".article-reader-panel");
  const scrollArea = q(".article-scroll-area");
  const viewport = q('.article-scroll-area [data-slot="scroll-area-viewport"]');
  const scrollContent = q('.article-scroll-area [data-slot="scroll-area-content"]');
  const wrapper = q(".article-view-content");
  const transition = wrapper ? wrapper.parentElement : null;
  const article = q(".article-content");
  const paragraph = q(".article-content p");
  const title = q(".article-title");
  const h2 = q(".article-content h2");
  const rail = q(".article-reading-rail");
  const transitionCss = transition ? getComputedStyle(transition) : null;
  const transitionContentWidth = transition
    ? transition.clientWidth -
      parseFloat(transitionCss.paddingLeft) -
      parseFloat(transitionCss.paddingRight)
    : null;
  const rootCss = getComputedStyle(document.documentElement);
  const bodyCss = getComputedStyle(document.body);
  const outer = wrapper ? wrapper.closest(".motion-sensitive") : null;
  const images = Array.from(document.querySelectorAll(".article-content img")).map((img) => ({
    src: img.getAttribute("src"),
    width: img.getBoundingClientRect().width,
    height: img.getBoundingClientRect().height,
    naturalWidth: img.naturalWidth,
    naturalHeight: img.naturalHeight,
    complete: img.complete,
  }));
  const table = q(".article-content table");
  const pre = q(".article-content pre");
  const iframe = q(".article-content iframe");
  return {
    viewport: {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      rootFontSize: rootCss.fontSize,
      bodyFontSize: bodyCss.fontSize,
      interfaceFontSize: rootCss.getPropertyValue("--interface-font-size"),
    },
    settings: JSON.parse(localStorage.getItem("settings") || "{}"),
    panel: { width: panel?.getBoundingClientRect().width ?? null, className: panel?.className ?? null },
    scrollArea: { width: scrollArea?.getBoundingClientRect().width ?? null },
    scrollViewport: {
      clientWidth: viewport?.clientWidth ?? null,
      offsetWidth: viewport?.offsetWidth ?? null,
      scrollWidth: viewport?.scrollWidth ?? null,
      clientHeight: viewport?.clientHeight ?? null,
      scrollHeight: viewport?.scrollHeight ?? null,
      scrollTop: viewport?.scrollTop ?? null,
      scrollLeft: viewport?.scrollLeft ?? null,
    },
    scrollContent: {
      width: scrollContent?.getBoundingClientRect().width ?? null,
      clientWidth: scrollContent?.clientWidth ?? null,
      paddingLeft: scrollContent ? css(scrollContent).paddingLeft : null,
      paddingRight: scrollContent ? css(scrollContent).paddingRight : null,
    },
    transition: {
      width: transition?.getBoundingClientRect().width ?? null,
      clientWidth: transition?.clientWidth ?? null,
      paddingLeft: transitionCss?.paddingLeft ?? null,
      paddingRight: transitionCss?.paddingRight ?? null,
      contentWidth: transitionContentWidth,
    },
    readingAreaWidth: transitionContentWidth,
    wrapper: {
      rect: rect(wrapper),
      width: wrapper?.getBoundingClientRect().width ?? null,
      clientWidth: wrapper?.clientWidth ?? null,
      cssWidth: wrapper ? css(wrapper).width : null,
      maxWidth: wrapper ? css(wrapper).maxWidth : null,
      paddingLeft: wrapper ? css(wrapper).paddingLeft : null,
      paddingRight: wrapper ? css(wrapper).paddingRight : null,
      boxSizing: wrapper ? css(wrapper).boxSizing : null,
      fontFamily: wrapper ? css(wrapper).fontFamily : null,
      transform: wrapper ? css(wrapper).transform : null,
      marginLeft: wrapper ? css(wrapper).marginLeft : null,
      marginRight: wrapper ? css(wrapper).marginRight : null,
    },
    articleContent: {
      rect: rect(article),
      width: article?.getBoundingClientRect().width ?? null,
      clientWidth: article?.clientWidth ?? null,
      fontSize: article ? css(article).fontSize : null,
      lineHeight: article ? css(article).lineHeight : null,
      textAlign: article ? css(article).textAlign : null,
      transform: article ? css(article).transform : null,
      className: article?.className ?? null,
    },
    paragraph: {
      rect: rect(paragraph),
      width: paragraph?.getBoundingClientRect().width ?? null,
      fontSize: paragraph ? css(paragraph).fontSize : null,
      lineHeight: paragraph ? css(paragraph).lineHeight : null,
      text: (paragraph?.textContent || "").slice(0, 48),
    },
    title: {
      rect: rect(title),
      fontSize: title ? css(title).fontSize : null,
      lineHeight: title ? css(title).lineHeight : null,
      text: (title?.textContent || "").slice(0, 48),
    },
    h2: { fontSize: h2 ? css(h2).fontSize : null, lineHeight: h2 ? css(h2).lineHeight : null },
    rail: {
      exists: Boolean(rail),
      display: rail ? css(rail).display : null,
      rect: rect(rail),
      right: rail ? rail.getBoundingClientRect().right : null,
    },
    images,
    table: table
      ? {
          width: table.getBoundingClientRect().width,
          scrollWidth: table.scrollWidth,
          clientWidth: table.clientWidth,
          display: css(table).display,
          overflowX: css(table).overflowX,
        }
      : null,
    pre: pre
      ? {
          width: pre.getBoundingClientRect().width,
          scrollWidth: pre.scrollWidth,
          clientWidth: pre.clientWidth,
          overflowX: css(pre).overflowX,
        }
      : null,
    iframe: iframe
      ? {
          width: iframe.getBoundingClientRect().width,
          maxWidth: css(iframe).maxWidth,
          marginLeft: css(iframe).marginLeft,
          marginRight: css(iframe).marginRight,
        }
      : null,
    expanded: outer ? getComputedStyle(outer).position === "fixed" : false,
    articleTitleText: title?.textContent ?? null,
    pathname: location.pathname,
    doc: {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      bodyScrollWidth: document.body.scrollWidth,
      bodyClientWidth: document.body.clientWidth,
    },
    readerHorizontalOverflow: viewport ? viewport.scrollWidth > viewport.clientWidth + 1 : null,
  };
}

async function settle(page) {
  await page.evaluate(
    "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 260))))",
  );
}

async function waitArticle(page) {
  await page.waitFor(
    "!!document.querySelector('.article-view-content') && !!document.querySelector('.article-content p')",
    30000,
  );
  await page.evaluate(
    "document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200)))))",
  );
}

async function setSettings(page, settings) {
  await page.evaluate(
    "(function(){ localStorage.setItem('settings', " +
      JSON.stringify(JSON.stringify(settings)) +
      "); return true; })()",
  );
}

async function measure(page) {
  return page.evaluate("(" + measurePage.toString() + ")()");
}

async function screenshot(page, file) {
  const result = await page.send("Page.captureScreenshot", { format: "png", fromSurface: true });
  fs.writeFileSync(file, Buffer.from(result.data, "base64"));
}

async function setViewport(page, width, height) {
  await page.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await settle(page);
}

function expectedWidth(phase, measurement, patch, baseSettings) {
  const merged = { ...baseSettings, ...patch };
  const mode = merged.readingWidthMode || "fluid";
  const area = measurement.readingAreaWidth;
  if (phase !== "after") return null;
  if (mode === "percent") return (area * merged.readingWidthPercent) / 100;
  if (mode === "fixed") return Math.min(area, merged.readingMaxWidthPx);
  return area;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const browserPath = findBrowser();
  const { server, port } = await startServer();
  const base = "http://127.0.0.1:" + port;
  fs.mkdirSync(OUT, { recursive: true });
  const baseSettings = {
    lineHeight: 1.8,
    fontSize: 16,
    maxWidth: 65,
    alignJustify: false,
    fontFamily: "system-ui",
    titleFontSize: 1.6,
    titleAlignType: "left",
    interfaceFontSize: "16",
    showReadingRail: false,
    reduceMotion: true,
  };
  const results = {
    phase: args.phase,
    label: args.label,
    generatedAt: new Date().toISOString(),
    browser: null,
    baseSettings,
    scenarios: [],
    assertions: [],
    pageErrors: [],
  };
  const assert = (name, ok, detail) => {
    results.assertions.push({ name, ok: Boolean(ok), detail: detail ?? null });
    console.log((ok ? "PASS " : "FAIL ") + name + (detail !== undefined ? " :: " + detail : ""));
  };
  const page = await openBrowser(browserPath, 1280, 720);
  try {
    results.browser = {
      product: page.version.product,
      revision: page.version.revision,
      userAgent: page.version.userAgent,
    };
    const serverUrl = "http://127.0.0.1:9";
    const accountId = JSON.stringify([serverUrl, "1"]);
    const databaseName = "minifluxReader:" + encodeURIComponent(accountId);
    const account = {
      id: accountId,
      serverUrl,
      username: "test",
      password: "",
      userId: "1",
      token: "test-token",
      authType: "token",
      hasCredentials: true,
      databaseName,
    };
    await page.navigate(base + "/__blank.html");
    await page.evaluate(
      "localStorage.clear(); localStorage.setItem('accounts:v1', " +
        JSON.stringify(JSON.stringify({ accounts: [account], activeAccountId: accountId })) +
        "); localStorage.setItem('i18nextLng', 'en-US'); localStorage.setItem('settings', " +
        JSON.stringify(JSON.stringify(baseSettings)) +
        "); true",
    );
    await page.navigate(base + "/");
    await page.waitFor(
      "indexedDB.databases().then((dbs) => dbs.some((db) => db.name && db.name.startsWith('minifluxReader:'))) && !!document.querySelector('.article-list-panel')",
      30000,
    );
    await new Promise((resolve) => setTimeout(resolve, 800));
    await page.navigate(base + "/__blank.html");
    const seeded = await page.evaluate("(" + seedPage.toString() + ")(" + ARTICLE_ID + ")");
    results.seed = seeded;
    console.log("[seed] " + JSON.stringify(seeded));

    const runScenario = async (name, { patch = {}, viewport, shot = false } = {}) => {
      if (viewport) await setViewport(page, viewport.width, viewport.height);
      const settings = { ...baseSettings, ...patch };
      await setSettings(page, settings);
      await page.navigate(base + "/article/" + ARTICLE_ID);
      await waitArticle(page);
      const measurement = await measure(page);
      const entry = {
        name,
        patch,
        viewport: viewport || { width: 1280, height: 720 },
        measurement,
      };
      entry.expectedWidth = expectedWidth(args.phase, measurement, patch, baseSettings);
      entry.widthDelta =
        entry.expectedWidth === null ? null : measurement.wrapper.width - entry.expectedWidth;
      results.scenarios.push(entry);
      if (shot && args.shots) {
        await screenshot(page, path.join(OUT, args.label + "-" + name + ".png"));
      }
      console.log(
        "[scenario] " +
          name +
          " area=" +
          measurement.readingAreaWidth.toFixed(2) +
          " wrapper=" +
          measurement.wrapper.width.toFixed(2) +
          " maxWidth=" +
          measurement.wrapper.maxWidth +
          " pFont=" +
          measurement.paragraph.fontSize +
          " titleFont=" +
          measurement.title.fontSize +
          " lineHeight=" +
          measurement.paragraph.lineHeight,
      );
      return entry;
    };

    const runExpanded = async (name, patch, shot) => {
      await setViewport(page, 1920, 1080);
      await setSettings(page, { ...baseSettings, ...patch });
      await page.navigate(base + "/article/" + ARTICLE_ID);
      await waitArticle(page);
      const clicked = await page.evaluate(
        "(function(){ var b = document.querySelector('button[aria-label=\"Enter full view\"]'); if (!b) return false; b.click(); return true; })()",
      );
      if (!clicked) throw new Error("Enter full view button not found");
      await settle(page);
      await page.waitFor(
        "document.querySelector('.article-view-content') && getComputedStyle(document.querySelector('.article-view-content').closest('.motion-sensitive')).position === 'fixed'",
        5000,
      );
      const measurement = await measure(page);
      const entry = {
        name,
        patch,
        viewport: { width: 1920, height: 1080 },
        measurement,
      };
      entry.expectedWidth = expectedWidth(args.phase, measurement, patch, baseSettings);
      entry.widthDelta =
        entry.expectedWidth === null ? null : measurement.wrapper.width - entry.expectedWidth;
      results.scenarios.push(entry);
      if (shot && args.shots) {
        await screenshot(page, path.join(OUT, args.label + "-" + name + ".png"));
      }
      console.log(
        "[scenario] " +
          name +
          " expanded=" +
          measurement.expanded +
          " area=" +
          measurement.readingAreaWidth.toFixed(2) +
          " wrapper=" +
          measurement.wrapper.width.toFixed(2) +
          " pFont=" +
          measurement.paragraph.fontSize,
      );
      await page.evaluate(
        "(function(){ var b = document.querySelector('button[aria-label=\"Exit full view\"]'); if (b) b.click(); return true; })()",
      );
      await settle(page);
      return entry;
    };

    if (args.phase === "before") {
      await runScenario("default-1280", { viewport: { width: 1280, height: 720 }, shot: true });
      await runScenario("default-1920", { viewport: { width: 1920, height: 1080 }, shot: true });
      await runScenario("default-2560", { viewport: { width: 2560, height: 1440 } });
      await runScenario("maxwidth-50-1920", {
        patch: { maxWidth: 50 },
        viewport: { width: 1920, height: 1080 },
      });
      await runScenario("maxwidth-80-1920", {
        patch: { maxWidth: 80 },
        viewport: { width: 1920, height: 1080 },
        shot: true,
      });
      for (const fontSize of [14, 16, 18, 20, 22, 24]) {
        await runScenario("fontsize-" + fontSize + "-1920", {
          patch: { fontSize },
          viewport: { width: 1920, height: 1080 },
          shot: fontSize === 22,
        });
      }
      for (const interfaceFontSize of ["14", "18"]) {
        await runScenario("interface-" + interfaceFontSize + "-1920", {
          patch: { interfaceFontSize },
          viewport: { width: 1920, height: 1080 },
        });
      }
      await runScenario("title-2-1920", {
        patch: { titleFontSize: 2 },
        viewport: { width: 1920, height: 1080 },
      });
      await runScenario("rail-on-1920", {
        patch: { showReadingRail: true },
        viewport: { width: 1920, height: 1080 },
        shot: true,
      });
      await runExpanded("expanded-1920", {}, true);
    } else {
      await runScenario("fluid-default-1280", { viewport: { width: 1280, height: 720 }, shot: true });
      await runScenario("fluid-default-1920", {
        viewport: { width: 1920, height: 1080 },
        shot: true,
      });
      await runScenario("fluid-default-2560", { viewport: { width: 2560, height: 1440 } });
      for (const percent of [50, 75, 100]) {
        await runScenario("percent-" + percent + "-1920", {
          patch: { readingWidthMode: "percent", readingWidthPercent: percent },
          viewport: { width: 1920, height: 1080 },
          shot: percent === 75,
        });
      }
      for (const px of [400, 900, 1600]) {
        await runScenario("fixed-" + px + "-1920", {
          patch: { readingWidthMode: "fixed", readingMaxWidthPx: px },
          viewport: { width: 1920, height: 1080 },
          shot: px === 900,
        });
      }
      await runScenario("fixed-900-1280", {
        patch: { readingWidthMode: "fixed", readingMaxWidthPx: 900 },
        viewport: { width: 1280, height: 720 },
      });
      await runScenario("percent-75-1280", {
        patch: { readingWidthMode: "percent", readingWidthPercent: 75 },
        viewport: { width: 1280, height: 720 },
      });
      for (const fontSize of [14, 16, 18, 20, 22, 24]) {
        await runScenario("fontsize-" + fontSize + "-1920", {
          patch: { fontSize },
          viewport: { width: 1920, height: 1080 },
          shot: fontSize === 22,
        });
      }
      for (const interfaceFontSize of ["14", "18"]) {
        await runScenario("interface-" + interfaceFontSize + "-1920", {
          patch: { interfaceFontSize },
          viewport: { width: 1920, height: 1080 },
        });
      }
      await runScenario("title-2-1920", {
        patch: { titleFontSize: 2 },
        viewport: { width: 1920, height: 1080 },
      });
      await runScenario("lineheight-1.5-1920", {
        patch: { lineHeight: 1.5 },
        viewport: { width: 1920, height: 1080 },
      });
      await runScenario("justify-1920", {
        patch: { alignJustify: true },
        viewport: { width: 1920, height: 1080 },
      });
      await runScenario("font-serif-1920", {
        patch: { fontFamily: "serif" },
        viewport: { width: 1920, height: 1080 },
      });
      await runScenario("rail-on-fluid-1920", {
        patch: { showReadingRail: true },
        viewport: { width: 1920, height: 1080 },
        shot: true,
      });
      await runScenario("rail-on-fixed-900-1920", {
        patch: {
          showReadingRail: true,
          readingWidthMode: "fixed",
          readingMaxWidthPx: 900,
        },
        viewport: { width: 1920, height: 1080 },
      });
      await runExpanded("expanded-fluid-1920", {}, true);
      await runExpanded(
        "expanded-fixed-900-1920",
        { readingWidthMode: "fixed", readingMaxWidthPx: 900 },
        false,
      );
      await runExpanded(
        "expanded-percent-75-1920",
        { readingWidthMode: "percent", readingWidthPercent: 75 },
        false,
      );
      await runScenario("small-800x600", {
        viewport: { width: 800, height: 600 },
        shot: true,
      });
      await runScenario("mobile-390x844", {
        viewport: { width: 390, height: 844 },
        shot: true,
      });
    }

    // Live resize without reload: window maximize / restore emulation.
    await setViewport(page, 1280, 720);
    await setSettings(page, baseSettings);
    await page.navigate(base + "/article/" + ARTICLE_ID);
    await waitArticle(page);
    const resizeSteps = [];
    for (const size of [
      { width: 1280, height: 720 },
      { width: 1920, height: 1080 },
      { width: 2560, height: 1440 },
      { width: 1280, height: 720 },
    ]) {
      await setViewport(page, size.width, size.height);
      const measurement = await measure(page);
      resizeSteps.push({ viewport: size, measurement });
      console.log(
        "[resize] " +
          size.width +
          "x" +
          size.height +
          " area=" +
          measurement.readingAreaWidth.toFixed(2) +
          " wrapper=" +
          measurement.wrapper.width.toFixed(2) +
          " pFont=" +
          measurement.paragraph.fontSize,
      );
    }
    results.liveResize = resizeSteps;
    if (args.phase === "after") {
      for (const step of resizeSteps) {
        assert(
          "live resize fluid follows reading area at " + step.viewport.width,
          Math.abs(step.measurement.wrapper.width - step.measurement.readingAreaWidth) <= 2,
          step.measurement.wrapper.width.toFixed(2) + " vs " + step.measurement.readingAreaWidth.toFixed(2),
        );
      }
    }

    // Live three-column separator drag.
    await setViewport(page, 1920, 1080);
    await setSettings(page, baseSettings);
    await page.navigate(base + "/article/" + ARTICLE_ID);
    await waitArticle(page);
    const beforeDrag = await measure(page);
    const handle = await page.evaluate(
      "(function(){ var el = document.querySelector('[aria-label=\"Resize article list\"]'); if (!el) return null; var r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 300), width: r.width, height: r.height }; })()",
    );
    if (!handle) throw new Error("Resize article list handle not found");
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: handle.x,
      y: handle.y,
      button: "none",
    });
    await page.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: handle.x,
      y: handle.y,
      button: "left",
      clickCount: 1,
    });
    for (let step = 1; step <= 10; step += 1) {
      await page.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: handle.x - (150 * step) / 10,
        y: handle.y,
        button: "left",
        buttons: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: handle.x - 150,
      y: handle.y,
      button: "left",
      clickCount: 1,
    });
    await settle(page);
    const afterDrag = await measure(page);
    results.liveDrag = { before: beforeDrag, after: afterDrag };
    console.log(
      "[drag] area " +
        beforeDrag.readingAreaWidth.toFixed(2) +
        " -> " +
        afterDrag.readingAreaWidth.toFixed(2) +
        " wrapper " +
        beforeDrag.wrapper.width.toFixed(2) +
        " -> " +
        afterDrag.wrapper.width.toFixed(2),
    );
    if (args.phase === "after") {
      assert(
        "separator drag changes reading area",
        Math.abs(afterDrag.readingAreaWidth - beforeDrag.readingAreaWidth) > 20,
        beforeDrag.readingAreaWidth.toFixed(2) + " -> " + afterDrag.readingAreaWidth.toFixed(2),
      );
      assert(
        "fluid wrapper follows separator drag",
        Math.abs(afterDrag.wrapper.width - afterDrag.readingAreaWidth) <= 2,
        afterDrag.wrapper.width.toFixed(2) + " vs " + afterDrag.readingAreaWidth.toFixed(2),
      );
      assert(
        "separator drag keeps the same article",
        afterDrag.articleTitleText === beforeDrag.articleTitleText &&
          afterDrag.pathname === beforeDrag.pathname,
        afterDrag.pathname,
      );
    }

    // Settings UI: open profile menu -> Settings -> Readability.
    await setViewport(page, 1920, 1080);
    await setSettings(page, baseSettings);
    await page.navigate(base + "/article/" + ARTICLE_ID);
    await waitArticle(page);
    const openReadability = async () => {
      await page.evaluate(
        "(function(){ var b = document.querySelector('.profile-button button'); if (!b) return false; b.click(); return true; })()",
      );
      await new Promise((resolve) => setTimeout(resolve, 450));
      const openedMenu = await page.evaluate(
        "(function(){ var items = Array.from(document.querySelectorAll('[role=\"menuitem\"]')); var item = items.find(function(el){ return (el.textContent || '').trim() === 'Settings'; }); if (!item) return false; item.click(); return true; })()",
      );
      if (!openedMenu) {
        const menuTexts = await page.evaluate(
          "Array.from(document.querySelectorAll('[role=\"menuitem\"], [role=\"menu\"] *')).map(function(el){ return (el.textContent || '').trim(); }).filter(Boolean).slice(0, 30)",
        );
        throw new Error("Settings menu item not found: " + JSON.stringify(menuTexts));
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
      const openedTab = await page.evaluate(
        "(function(){ var dialog = document.querySelector('[role=\"dialog\"]') || document; var buttons = Array.from(dialog.querySelectorAll('button')); var b = buttons.find(function(el){ var text = (el.textContent || '').trim(); return text === 'Reading' || text === 'Readability'; }); if (!b) return false; b.click(); return true; })()",
      );
      if (!openedTab) {
        const texts = await page.evaluate(
          "Array.from(document.querySelectorAll('button')).map(function(el){ return (el.textContent || '').trim(); }).filter(Boolean).slice(0, 80)",
        );
        throw new Error("Readability settings tab not found: " + JSON.stringify(texts));
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    };
    try {
      await openReadability();
      if (args.shots) {
        await screenshot(page, path.join(OUT, args.label + "-settings-readability.png"));
      }
      const uiState = await page.evaluate(
        "(function(){ var dialog = document.querySelector('[role=\"dialog\"]') || document; var outputs = Array.from(dialog.querySelectorAll('output')).map(function(el){ return el.textContent; }); var modeLabel = dialog.querySelector('#readingWidthMode-label'); var buttons = Array.from(dialog.querySelectorAll('button')).map(function(el){ return (el.textContent || '').trim(); }).filter(Boolean); return { outputs: outputs, hasWidthMode: !!modeLabel, buttons: buttons }; })()",
      );
      results.settingsUi = { initial: uiState };
      console.log("[settings-ui] outputs=" + JSON.stringify(uiState.outputs) + " hasWidthMode=" + uiState.hasWidthMode);

      if (args.phase === "after") {
        assert("settings UI exposes reading width mode", uiState.hasWidthMode);
        const clickMode = async (label) => {
          const ok = await page.evaluate(
            "(function(){ var dialog = document.querySelector('[role=\"dialog\"]') || document; var buttons = Array.from(dialog.querySelectorAll('button')); var b = buttons.find(function(el){ return (el.textContent || '').trim() === " +
              JSON.stringify(label) +
              "; }); if (!b) return false; b.click(); return true; })()",
          );
          if (!ok) throw new Error("Width mode button not found: " + label);
          await settle(page);
        };
        const outputTexts = () =>
          page.evaluate(
            "(function(){ var dialog = document.querySelector('[role=\"dialog\"]') || document; return Array.from(dialog.querySelectorAll('output')).map(function(el){ return el.textContent; }); })()",
          );
        await clickMode("Percent");
        const percentOutputs = await outputTexts();
        const percentState = await measure(page);
        results.settingsUi.percent = { outputs: percentOutputs, measurement: percentState };
        assert(
          "percent mode shows a % unit",
          percentOutputs.some((text) => String(text).includes("%")),
          JSON.stringify(percentOutputs),
        );
        assert(
          "percent mode applies immediately (100% = fluid)",
          Math.abs(percentState.wrapper.width - percentState.readingAreaWidth) <= 2,
          percentState.wrapper.width.toFixed(2) + " vs " + percentState.readingAreaWidth.toFixed(2),
        );
        assert(
          "percent mode keeps body font size",
          Math.abs(parseFloat(percentState.paragraph.fontSize) - 16) <= 0.1,
          percentState.paragraph.fontSize,
        );
        // Decrease the percent slider with the keyboard to 75%.
        const thumb = await page.evaluate(
          "(function(){ var label = document.querySelector('#readingWidthPercent-label'); if (!label) return { ok: false, reason: 'label' }; var field = label.closest('[data-slot=\"field\"]'); if (!field) return { ok: false, reason: 'field' }; var thumb = field.querySelector('[data-slot=\"slider-thumb\"] input[type=\"range\"]') || field.querySelector('input[type=\"range\"]'); if (!thumb) return { ok: false, reason: 'thumb', html: field.outerHTML.slice(0, 400) }; thumb.focus(); return { ok: true }; })()",
        );
        results.settingsUi.percentThumb = thumb;
        console.log("[percent-thumb] " + JSON.stringify(thumb));
        if (thumb.ok) {
          for (let step = 0; step < 5; step += 1) {
            await page.evaluate(
              "(function(){ var label = document.querySelector('#readingWidthPercent-label'); var field = label && label.closest('[data-slot=\"field\"]'); var input = field && field.querySelector('input[type=\"range\"]'); if (!input) return false; input.focus(); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, which: 37, bubbles: true, cancelable: true })); return true; })()",
            );
            await new Promise((resolve) => setTimeout(resolve, 90));
          }
          await settle(page);
        }
        const percent75State = await measure(page);
        const stored75 = await page.evaluate("JSON.parse(localStorage.getItem('settings') || '{}')");
        results.settingsUi.percent75 = { measurement: percent75State, stored: stored75 };
        if (args.shots) {
          await screenshot(page, path.join(OUT, args.label + "-settings-percent-75.png"));
        }
        if (thumb.ok) {
          assert(
            "percent slider remembers 75 and applies 75% of available width",
            stored75.readingWidthPercent === 75 &&
              Math.abs(percent75State.wrapper.width - percent75State.readingAreaWidth * 0.75) <= 2,
            JSON.stringify({
              percent: stored75.readingWidthPercent,
              wrapper: percent75State.wrapper.width,
              expected: percent75State.readingAreaWidth * 0.75,
            }),
          );
        }
        await clickMode("Fixed");
        const fixedOutputs = await outputTexts();
        const fixedState = await measure(page);
        results.settingsUi.fixed = { outputs: fixedOutputs, measurement: fixedState };
        if (args.shots) {
          await screenshot(page, path.join(OUT, args.label + "-settings-fixed-900.png"));
        }
        assert(
          "fixed mode shows a px unit",
          fixedOutputs.some((text) => String(text).includes("px")),
          JSON.stringify(fixedOutputs),
        );
        assert(
          "fixed mode applies default 900px",
          Math.abs(fixedState.wrapper.width - Math.min(fixedState.readingAreaWidth, 900)) <= 2,
          fixedState.wrapper.width.toFixed(2) + " vs " + Math.min(fixedState.readingAreaWidth, 900),
        );
        await clickMode("Adaptive");
        const adaptiveOutputs = await outputTexts();
        const adaptiveState = await measure(page);
        results.settingsUi.adaptive = { outputs: adaptiveOutputs, measurement: adaptiveState };
        const widthSlidersHidden = await page.evaluate(
          "(function(){ var dialog = document.querySelector('[role=\"dialog\"]') || document; return !dialog.querySelector('#readingWidthPercent-label') && !dialog.querySelector('#readingMaxWidthPx-label'); })()",
        );
        assert(
          "adaptive mode hides width sliders",
          widthSlidersHidden,
          JSON.stringify(adaptiveOutputs),
        );
        assert(
          "adaptive mode fills available width immediately",
          Math.abs(adaptiveState.wrapper.width - adaptiveState.readingAreaWidth) <= 2,
          adaptiveState.wrapper.width.toFixed(2) + " vs " + adaptiveState.readingAreaWidth.toFixed(2),
        );
        assert(
          "mode switching keeps body font size and article route",
          Math.abs(parseFloat(adaptiveState.paragraph.fontSize) - 16) <= 0.1 &&
            adaptiveState.pathname === "/article/" + ARTICLE_ID,
          adaptiveState.paragraph.fontSize + " " + adaptiveState.pathname,
        );
      }
    } catch (error) {
      results.settingsUi = { ...(results.settingsUi || {}), error: error.message };
      console.log("[settings-ui] error: " + error.message);
      if (args.phase === "after") assert("settings UI interaction", false, error.message);
    }

    // Persistence after reload: fixed 900px set through the settings UI.
    if (args.phase === "after") {
      try {
        await page.evaluate(
          "(function(){ localStorage.setItem('settings', " +
            JSON.stringify(
              JSON.stringify({
                ...baseSettings,
                readingWidthMode: "fixed",
                readingWidthPercent: 75,
                readingMaxWidthPx: 900,
              }),
            ) +
            "); return true; })()",
        );
        await page.navigate(base + "/article/" + ARTICLE_ID);
        await waitArticle(page);
        const persisted = await measure(page);
        results.persistence = persisted;
        assert(
          "fixed mode and values persist across reload",
          persisted.settings.readingWidthMode === "fixed" &&
            persisted.settings.readingWidthPercent === 75 &&
            persisted.settings.readingMaxWidthPx === 900 &&
            Math.abs(persisted.wrapper.width - Math.min(persisted.readingAreaWidth, 900)) <= 2,
          JSON.stringify({
            mode: persisted.settings.readingWidthMode,
            percent: persisted.settings.readingWidthPercent,
            px: persisted.settings.readingMaxWidthPx,
            wrapper: persisted.wrapper.width,
          }),
        );
      } catch (error) {
        assert("persistence across reload", false, error.message);
      }
    }

    if (args.phase === "after") {
      await setViewport(page, 1920, 1080);
      await setSettings(page, baseSettings);
      await page.navigate(base + "/article/" + ARTICLE_ID);
      await waitArticle(page);
      const overflowProbe = await page.evaluate(
        "(function(){ var table = document.querySelector('.article-content table'); var vp = document.querySelector('.article-scroll-area [data-slot=\"scroll-area-viewport\"]'); var wrapper = document.querySelector('.article-view-content'); if (!table || !vp || !wrapper) return null; table.style.minWidth = '2400px'; return { tableWidth: table.getBoundingClientRect().width, viewportScrollWidth: vp.scrollWidth, viewportClientWidth: vp.clientWidth, wrapperWidth: wrapper.getBoundingClientRect().width, readerOverflow: vp.scrollWidth > vp.clientWidth + 1, docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }; })()",
      );
      results.overflowProbe = overflowProbe;
      console.log("[overflow-probe] " + JSON.stringify(overflowProbe));
      assert(
        "wide table stays inside reader without horizontal page overflow",
        overflowProbe && !overflowProbe.readerOverflow && !overflowProbe.docOverflow,
        JSON.stringify(overflowProbe),
      );
    }

    // Assertions for measured scenarios.
    if (args.phase === "before") {
      for (const entry of results.scenarios) {
        const m = entry.measurement;
        const util = (m.wrapper.width / m.readingAreaWidth) * 100;
        entry.utilizationPercent = Number(util.toFixed(2));
      }
      const font22 = results.scenarios.find((item) => item.name === "fontsize-22-1920");
      const font24 = results.scenarios.find((item) => item.name === "fontsize-24-1920");
      if (font22 && font24) {
        console.log(
          "[baseline] fontSize 22 computed=" +
            font22.measurement.paragraph.fontSize +
            " fontSize 24 computed=" +
            font24.measurement.paragraph.fontSize,
        );
      }
    } else {
      for (const entry of results.scenarios) {
        if (entry.expectedWidth === null || entry.name.startsWith("mobile-") || entry.name.startsWith("small-")) continue;
        const ok = Math.abs(entry.widthDelta) <= 2;
        assert(
          "width " + entry.name,
          ok,
          "wrapper=" +
            entry.measurement.wrapper.width.toFixed(2) +
            " expected=" +
            entry.expectedWidth.toFixed(2),
        );
      }
      for (const fontSize of [14, 16, 18, 20, 22, 24]) {
        const entry = results.scenarios.find((item) => item.name === "fontsize-" + fontSize + "-1920");
        if (!entry) continue;
        assert(
          "body font size " + fontSize + "px",
          Math.abs(parseFloat(entry.measurement.paragraph.fontSize) - fontSize) <= 0.1,
          entry.measurement.paragraph.fontSize,
        );
      }
      const font22 = results.scenarios.find((item) => item.name === "fontsize-22-1920");
      const font24 = results.scenarios.find((item) => item.name === "fontsize-24-1920");
      assert(
        "22px and 24px are distinct",
        font22 && font24 && Math.abs(parseFloat(font22.measurement.paragraph.fontSize) - 22) <= 0.1 && Math.abs(parseFloat(font24.measurement.paragraph.fontSize) - 24) <= 0.1,
        (font22?.measurement.paragraph.fontSize || "?") + " / " + (font24?.measurement.paragraph.fontSize || "?"),
      );
      for (const interfaceFontSize of ["14", "18"]) {
        const entry = results.scenarios.find(
          (item) => item.name === "interface-" + interfaceFontSize + "-1920",
        );
        if (!entry) continue;
        assert(
          "interface font " + interfaceFontSize + "px keeps body at 16px",
          Math.abs(parseFloat(entry.measurement.paragraph.fontSize) - 16) <= 0.1 &&
            Math.abs(parseFloat(entry.measurement.viewport.rootFontSize) - parseFloat(interfaceFontSize)) <= 0.1,
          "body=" +
            entry.measurement.paragraph.fontSize +
            " root=" +
            entry.measurement.viewport.rootFontSize,
        );
      }
      const title = results.scenarios.find((item) => item.name === "title-2-1920");
      assert(
        "title font follows fontSize * titleFontSize",
        title && Math.abs(parseFloat(title.measurement.title.fontSize) - 32) <= 0.1,
        title?.measurement.title.fontSize,
      );
      const lh = results.scenarios.find((item) => item.name === "lineheight-1.5-1920");
      assert(
        "line height 1.5 applies as a unitless multiplier",
        lh && Math.abs(parseFloat(lh.measurement.paragraph.lineHeight) - 24) <= 0.1,
        lh?.measurement.paragraph.lineHeight,
      );
      const justify = results.scenarios.find((item) => item.name === "justify-1920");
      assert(
        "justify alignment applies",
        justify && justify.measurement.articleContent.textAlign === "justify",
        justify?.measurement.articleContent.textAlign,
      );
      const rail = results.scenarios.find((item) => item.name === "rail-on-fluid-1920");
      if (rail) {
        assert(
          "reading rail does not overlap body text",
          rail.measurement.rail.rect &&
            rail.measurement.paragraph.rect.left >= rail.measurement.rail.right,
          "paragraphLeft=" +
            rail.measurement.paragraph.rect.left.toFixed(2) +
            " railRight=" +
            rail.measurement.rail.right.toFixed(2),
        );
      }
      const fixedRail = results.scenarios.find((item) => item.name === "rail-on-fixed-900-1920");
      if (fixedRail) {
        assert(
          "reading rail does not overlap fixed-width body text",
          fixedRail.measurement.rail.rect &&
            fixedRail.measurement.paragraph.rect.left >= fixedRail.measurement.rail.right,
          "paragraphLeft=" +
            fixedRail.measurement.paragraph.rect.left.toFixed(2) +
            " railRight=" +
            fixedRail.measurement.rail.right.toFixed(2),
        );
      }
      for (const entry of results.scenarios) {
        if (entry.name.startsWith("small-") || entry.name.startsWith("mobile-")) {
          assert(
            "no page horizontal overflow " + entry.name,
            entry.measurement.doc.scrollWidth <= entry.measurement.doc.clientWidth + 1,
            entry.measurement.doc.scrollWidth + " vs " + entry.measurement.doc.clientWidth,
          );
          assert(
            "no reader horizontal overflow " + entry.name,
            entry.measurement.readerHorizontalOverflow === false,
            String(entry.measurement.readerHorizontalOverflow),
          );
        }
      }
      for (const name of ["fluid-default-1920", "percent-75-1920", "fixed-900-1920", "rail-on-fluid-1920"]) {
        const entry = results.scenarios.find((item) => item.name === name);
        if (!entry) continue;
        assert(
          "no reader horizontal overflow " + name,
          entry.measurement.readerHorizontalOverflow === false,
          String(entry.measurement.readerHorizontalOverflow),
        );
        assert(
          "no document horizontal overflow " + name,
          entry.measurement.doc.scrollWidth <= entry.measurement.doc.clientWidth + 1,
          entry.measurement.doc.scrollWidth + " vs " + entry.measurement.doc.clientWidth,
        );
      }
      const wideImage = results.scenarios
        .find((item) => item.name === "fluid-default-1920")
        ?.measurement.images.find((img) => img.src.includes("wide.svg"));
      const smallImage = results.scenarios
        .find((item) => item.name === "fluid-default-1920")
        ?.measurement.images.find((img) => img.src.includes("small.svg"));
      if (wideImage) {
        const fluidEntry = results.scenarios.find((item) => item.name === "fluid-default-1920");
        assert(
          "wide image does not exceed reading column",
          wideImage.width <= fluidEntry.measurement.wrapper.width + 1,
          wideImage.width.toFixed(2) + " <= " + fluidEntry.measurement.wrapper.width.toFixed(2),
        );
      }
      if (smallImage) {
        assert(
          "small image is not stretched",
          Math.abs(smallImage.width - 120) <= 2,
          String(smallImage.width),
        );
      }
      const tableM = results.scenarios.find((item) => item.name === "fluid-default-1920")?.measurement.table;
      if (tableM) {
        console.log("[table] " + JSON.stringify(tableM));
      }
      const preM = results.scenarios.find((item) => item.name === "fluid-default-1920")?.measurement.pre;
      if (preM) {
        console.log("[pre] " + JSON.stringify(preM));
      }
      const iframeM = results.scenarios.find((item) => item.name === "fluid-default-1920")?.measurement.iframe;
      if (iframeM) {
        console.log("[iframe] " + JSON.stringify(iframeM));
      }
    }

    results.pageErrors = page.consoleErrors.filter(
      (line) => !line.includes("Failed to load resource") && !line.includes("ERR_"),
    );
  } finally {
    page.close();
    server.close();
  }
  const reportPath = path.join(OUT, args.label + "-report.json");
  fs.writeFileSync(reportPath, JSON.stringify(results, null, 2));
  const failed = results.assertions.filter((item) => !item.ok);
  console.log("\n# reading-width phase=" + args.phase + " label=" + args.label);
  console.log("scenarios=" + results.scenarios.length + " assertions=" + results.assertions.length + " failed=" + failed.length);
  if (failed.length) {
    for (const item of failed) console.log("FAILED: " + item.name + " :: " + item.detail);
    process.exitCode = 1;
  }
  console.log("report=" + reportPath);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
