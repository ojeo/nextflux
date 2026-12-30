import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, ".benchmark-dist");
const DEFAULT_OUT = path.join(ROOT, "docs", "perf", "raw");

function parseArgs(argv) {
  const args = { sizes: [1000, 10000, 100000], reps: 30, label: "run", seed: 20260401, verify: false, out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--verify") args.verify = true;
    else if (arg === "--label") args.label = argv[++i];
    else if (arg === "--out") args.out = path.resolve(argv[++i]);
    else if (arg === "--reps") args.reps = Number(argv[++i]);
    else if (arg === "--seed") args.seed = Number(argv[++i]);
    else if (arg === "--sizes") args.sizes = argv[++i].split(",").map(Number).filter(Boolean);
  }
  return args;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json",
};

function startServer() {
  if (!fs.existsSync(path.join(DIST, "index.html"))) {
    throw new Error("Benchmark bundle missing. Run: npm run bench:build");
  }
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      let filePath = path.join(DIST, urlPath === "/" ? "index.html" : urlPath);
      if (!filePath.startsWith(DIST)) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end("not found");
        return;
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
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("No Chrome/Edge executable found; set CHROME_PATH");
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
        reject(new Error("Timed out waiting for " + file));
      }
    }, 100);
  });
}

class CdpClient {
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
      this.ws.addEventListener("error", (event) => reject(new Error("CDP websocket error: " + event.message)));
      this.ws.addEventListener("message", (event) => {
        const message = JSON.parse(event.data);
        if (message.id) {
          const pending = this.pending.get(message.id);
          if (!pending) return;
          this.pending.delete(message.id);
          if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
          else pending.resolve(message.result);
        } else if (message.method) {
          const handlers = this.listeners.get(message.method) || [];
          for (const handler of handlers) handler(message.params);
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
    const handlers = this.listeners.get(method) || [];
    handlers.push(handler);
    this.listeners.set(method, handlers);
  }
  close() {
    this.ws?.close();
  }
}

async function openPage(browserPath, baseUrl) {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "nextflux-bench-profile-"));
  const child = spawn(browserPath, [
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
    "--hide-scrollbars",
    "--enable-precise-memory-info",
    "--window-size=1440,960",
    "--user-data-dir=" + profileDir,
    "--remote-debugging-port=0",
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  let devtoolsPort;
  try {
    const activePort = await waitForFile(path.join(profileDir, "DevToolsActivePort"));
    devtoolsPort = Number(activePort.split("\n")[0]);
  } catch (error) {
    child.kill();
    throw new Error(error.message + " :: " + stderr);
  }
  const targetResponse = await fetch("http://127.0.0.1:" + devtoolsPort + "/json/new?about:blank", { method: "PUT" });
  const target = await targetResponse.json();
  const client = new CdpClient(target.webSocketDebuggerUrl);
  await client.connect();
  const consoleErrors = [];
  await client.send("Runtime.enable");
  await client.send("Page.enable");
  client.on("Runtime.consoleAPICalled", (params) => {
    if (params.type === "error" || params.type === "warning") {
      consoleErrors.push(params.args.map((arg) => arg.value ?? arg.description ?? "").join(" "));
    }
  });
  client.on("Runtime.exceptionThrown", (params) => {
    consoleErrors.push("exception: " + (params.exceptionDetails?.exception?.description || params.exceptionDetails?.text));
  });
  const version = await client.send("Browser.getVersion");
  await client.send("Page.navigate", { url: baseUrl });
  const deadline = Date.now() + 30000;
  let ready = false;
  while (Date.now() < deadline) {
    const probe = await client.send("Runtime.evaluate", { expression: "window.__benchReady === true", returnByValue: true });
    if (probe.result?.value === true) { ready = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready) {
    const status = await client.send("Runtime.evaluate", { expression: "document.body?.innerText", returnByValue: true });
    throw new Error("Benchmark page did not initialize: " + JSON.stringify(status.result?.value) + " :: " + consoleErrors.join(" | "));
  }
  const evaluate = async (expression) => {
    const response = await client.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (response.exceptionDetails) {
      throw new Error("Page exception: " + (response.exceptionDetails.exception?.description || response.exceptionDetails.text));
    }
    return response.result?.value;
  };
  const close = () => {
    client.close();
    child.kill();
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  return { evaluate, close, version, consoleErrors };
}

function environmentInfo(version, serverPort) {
  const cpus = os.cpus();
  return {
    label: process.env.BENCH_LABEL || null,
    timestamp: new Date().toISOString(),
    node: process.version,
    platform: process.platform + " " + os.release() + " " + os.arch(),
    cpu: cpus[0]?.model || "unknown",
    cpuCount: cpus.length,
    totalMemoryBytes: os.totalmem(),
    browser: version.product,
    browserVersion: version.revision || null,
    userAgent: version.userAgent,
    browserProtocolVersion: version.protocolVersion,
    serverPort,
  };
}

function printScenarioSummary(result) {
  console.log("\n# size=" + result.size + " seed=" + result.seed + " openMs=" + result.open.ms + " migration=" + JSON.stringify(result.open.migrationMeta));
  console.log("scenario | cold(ms) | p50 | p95 | mean | n | cursorSteps | getRecords | getCalls | pageCount/isMore");
  for (const scenario of result.scenarios) {
    const t = scenario.telemetry || {};
    console.log(
      scenario.id +
        " | " +
        scenario.cold.ms +
        " | " +
        scenario.stats.p50 +
        " | " +
        scenario.stats.p95 +
        " | " +
        scenario.stats.mean +
        " | " +
        scenario.stats.n +
        " | " +
        (t.cursorSteps ?? "") +
        " | " +
        (t.getRecords ?? "") +
        " | " +
        (t.getCalls ?? "") +
        " | " +
        (scenario.digest ? scenario.digest.count + "/" + scenario.digest.unique + " unique, last=" + scenario.digest.lastId : scenario.paginate + " pages"),
    );
  }
  console.log("liveQueryReruns=" + JSON.stringify(result.liveQueryReruns));
  console.log("writes insert p50/p95=" + result.writes.insert.stats.p50 + "/" + result.writes.insert.stats.p95 + " update p50/p95=" + result.writes.statusUpdate.stats.p50 + "/" + result.writes.statusUpdate.stats.p95);
  console.log("disk=" + JSON.stringify(result.disk));
  console.log("memory=" + JSON.stringify(result.memory));
  console.log("longTasks=" + JSON.stringify({ count: result.longTasks.count, maxDuration: result.longTasks.maxDuration }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const browserPath = findBrowser();
  const { server, port } = await startServer();
  const page = await openPage(browserPath, "http://127.0.0.1:" + port + "/index.html");
  try {
    if (args.verify) {
      const repository = await page.evaluate("window.__bench.verifyAgainstReference()");
      console.log("repository-reference: checks=" + repository.checksRun + " failures=" + repository.failures.length);
      for (const failure of repository.failures.slice(0, 50)) console.log("  FAIL " + failure);
      const migration = await page.evaluate("window.__bench.verifyMigration()");
      console.log("migration: checks=" + migration.checksRun + " failures=" + migration.failures.length);
      for (const failure of migration.failures.slice(0, 50)) console.log("  FAIL " + failure);
      const liveQuery = await page.evaluate("window.__bench.verifyLiveQueryScoping()");
      console.log("liveQuery-scoping: checks=" + liveQuery.checksRun + " failures=" + liveQuery.failures.length);
      for (const failure of liveQuery.failures.slice(0, 50)) console.log("  FAIL " + failure);
      const report = { environment: environmentInfo(page.version, port), repository, migration, liveQuery };
      fs.mkdirSync(args.out, { recursive: true });
      const reportPath = path.join(args.out, "verify-" + Date.now() + ".json");
      fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
      console.log("report=" + reportPath);
      if (repository.failures.length || migration.failures.length || liveQuery.failures.length) process.exitCode = 1;
      return;
    }
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outDir = args.out;
    fs.mkdirSync(outDir, { recursive: true });
    const aggregate = { environment: environmentInfo(page.version, port), runs: [] };
    for (const size of args.sizes) {
      const started = Date.now();
      const result = await page.evaluate(
        "window.__bench.runAll(" + JSON.stringify({ size, seed: args.seed, reps: args.reps }) + ")",
      );
      result.environment = environmentInfo(page.version, port);
      result.wallClockMs = Date.now() - started;
      aggregate.runs.push(result);
      printScenarioSummary(result);
      const rawPath = path.join(outDir, args.label + "-" + size + "-" + timestamp + ".json");
      fs.writeFileSync(rawPath, JSON.stringify(result, null, 2));
      console.log("raw=" + rawPath);
    }
    if (page.consoleErrors.length) {
      console.log("pageConsoleErrors=" + JSON.stringify(page.consoleErrors.slice(0, 20)));
    }
    const aggregatePath = path.join(outDir, args.label + "-aggregate-" + timestamp + ".json");
    fs.writeFileSync(aggregatePath, JSON.stringify(aggregate, null, 2));
    console.log("aggregate=" + aggregatePath);
  } finally {
    page.close();
    server.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});