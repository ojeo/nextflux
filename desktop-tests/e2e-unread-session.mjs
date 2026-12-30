import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import { MOCK_TOKEN, startMockMiniflux } from "./mock-miniflux.mjs";

const ROOT = "F:/Workspace/miniflux_win";
const SUITE = path.join(ROOT, ".test-runtime", "unread-session-" + Date.now());
const MOCK_PORT = 18092;
const CDP_PORT = 9332;

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}
const defaultExe = path.join(ROOT, "release", "Nextflux-Portable-x64", "Nextflux.exe");
const targetExe = path.join(ROOT, "nextflux", "src-tauri", "target", "release", "nextflux.exe");
const sourceExe = argValue("--exe") || (fs.existsSync(defaultExe) ? defaultExe : targetExe);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function launchApp(exe, cwd, cdpPort) {
  const env = { ...process.env };
  delete env.WEBVIEW2_BROWSER_EXECUTABLE_FOLDER;
  env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=" + cdpPort;
  const child = spawn(exe, [], { cwd, env, stdio: "ignore", windowsHide: false });
  child.on("error", (error) => console.error("launch error", error));
  return child;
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
async function waitFor(cdp, expression, timeoutMs = 20000) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      if (await cdp.evalJs(expression)) return true;
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error("Timed out waiting for: " + expression + " (" + (lastError ? lastError.message : "") + ")");
}
async function fillInput(cdp, selector, value) {
  const script = "(() => { const element = document.querySelector(" + JSON.stringify(selector) + "); if (!element) throw new Error(\"missing input\"); const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, \"value\").set; setter.call(element, " + JSON.stringify(value) + "); element.dispatchEvent(new Event(\"input\", { bubbles: true })); return true; })()";
  await cdp.evalJs(script);
}

const results = [];
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: "pass", detail: detail ?? null });
    console.log("PASS", name, detail ? JSON.stringify(detail).slice(0, 400) : "");
  } catch (error) {
    results.push({ name, status: "fail", detail: String(error && error.stack ? error.stack : error) });
    console.log("FAIL", name, String(error && error.message ? error.message : error));
  }
}

const NL = String.fromCharCode(10);
const snapshotExpr = [
  "(() => {",
  "  const header = document.querySelector('.article-list-header');",
  "  const cards = [...document.querySelectorAll('[data-article-id]')];",
  "  const readIds = cards.filter((card) => {",
  "    const title = card.querySelector('.card-title');",
  "    return title && Number(getComputedStyle(title).opacity) < 0.9;",
  "  }).map((card) => Number(card.dataset.articleId));",
  "  const banner = [...document.querySelectorAll('button')].map((b) => b.innerText.trim()).find((text) => /篇新文章|new article/i.test(text)) || null;",
  "  const viewport = document.querySelector('.article-list-content [data-slot=\"scroll-area-viewport\"]');",
  "  return {",
  "    path: location.pathname,",
  "    ids: cards.map((card) => Number(card.dataset.articleId)),",
  "    readIds,",
  "    header: header ? header.innerText : '',",
  "    count: Number((header && header.innerText.match(/[0-9]+/) || [])[0] ?? -1),",
  "    banner,",
  "    content: (document.querySelector('.article-content') || {}).innerText || '',",
  "    scrollTop: viewport ? viewport.scrollTop : -1,",
  "  };",
  "})()",
].join(NL);

const collectAllIdsExpr = [
  "(async () => {",
  "  const viewport = document.querySelector('.article-list-content [data-slot=\"scroll-area-viewport\"]');",
  "  if (!viewport) throw new Error('list viewport missing');",
  "  const seen = [];",
  "  const seenSet = new Set();",
  "  const collect = () => {",
  "    for (const el of document.querySelectorAll('[data-article-id]')) {",
  "      const id = Number(el.dataset.articleId);",
  "      if (!seenSet.has(id)) { seenSet.add(id); seen.push(id); }",
  "    }",
  "  };",
  "  viewport.scrollTop = 0;",
  "  await new Promise((r) => setTimeout(r, 350));",
  "  collect();",
  "  let lastHeight = viewport.scrollHeight;",
  "  let stable = 0;",
  "  for (let step = 0; step < 300; step += 1) {",
  "    const max = viewport.scrollHeight - viewport.clientHeight;",
  "    if (viewport.scrollTop >= max - 2) {",
  "      await new Promise((r) => setTimeout(r, 500));",
  "      collect();",
  "      if (viewport.scrollHeight === lastHeight) stable += 1; else { stable = 0; lastHeight = viewport.scrollHeight; }",
  "      if (stable >= 3) break;",
  "    }",
  "    const next = Math.min(viewport.scrollHeight - viewport.clientHeight, viewport.scrollTop + Math.max(200, Math.floor(viewport.clientHeight * 0.6)));",
  "    viewport.scrollTop = next;",
  "    await new Promise((r) => setTimeout(r, 220));",
  "    collect();",
  "    if (viewport.scrollHeight !== lastHeight) { lastHeight = viewport.scrollHeight; stable = 0; }",
  "  }",
  "  viewport.scrollTop = 0;",
  "  await new Promise((r) => setTimeout(r, 250));",
  "  return seen;",
  "})()",
].join(NL);

const FILTER_LABELS = {
  unread: ["未读", "Unread"],
  all: ["全部", "All"],
  starred: ["收藏", "Starred"],
};

async function main() {
  fs.mkdirSync(SUITE, { recursive: true });
  assert.ok(fs.existsSync(sourceExe), "portable EXE not found: " + sourceExe);
  console.log("exe=", sourceExe);
  const mock = await startMockMiniflux({ port: MOCK_PORT, basePath: "/miniflux" });
  const dir = path.join(SUITE, "便携 测试 目录");
  fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, "Nextflux.exe");
  fs.copyFileSync(sourceExe, exe);
  let app = null;
  let cdp = null;
  try {
    app = launchApp(exe, "C:/Windows", CDP_PORT);
    cdp = await connectCdp(CDP_PORT);
    const snapshot = () => cdp.evalJs(snapshotExpr);
    const collectAllIds = () => cdp.evalJs(collectAllIdsExpr);
    const clickCard = (id) => cdp.evalJs("(() => { const card = document.querySelector('[data-article-id=\"" + id + "\"]'); if (!card) throw new Error('card not rendered: " + id + "'); card.click(); return true; })()");
    const clickFilter = (value) => cdp.evalJs("(() => { const labels = " + JSON.stringify(FILTER_LABELS[value]) + "; const tab = [...document.querySelectorAll('[data-slot=\"tabs-trigger\"]')].find((el) => labels.includes(el.textContent.trim())); if (!tab) throw new Error('filter tab missing: " + value + "'); tab.click(); return true; })()");
    const clickRefreshList = () => cdp.evalJs("(() => { const button = [...document.querySelectorAll('button')].find((b) => ['刷新列表', 'Refresh list'].includes((b.getAttribute('aria-label') || '').trim())); if (!button) throw new Error('refresh list button missing'); button.click(); return true; })()");
    const pressKey = (key) => cdp.evalJs("(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: " + JSON.stringify(key) + ", bubbles: true })); return true; })()");
    const scrollList = (top) => cdp.evalJs("(async () => { const viewport = document.querySelector('.article-list-content [data-slot=\"scroll-area-viewport\"]'); if (!viewport) throw new Error('list viewport missing'); viewport.scrollTop = " + top + "; await new Promise((r) => setTimeout(r, 350)); return viewport.scrollTop; })()");
    const headerCountExpr = "(() => { const h = document.querySelector('.article-list-header'); return h ? Number((h.innerText.match(/[0-9]+/) || [])[0]) : -1; })()";
    const waitCount = (n) => waitFor(cdp, "(() => { const h = document.querySelector('.article-list-header'); return h ? Number((h.innerText.match(/[0-9]+/) || [])[0]) === " + n + " : false; })()");
    const waitCard = (id, present = true) => waitFor(cdp, (present ? "" : "!") + "Boolean(document.querySelector('[data-article-id=\"" + id + "\"]'))");
    const waitContent = (id) => waitFor(cdp, "location.pathname === '/article/" + id + "' && Boolean(document.querySelector('.article-content')) && ((document.querySelector('.article-content') || {}).innerText || '').trim().length > 0");
    const clickSidebarSync = () => cdp.evalJs("(() => { const button = [...document.querySelectorAll('.sidebar-header button')].find((b) => b.querySelector('.lucide-refresh-cw')); if (!button) throw new Error('sidebar sync button missing'); button.click(); return true; })()");
    const waitReady = () => waitFor(cdp, "location.pathname !== '/login' && Boolean(document.querySelector('.article-list-header')) && Boolean(document.querySelector('[data-slot=\"tabs-trigger\"]'))", 30000);
    const reload = async () => {
      await cdp.send("Page.reload");
      await sleep(1000);
      await waitReady();
      await sleep(700);
    };
    const serverState = async () => (await (await fetch(mock.origin + "/__test/state")).json());
    const entryStatus = async (id) => {
      const state = await serverState();
      const entry = state.entries.find((e) => e.id === id);
      return entry ? entry.status : null;
    };
    const triggerBackgroundSync = async () => {
      const databaseName = await cdp.evalJs("(() => { const state = JSON.parse(localStorage.getItem('accounts:v1')); const active = state.accounts.find((a) => a.id === state.activeAccountId); return active.databaseName; })()");
      await cdp.evalJs("(() => { localStorage.removeItem(" + JSON.stringify(databaseName + ":lastSyncTime") + "); document.dispatchEvent(new Event('visibilitychange')); return true; })()");
    };
    const unreadFromServer = (state) =>
      state.entries
        .filter((entry) => entry.status === "unread")
        .sort((a, b) => (a.published_at === b.published_at ? b.id - a.id : a.published_at < b.published_at ? 1 : -1))
        .map((entry) => entry.id);

    await waitFor(cdp, "location.pathname === '/login' && Boolean(document.querySelector('#serverUrl'))", 30000);
    await cdp.evalJs("(() => { const button = [...document.querySelectorAll('button')].find((b) => /API Token|Token Auth/.test(b.innerText)); if (!button) throw new Error('token auth button missing'); button.click(); return true; })()");
    await waitFor(cdp, "Boolean(document.querySelector('#token'))");
    await fillInput(cdp, "#serverUrl", "http://127.0.0.1:" + MOCK_PORT + "/miniflux");
    await fillInput(cdp, "#token", MOCK_TOKEN);
    await sleep(250);
    await cdp.evalJs("(() => { document.querySelector('form').requestSubmit(); return true; })()");
    await waitFor(cdp, "location.pathname === '/' && document.body.innerText.includes('Test Article 44')", 30000);
    await waitFor(cdp, "Boolean(localStorage.getItem(Object.keys(localStorage).find((k) => k.endsWith(':lastSyncTime')) || 'none'))", 30000);
    await sleep(900);

    await check("R18 设置项默认值与界面呈现", async () => {
      await cdp.evalJs("(() => { const trigger = document.querySelector('.profile-button button'); if (!trigger) throw new Error('profile trigger missing'); trigger.click(); return true; })()");
      await sleep(700);
      const menuClicked = await cdp.evalJs("(() => { const item = [...document.querySelectorAll('[role=\"menuitem\"]')].find((el) => /^(设置|Settings)$/.test(el.textContent.trim())); if (!item) return false; item.click(); return true; })()");
      assert.equal(menuClicked, true, "settings menu item missing");
      await waitFor(cdp, "document.body.innerText.includes('已读文章清理时机') || document.body.innerText.includes('Read article cleanup')", 8000);
      const text = await cdp.evalJs("document.body.innerText");
      const hasDefault = text.includes("主动刷新或切换视图时移除") || text.includes("On manual refresh or view change");
      assert.ok(hasDefault, "default cleanup option is not shown as selected");
      const openedSelect = await cdp.evalJs("(() => { const trigger = document.querySelector('[aria-labelledby=\"readSessionCleanup-label\"]'); if (!trigger) return false; trigger.click(); return true; })()");
      assert.equal(openedSelect, true, "cleanup select missing");
      await sleep(600);
      const optionTexts = await cdp.evalJs("[...document.querySelectorAll('[role=\"option\"]')].map((el) => el.innerText.trim())");
      const joined = optionTexts.join("|");
      const hasAllOptions = (joined.includes("立即移除") && joined.includes("离开当前文章后移除") && joined.includes("主动刷新或切换视图时移除")) || (joined.includes("Remove immediately") && joined.includes("Remove after leaving the article") && joined.includes("On manual refresh or view change"));
      assert.ok(hasAllOptions, "cleanup options missing: " + joined);
      await reload();
      return { hasDefault, hasAllOptions, options: optionTexts.length };
    });

    await check("R01/R02/R15 点击未读文章：保留位置、样式与计数更新并同步服务端", async () => {
      await clickFilter("unread");
      await waitCount(30);
      await waitCard(44);
      const before = await snapshot();
      assert.equal(before.ids[0], 44);
      assert.ok(!before.readIds.includes(44));
      await clickCard(44);
      await waitContent(44);
      await sleep(800);
      const after = await snapshot();
      assert.equal(after.ids[0], 44, "article moved out of its position");
      assert.ok(after.readIds.includes(44), "read style not applied in place");
      assert.equal(after.count, 29, "unread count did not decrease");
      assert.ok(after.content.includes("Article 44 body"), "article body missing");
      assert.equal(await entryStatus(44), "read", "server did not receive read state");
      return { firstCard: after.ids[0], count: after.count, server: "read" };
    });

    await check("R03 连续点击 B/C 后已读文章仍在列表且可重新打开", async () => {
      await clickCard(43);
      await waitContent(43);
      await waitCount(28);
      await clickCard(41);
      await waitContent(41);
      await waitCount(27);
      await sleep(600);
      const state = await snapshot();
      assert.equal(state.ids[0], 44);
      assert.ok(state.ids.includes(43) && state.ids.includes(41) && state.ids.includes(44));
      assert.ok(state.readIds.includes(44) && state.readIds.includes(43) && state.readIds.includes(41));
      await clickCard(44);
      await waitContent(44);
      await sleep(600);
      const reopened = await snapshot();
      assert.equal(reopened.path, "/article/44");
      assert.equal(reopened.count, 27);
      assert.equal(await entryStatus(43), "read");
      assert.equal(await entryStatus(41), "read");
      return { ids: reopened.ids.slice(0, 4), count: reopened.count };
    });

    await check("R04 手动标记未读/已读不改变条目顺序与计数", async () => {
      await pressKey("m");
      await waitCount(28);
      await sleep(500);
      const unread = await snapshot();
      assert.equal(unread.ids[0], 44);
      assert.ok(!unread.readIds.includes(44), "unread style not restored");
      await pressKey("m");
      await waitCount(27);
      await sleep(500);
      const read = await snapshot();
      assert.equal(read.ids[0], 44);
      assert.ok(read.readIds.includes(44), "read style not restored");
      assert.equal(await entryStatus(44), "read");
      return { count: read.count, firstCard: read.ids[0] };
    });

    await check("R05 滚动自动已读不即时移除列表项", async () => {
      await cdp.evalJs("(() => { const s = JSON.parse(localStorage.getItem('settings') || '{}'); s.markAsReadOnScroll = true; localStorage.setItem('settings', JSON.stringify(s)); return true; })()");
      await reload();
      await clickFilter("unread");
      await waitCount(27);
      await waitCard(40);
      await sleep(1000);
      const before = await snapshot();
      assert.equal(before.ids[0], 40);
      await cdp.evalJs("(async () => { const viewport = document.querySelector('.article-list-content [data-slot=\"scroll-area-viewport\"]'); if (!viewport) throw new Error('list viewport missing'); for (let i = 0; i < 6; i += 1) { viewport.scrollTop += 120; await new Promise((r) => setTimeout(r, 180)); } await new Promise((r) => setTimeout(r, 500)); return viewport.scrollTop; })()");
      await waitFor(cdp, "(() => { const h = document.querySelector('.article-list-header'); return h ? Number((h.innerText.match(/[0-9]+/) || [])[0]) < 27 : false; })()", 8000);
      await sleep(500);
      await scrollList(0);
      await sleep(800);
      const after = await snapshot();
      const count = after.count;
      await cdp.evalJs("(() => { const s = JSON.parse(localStorage.getItem('settings') || '{}'); s.markAsReadOnScroll = false; localStorage.setItem('settings', JSON.stringify(s)); return true; })()");
      await reload();
      assert.ok(count < 27, "scroll did not mark articles read");
      assert.equal(after.ids[0], 40, "scrolled-past article was removed from the session");
      assert.ok(after.readIds.includes(40), "scrolled-past article did not get read style: " + after.readIds.join(","));
      return { before: 27, after: count };
    });

    await check("R06 主动刷新清除已读项并保留当前正文", async () => {
      await clickFilter("unread");
      await waitFor(cdp, "(() => { const h = document.querySelector('.article-list-header'); return h ? Number((h.innerText.match(/[0-9]+/) || [])[0]) > 0 : false; })()");
      await sleep(600);
      const before = await snapshot();
      const currentId = before.ids[0];
      const countBefore = before.count;
      await clickCard(currentId);
      await waitContent(currentId);
      await waitCount(countBefore - 1);
      await sleep(600);
      const opened = await snapshot();
      assert.ok(opened.ids.includes(currentId), "clicked article left the session before refresh");
      await clickRefreshList();
      await waitCard(currentId, false);
      await waitCount(countBefore - 1);
      await sleep(700);
      const after = await snapshot();
      assert.ok(!after.ids.includes(currentId), "read article still listed after refresh");
      assert.equal(after.path, "/article/" + currentId);
      assert.ok(after.content.includes("Article " + currentId + " body"), "open article body was closed by refresh");
      return { currentId, countBefore, countAfter: after.count };
    });

    await check("R08 后台同步与其他设备的已读变化不移除会话条目", async () => {
      const before = await snapshot();
      const targetId = before.ids[0];
      const countBefore = before.count;
      await fetch(mock.origin + "/miniflux/v1/entries/" + targetId, {
        method: "PUT",
        headers: { "X-Auth-Token": MOCK_TOKEN, "content-type": "application/json" },
        body: JSON.stringify({ status: "read" }),
      });
      await triggerBackgroundSync();
      await waitCount(countBefore - 1);
      await sleep(800);
      const after = await snapshot();
      assert.equal(after.ids[0], targetId, "background read change removed or moved the entry");
      assert.ok(after.readIds.includes(targetId), "background read change did not update style");
      assert.equal(after.banner, null, "unexpected new-article hint");
      return { targetId, countBefore, countAfter: after.count };
    });

    await check("R09 后台新增文章不打断阅读并给出提示，点击提示后加入", async () => {
      const scrollTop = await scrollList(400);
      assert.ok(scrollTop > 100, "list was not scrollable: " + scrollTop);
      const before = await snapshot();
      const firstRendered = before.ids[0];
      const added = await (await fetch(mock.origin + "/__test/add-entry", { method: "POST" })).json();
      await triggerBackgroundSync();
      await waitFor(cdp, "[...document.querySelectorAll('button')].some((b) => /篇新文章|new article/i.test(b.innerText))", 25000);
      await sleep(600);
      const hinted = await snapshot();
      assert.ok(Math.abs(hinted.scrollTop - scrollTop) <= 3, "scroll position jumped: " + hinted.scrollTop + " vs " + scrollTop);
      assert.equal(hinted.ids[0], firstRendered, "visible top entry changed after background sync");
      assert.ok(!hinted.ids.includes(added.id), "new article was inserted into the session before refresh");
      assert.match(hinted.banner || "", /1/);
      const countBeforeHint = hinted.count;
      assert.equal(countBeforeHint, before.count + 1, "unread count did not include the new article");
      await cdp.evalJs("(() => { const button = [...document.querySelectorAll('button')].find((b) => /篇新文章|new article/i.test(b.innerText)); button.click(); return true; })()");
      await waitCard(added.id);
      await waitCount(before.count + 1);
      await sleep(600);
      const after = await snapshot();
      assert.equal(after.ids[0], added.id, "new article was not added at the top after refresh");
      assert.equal(after.banner, null);
      assert.ok(after.scrollTop <= 12, "list did not scroll to top: " + after.scrollTop);
      return { addedId: added.id, scrollTop, countAfter: after.count };
    });

    await check("R10 分页多页无漏项无重复（已读后继续翻页）", async () => {
      for (let i = 0; i < 10; i += 1) {
        await fetch(mock.origin + "/__test/add-entry", { method: "POST" });
      }
      const state = await serverState();
      const expected = unreadFromServer(state);
      assert.ok(expected.length > 32, "not enough unread entries for pagination: " + expected.length);
      await clickSidebarSync();
      await waitCount(expected.length);
      await waitCard(expected[0]);
      await sleep(600);
      const opened = await snapshot();
      assert.equal(opened.ids[0], expected[0]);
      for (let i = 0; i < 3; i += 1) {
        await clickCard(expected[i]);
        await waitContent(expected[i]);
        await waitCount(expected.length - 1 - i);
        await sleep(500);
      }
      const marked = await snapshot();
      assert.deepEqual(marked.ids.slice(0, 3), expected.slice(0, 3), "read entries moved after marking");
      const collected = await collectAllIds();
      assert.equal(new Set(collected).size, collected.length, "duplicate entries in paginated list");
      assert.deepEqual(collected, expected, "paginated session missed or reordered entries");
      return { expected: expected.length, collected: collected.length };
    });

    await check("R12 真实删除的条目从会话中清理", async () => {
      const collectedBefore = await collectAllIds();
      const lastId = collectedBefore[collectedBefore.length - 1];
      const countBefore = (await snapshot()).count;
      const deleteScript = "(async () => { const state = JSON.parse(localStorage.getItem('accounts:v1')); const active = state.accounts.find((a) => a.id === state.activeAccountId); const db = await new Promise((resolve, reject) => { const request = indexedDB.open(active.databaseName); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); await new Promise((resolve, reject) => { const tx = db.transaction('articles', 'readwrite'); tx.objectStore('articles').delete(" + lastId + "); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); }); db.close(); return true; })()";
      await cdp.evalJs(deleteScript);
      // Dexie only observes its own writes: open an already-read entry and toggle its star,
      // which is a real Dexie write to the articles table and re-runs the live queries.
      await clickCard(collectedBefore[0]);
      await waitContent(collectedBefore[0]);
      await sleep(500);
      await pressKey("s");
      await waitCount(countBefore - 1);
      await sleep(900);
      const collectedAfter = await collectAllIds();
      assert.ok(!collectedAfter.includes(lastId), "deleted entry still in session: " + lastId);
      assert.deepEqual(collectedAfter, collectedBefore.filter((id) => id !== lastId));
      return { deletedId: lastId, countAfter: countBefore - 1 };
    });

    await check("R16 全部文章与收藏视图原有行为", async () => {
      await clickFilter("all");
      await waitFor(cdp, "(document.querySelector('.article-list-header') || {}).innerText && (document.querySelector('.article-list-header').innerText.includes('全部') || document.querySelector('.article-list-header').innerText.includes('All'))", 8000);
      await sleep(1000);
      const all = await snapshot();
      const newest = all.ids[0];
      assert.ok(all.ids.length > 5, "all view list missing");
      const countBefore = all.count;
      await clickCard(newest);
      await waitContent(newest);
      await sleep(800);
      const afterReadClick = await snapshot();
      assert.ok(afterReadClick.ids.includes(newest), "all view removed an article after marking it read");
      assert.equal(afterReadClick.count, countBefore, "all view count changed when opening an already-read article");
      // Pick the newest really-unread entry from the mock state (starred read entries keep full opacity).
      const unreadId = unreadFromServer(await serverState())[0];
      assert.ok(unreadId, "no unread entry on the server");
      await clickCard(unreadId);
      await waitContent(unreadId);
      let afterUnreadClick = null;
      for (let i = 0; i < 25; i += 1) {
        await sleep(400);
        afterUnreadClick = await snapshot();
        if (afterUnreadClick.count === countBefore - 1) break;
      }
      assert.equal(afterUnreadClick.count, countBefore - 1, "all view unread count did not change: " + JSON.stringify({ unreadId, countBefore, count: afterUnreadClick.count, header: afterUnreadClick.header, readIds: afterUnreadClick.readIds, path: afterUnreadClick.path }));
      assert.ok(afterUnreadClick.ids.includes(unreadId), "all view removed an entry after marking it read");
      await sleep(600);
      await pressKey("s");
      await sleep(900);
      await clickFilter("starred");
      await waitCard(unreadId);
      await sleep(500);
      await pressKey("s");
      await waitCard(unreadId, false);
      await sleep(400);
      return { newest, unreadId, allKept: true, starredRemovedOnUnstar: true };
    });

    await check("R07/R14 快速切换订阅源与过滤不混入旧会话数据", async () => {
      await clickFilter("unread");
      await sleep(1500);
      await cdp.evalJs("(() => { const link = document.querySelector('a[href=\"/category/1\"]'); if (!link) throw new Error('category 1 link missing'); link.click(); return true; })()");
      await cdp.evalJs("(() => { const link = document.querySelector('a[href=\"/category/2\"]'); if (!link) throw new Error('category 2 link missing'); link.click(); return true; })()");
      await clickFilter("unread");
      await sleep(2400);
      const state = await serverState();
      const expected = state.entries
        .filter((entry) => entry.feed_id === 102 && entry.status === "unread")
        .sort((a, b) => (a.published_at === b.published_at ? b.id - a.id : a.published_at < b.published_at ? 1 : -1))
        .map((entry) => entry.id);
      const after = await snapshot();
      assert.equal(after.path, "/category/2");
      assert.ok(after.header.includes("News"));
      assert.ok(after.ids.every((id) => id >= 31 && id <= 45), "old scope entries leaked: " + after.ids.join(","));
      assert.deepEqual(after.ids, expected.slice(0, after.ids.length));
      assert.equal(after.count, expected.length);
      const collected = await collectAllIds();
      assert.deepEqual(collected, expected);
      // Expand the category and open its feed link; the list must rebuild for the feed scope.
      await cdp.evalJs("(() => { const link = document.querySelector('a[href=\"/category/2\"]'); const item = link && link.closest('li'); const trigger = item && item.querySelector('button'); if (!trigger) throw new Error('category expand trigger missing'); trigger.click(); return true; })()");
      await sleep(500);
      await cdp.evalJs("(() => { const link = document.querySelector('a[href=\"/feed/102\"]'); if (!link) throw new Error('feed 102 link missing'); link.click(); return true; })()");
      await sleep(1500);
      const feedScope = await snapshot();
      assert.equal(feedScope.path, "/feed/102");
      assert.ok(feedScope.header.includes("Second Test Feed"));
      assert.deepEqual(feedScope.ids, expected.slice(0, feedScope.ids.length));
      await cdp.evalJs("(() => { const link = document.querySelector('a[href=\"/\"]'); if (!link) throw new Error('home link missing'); link.click(); return true; })()");
      await clickFilter("unread");
      await sleep(1800);
      const home = await snapshot();
      assert.equal(home.path, "/");
      assert.ok(home.count > expected.length, "global scope did not rebuild after switching");
      return { feed102Unread: expected.length, ids: after.ids.slice(0, 4) };
    });

    await check("R18 清理时机切换为立即移除并跨重启持久化", async () => {
      await cdp.evalJs("(() => { const s = JSON.parse(localStorage.getItem('settings') || '{}'); s.readSessionCleanup = 'immediate'; localStorage.setItem('settings', JSON.stringify(s)); return true; })()");
      await reload();
      const stored = await cdp.evalJs("JSON.parse(localStorage.getItem('settings') || '{}').readSessionCleanup");
      assert.equal(stored, "immediate");
      await clickFilter("unread");
      await sleep(1400);
      const before = await snapshot();
      const firstId = before.ids[0];
      const countBefore = before.count;
      await clickCard(firstId);
      try {
        await waitContent(firstId);
      } catch (error) {
        const diag = await snapshot();
        throw new Error(error.message + " DIAG " + JSON.stringify({ firstId, path: diag.path, ids: diag.ids.slice(0, 6), count: diag.count, content: diag.content.slice(0, 80) }));
      }
      await waitCard(firstId, false);
      await waitCount(countBefore - 1);
      await sleep(600);
      const after = await snapshot();
      assert.ok(!after.ids.includes(firstId), "immediate mode kept the read entry");
      assert.equal(after.path, "/article/" + firstId);
      assert.ok(after.content.trim().length > 0, "body closed in immediate mode: path=" + after.path + " content=" + after.content.slice(0, 160).replace(/[\r\n]+/g, " | "));
      return { firstId, countBefore, countAfter: after.count };
    });

    console.log("SUITE_DONE");
  } finally {
    if (cdp) {
      try { cdp.ws.close(); } catch {}
    }
    if (app) await closeGracefully(app);
    await mock.close().catch(() => {});
    fs.writeFileSync(path.join(SUITE, "report.json"), JSON.stringify({ exe: sourceExe, suite: SUITE, results }, null, 2));
  }
  const failed = results.filter((item) => item.status === "fail");
  console.log("RESULT pass=" + (results.length - failed.length) + " fail=" + failed.length);
  console.log("REPORT", path.join(SUITE, "report.json"));
  if (failed.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error("E2E fatal:", error);
  fs.writeFileSync(path.join(SUITE, "report.json"), JSON.stringify({ exe: sourceExe, suite: SUITE, results, fatal: String(error && error.stack ? error.stack : error) }, null, 2));
  process.exitCode = 1;
});
