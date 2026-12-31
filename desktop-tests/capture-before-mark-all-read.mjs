import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { MOCK_TOKEN, startMockMiniflux } from "./mock-miniflux.mjs";

const ROOT = "F:/Workspace/miniflux_win";
const SUITE = path.join(ROOT, ".test-runtime", "before-menu-" + Date.now());
const MOCK_PORT = 18094;
const CDP_PORT = 9334;
const OUT = path.join(ROOT, "nextflux", "docs", "test-evidence", "nf-ui-002", "00-before-old-menu.png");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}
const sourceExe = argValue("--exe");
assert.ok(sourceExe && fs.existsSync(sourceExe), "baseline exe required: --exe <path>");

function launchApp(exe, cwd, cdpPort) {
  const env = { ...process.env };
  delete env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER;
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=" + cdpPort;
  return spawn(exe, [], { cwd, env, stdio: "ignore", windowsHide: false });
}
async function waitForCdp(port, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch("http://127.0.0.1:" + port + "/json/list");
      if (response.ok) {
        const page = (await response.json()).find((item) => item.type === "page");
        if (page && page.webSocketDebuggerUrl) return page;
      }
    } catch {}
    await sleep(350);
  }
  throw new Error("CDP not ready");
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
    const result = await send("Runtime.evaluate", { expression: "(async () => { return (" + expression + "); })()", awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result ? result.result.value : undefined;
  };
  await send("Runtime.enable");
  await send("Page.enable");
  return { ws, send, evalJs };
}
async function waitFor(cdp, fn, timeoutMs = 25000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if (await cdp.evalJs("(" + fn.toString() + ")()")) return true;
    } catch {}
    await sleep(250);
  }
  throw new Error("timeout waiting for " + fn.name);
}

const mock = await startMockMiniflux({ port: MOCK_PORT, basePath: "/miniflux" });
fs.mkdirSync(SUITE, { recursive: true });
const exe = path.join(SUITE, "Nextflux.exe");
fs.copyFileSync(sourceExe, exe);
let app;
let cdp;
try {
  app = launchApp(exe, "C:/Windows", CDP_PORT);
  cdp = await connectCdp(CDP_PORT);
  await waitFor(cdp, () => location.pathname === "/login" && Boolean(document.querySelector("#serverUrl")));
  await cdp.evalJs("(() => { const b = [...document.querySelectorAll('button')].find((x) => /API Token|Token Auth/i.test(x.innerText)); b.click(); return true; })()");
  await waitFor(cdp, () => Boolean(document.querySelector("#token")));
  const fill = async (sel, val) => cdp.evalJs("(() => { const el = document.querySelector(" + JSON.stringify(sel) + "); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, " + JSON.stringify(val) + "); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
  await fill("#serverUrl", "http://127.0.0.1:" + MOCK_PORT + "/miniflux");
  await fill("#token", MOCK_TOKEN);
  await sleep(250);
  await cdp.evalJs("(() => { document.querySelector('form').requestSubmit(); return true; })()");
  await waitFor(cdp, () => location.pathname === "/" && document.body.innerText.includes("Test Article 44"));
  await sleep(1000);
  const opened = await cdp.evalJs("(() => { const btn = [...document.querySelectorAll('.article-list-header button')].find((b) => b.querySelector('.lucide-circle-check')); if (!btn) return false; btn.click(); return true; })()");
  assert.equal(opened, true, "old mark-all-read trigger not found");
  await waitFor(cdp, () => Boolean(document.querySelector('[data-slot="morph-dropdown-menu-content"]')));
  await sleep(500);
  const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(OUT, Buffer.from(data, "base64"));
  console.log("SAVED", OUT);
} finally {
  try { cdp && cdp.ws.close(); } catch {}
  if (app && app.exitCode === null) {
    try { execFileSync("taskkill.exe", ["/F", "/PID", String(app.pid)], { stdio: "ignore" }); } catch {}
  }
  await mock.close();
}
