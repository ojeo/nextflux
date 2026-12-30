import Dexie, { liveQuery } from "dexie";
import {
  DATASET_SEED,
  SCHEMA_V12,
  generateDataset,
} from "./dataset.js";

const APP_DB_NAME = "minifluxReader:anonymous";

// ---------------------------------------------------------------------------
// Observable IndexedDB instrumentation (test environment only). It counts
// cursor positions and get/getAll records returned to Dexie; it is a proxy
// for records examined, not an internal engine counter.
// ---------------------------------------------------------------------------
const telemetry = {
  active: false,
  cursorSteps: 0,
  keyCursorSteps: 0,
  getCalls: 0,
  getRecords: 0,
  getAllCalls: 0,
  getAllRecords: 0,
};
let telemetryInstalled = false;
function installTelemetry() {
  if (telemetryInstalled) return;
  telemetryInstalled = true;
  const wrapCursor = (proto, method, counter) => {
    const original = proto[method];
    if (typeof original !== "function") return;
    proto[method] = function (...args) {
      const request = original.apply(this, args);
      request.addEventListener("success", () => {
        if (telemetry.active && request.result) telemetry[counter] += 1;
      });
      return request;
    };
  };
  wrapCursor(IDBIndex.prototype, "openCursor", "cursorSteps");
  wrapCursor(IDBObjectStore.prototype, "openCursor", "cursorSteps");
  wrapCursor(IDBIndex.prototype, "openKeyCursor", "keyCursorSteps");
  wrapCursor(IDBObjectStore.prototype, "openKeyCursor", "keyCursorSteps");
  const wrapGet = (proto, method) => {
    const original = proto[method];
    if (typeof original !== "function") return;
    proto[method] = function (...args) {
      if (telemetry.active) telemetry.getCalls += 1;
      const request = original.apply(this, args);
      request.addEventListener("success", () => {
        if (!telemetry.active) return;
        if (request.result !== undefined) telemetry.getRecords += 1;
      });
      return request;
    };
  };
  wrapGet(IDBObjectStore.prototype, "get");
  wrapGet(IDBIndex.prototype, "get");
  const wrapGetAll = (proto, method) => {
    const original = proto[method];
    if (typeof original !== "function") return;
    proto[method] = function (...args) {
      if (telemetry.active) telemetry.getAllCalls += 1;
      const request = original.apply(this, args);
      request.addEventListener("success", () => {
        if (!telemetry.active) return;
        const result = request.result;
        if (Array.isArray(result)) telemetry.getAllRecords += result.length;
        else if (result !== undefined) telemetry.getAllRecords += 1;
      });
      return request;
    };
  };
  wrapGetAll(IDBObjectStore.prototype, "getAll");
  wrapGetAll(IDBIndex.prototype, "getAll");
  wrapGetAll(IDBObjectStore.prototype, "getAllKeys");
  wrapGetAll(IDBIndex.prototype, "getAllKeys");
}
function startTelemetry() {
  installTelemetry();
  for (const key of Object.keys(telemetry)) {
    if (key !== "active") telemetry[key] = 0;
  }
  telemetry.active = true;
}
function stopTelemetry() {
  telemetry.active = false;
  return { ...telemetry };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (value) => Math.round(value * 100) / 100;
function quantile(sorted, p) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return round(sorted[0]);
  const position = (sorted.length - 1) * p;
  const base = Math.floor(position);
  const rest = position - base;
  const value = sorted[base] + (sorted[base + 1] - sorted[base]) * rest;
  return round(value);
}
function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    n: sorted.length,
    p50: quantile(sorted, 0.5),
    p95: quantile(sorted, 0.95),
    min: sorted.length ? round(sorted[0]) : null,
    max: sorted.length ? round(sorted[sorted.length - 1]) : null,
    mean: sorted.length ? round(sum / sorted.length) : null,
  };
}

let app = null;
async function loadApp() {
  if (app) return app;
  const [dbMod, storageMod, serviceMod] = await Promise.all([
    import("@/db/database.js"),
    import("@/db/storage.js"),
    import("@/services/articleService.js"),
  ]);
  app = {
    db: dbMod.db,
    storage: storageMod,
    service: serviceMod,
  };
  return app;
}

function deleteDatabase(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => resolve();
  });
}
async function closeAndDelete() {
  if (app?.db) {
    try {
      app.db.close();
    } catch {
      /* already closed */
    }
    await deleteDatabase(APP_DB_NAME);
  } else {
    await deleteDatabase(APP_DB_NAME);
  }
}

async function seedLegacy(dataset) {
  const legacy = new Dexie(APP_DB_NAME);
  legacy.version(12).stores(SCHEMA_V12);
  await legacy.open();
  await legacy.feeds.bulkPut(dataset.feeds);
  await legacy.categories.bulkPut(dataset.categories);
  const chunkSize = 2000;
  for (let offset = 0; offset < dataset.articles.length; offset += chunkSize) {
    await legacy.articles.bulkPut(
      dataset.articles.slice(offset, offset + chunkSize),
    );
  }
  legacy.close();
}

function makeScenarios() {
  return [
    {
      id: "feed_sparse_unread_desc",
      source: { type: "feed", id: 3 },
      filter: "unread",
      sortField: "published_at",
      sortDirection: "desc",
    },
    {
      id: "feed_one_all_desc",
      source: { type: "feed", id: 2 },
      filter: "all",
      sortField: "published_at",
      sortDirection: "desc",
    },
    {
      id: "feed_30_all_asc",
      source: { type: "feed", id: 3 },
      filter: "all",
      sortField: "published_at",
      sortDirection: "asc",
    },
    {
      id: "feed_50_unread_asc",
      source: { type: "feed", id: 4 },
      filter: "unread",
      sortField: "published_at",
      sortDirection: "asc",
    },
    {
      id: "feed_large_unread_desc",
      source: { type: "feed", id: 8 },
      filter: "unread",
      sortField: "published_at",
      sortDirection: "desc",
    },
    {
      id: "feed_large_all_created_asc",
      source: { type: "feed", id: 8 },
      filter: "all",
      sortField: "created_at",
      sortDirection: "asc",
    },
    {
      id: "category_small_unread_desc",
      source: { type: "category", id: 1 },
      filter: "unread",
      sortField: "published_at",
      sortDirection: "desc",
    },
    {
      id: "category_small_starred_desc",
      source: { type: "category", id: 1 },
      filter: "starred",
      sortField: "published_at",
      sortDirection: "desc",
    },
    {
      id: "category_many_all_desc",
      source: { type: "category", id: 3 },
      filter: "all",
      sortField: "published_at",
      sortDirection: "desc",
    },
    {
      id: "category_many_unread_created_desc",
      source: { type: "category", id: 3 },
      filter: "unread",
      sortField: "created_at",
      sortDirection: "desc",
    },
    {
      id: "global_all_desc",
      source: { type: "all", id: null },
      filter: "all",
      sortField: "published_at",
      sortDirection: "desc",
    },
    {
      id: "global_unread_desc",
      source: { type: "all", id: null },
      filter: "unread",
      sortField: "published_at",
      sortDirection: "desc",
    },
    {
      id: "global_starred_desc",
      source: { type: "all", id: null },
      filter: "starred",
      sortField: "published_at",
      sortDirection: "desc",
    },
    {
      id: "feed_empty_all_desc",
      source: { type: "feed", id: 1 },
      filter: "all",
      sortField: "published_at",
      sortDirection: "desc",
    },
    {
      id: "global_unread_pagination_300",
      source: { type: "all", id: null },
      filter: "unread",
      sortField: "published_at",
      sortDirection: "desc",
      paginate: 10,
    },
  ];
}

function pageRequest(scenario, cursor) {
  return {
    sourceId: scenario.source.id,
    type: scenario.source.type,
    filter: scenario.filter,
    settings: {
      sortDirection: scenario.sortDirection,
      sortField: scenario.sortField,
      showHiddenFeeds: false,
    },
    cursor,
    pageSize: 30,
  };
}

async function runScenario(scenario, reps) {
  const { service, db } = await loadApp();
  const request = pageRequest(scenario, null);
  // Cold connection: first query after reopening the database.
  db.close();
  await db.open();
  const coldStart = performance.now();
  const coldResult = await service.loadArticlePage(request);
  const coldMs = performance.now() - coldStart;

  if (scenario.paginate) {
    const runPagination = async () => {
      let cursor = null;
      const ids = [];
      const pageTimes = [];
      for (let page = 0; page < scenario.paginate; page += 1) {
        const start = performance.now();
        const result = await service.loadArticlePage(
          pageRequest(scenario, cursor),
        );
        pageTimes.push(performance.now() - start);
        ids.push(...result.articles.map((article) => article.id));
        cursor = result.cursor;
        if (!result.isMore) break;
      }
      return { ids, pageTimes };
    };
    const coldRun = await runPagination();
    for (let i = 0; i < 3; i += 1) await runPagination();
    const samples = [];
    let digest = null;
    for (let i = 0; i < reps; i += 1) {
      const start = performance.now();
      const run = await runPagination();
      samples.push(performance.now() - start);
      if (!digest) {
        digest = {
          count: run.ids.length,
          unique: new Set(run.ids).size,
          firstId: run.ids[0] ?? null,
          lastId: run.ids.at(-1) ?? null,
        };
      }
    }
    startTelemetry();
    const telemetryRun = await runPagination();
    const telemetryResult = stopTelemetry();
    return {
      id: scenario.id,
      paginate: scenario.paginate,
      cold: { ms: round(coldMs), pagesMs: coldRun.pageTimes.map(round) },
      warmup: 3,
      samples: samples.map(round),
      stats: summarize(samples),
      digest,
      telemetry: telemetryResult,
      telemetryPages: telemetryRun.pageTimes.length,
    };
  }

  const digestOf = (result) => ({
    count: result.articles.length,
    isMore: result.isMore,
    firstIds: result.articles.slice(0, 5).map((article) => article.id),
    lastId: result.articles.at(-1)?.id ?? null,
  });
  const coldDigest = digestOf(coldResult);
  for (let i = 0; i < 3; i += 1) await service.loadArticlePage(request);
  const samples = [];
  let digest = coldDigest;
  for (let i = 0; i < reps; i += 1) {
    const start = performance.now();
    const result = await service.loadArticlePage(request);
    samples.push(performance.now() - start);
    if (i === 0) digest = digestOf(result);
  }
  startTelemetry();
  await service.loadArticlePage(request);
  const telemetryResult = stopTelemetry();
  return {
    id: scenario.id,
    cold: { ms: round(coldMs), ...coldDigest },
    warmup: 3,
    samples: samples.map(round),
    stats: summarize(samples),
    digest,
    telemetry: telemetryResult,
  };
}

async function runWriteBenchmark(dataset, reps) {
  const { storage, db } = await loadApp();
  const baseId = dataset.size + 10000;
  const batchSize = 200;
  const samples = [];
  const makeArticle = (id) => ({
    id,
    feedId: 11 + (id % 100),
    title: "基准写入文章 " + id,
    author: "",
    url: "https://example.test/write/" + id,
    content: "<p>写入吞吐测试正文 " + id + " 中文内容</p>",
    status: id % 5 === 0 ? "unread" : "read",
    starred: id % 37 === 0 ? 1 : 0,
    published_at: new Date(Date.UTC(2026, 9, 2, 0, 0, id % 86400)).toISOString(),
    created_at: new Date(Date.UTC(2026, 9, 2, 0, 0, id % 86400)).toISOString(),
    reading_time: 1,
    enclosures: [],
  });
  for (let i = 0; i < 2; i += 1) {
    const batch = Array.from({ length: batchSize }, (_, j) =>
      makeArticle(baseId + i * batchSize + j),
    );
    await storage.mergeArticles(batch);
  }
  for (let batchIndex = 0; batchIndex < reps; batchIndex += 1) {
    const batch = Array.from({ length: batchSize }, (_, j) =>
      makeArticle(baseId + 1000 + batchIndex * batchSize + j),
    );
    const start = performance.now();
    await storage.mergeArticles(batch);
    samples.push(performance.now() - start);
  }
  // Status update throughput on existing records.
  const updateSamples = [];
  for (let batchIndex = 0; batchIndex < reps; batchIndex += 1) {
    const ids = [];
    for (let j = 0; j < batchSize; j += 1) {
      ids.push(1 + ((batchIndex * batchSize + j) % dataset.size));
    }
    const start = performance.now();
    await storage.updateArticleStatuses(ids, batchIndex % 2 === 0 ? "read" : "unread");
    updateSamples.push(performance.now() - start);
  }
  return {
    batchSize,
    insert: { samples: samples.map(round), stats: summarize(samples) },
    statusUpdate: {
      samples: updateSamples.map(round),
      stats: summarize(updateSamples),
    },
    articleCount: await db.articles.count(),
  };
}

async function measureLiveQueryReruns() {
  const { db, service } = await loadApp();
  const request = pageRequest(
    {
      source: { type: "feed", id: 3 },
      filter: "unread",
      sortField: "published_at",
      sortDirection: "desc",
    },
    null,
  );
  let runs = 0;
  const observable = liveQuery(async () => {
    runs += 1;
    return service.loadArticlePage(request);
  });
  const subscription = observable.subscribe({ next: () => {}, error: () => {} });
  const waitForRuns = async (minimum, timeout = 2000) => {
    const start = performance.now();
    while (runs < minimum && performance.now() - start < timeout) await sleep(10);
  };
  await waitForRuns(1);
  await sleep(150);
  const baseRuns = runs;
  const other = await db.articles.where("feedId").equals(9).first();
  await db.articles.update(other.id, {
    status: other.status === "unread" ? "read" : "unread",
  });
  await sleep(400);
  const afterOther = runs - baseRuns;
  const scoped = await db.articles.where("feedId").equals(3).first();
  await db.articles.update(scoped.id, { status: "read" });
  await sleep(400);
  const afterScoped = runs - baseRuns - afterOther;
  subscription.unsubscribe();
  return {
    initialRuns: baseRuns,
    rerunsAfterOtherFeedUpdate: afterOther,
    rerunsAfterScopedUpdate: afterScoped,
  };
}

async function runAll(options = {}) {
  const size = options.size ?? 1000;
  const seed = options.seed ?? DATASET_SEED;
  const reps = options.reps ?? 30;
  localStorage.clear();
  const longTasks = [];
  if (typeof PerformanceObserver !== "undefined") {
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          longTasks.push({ startTime: round(entry.startTime), duration: round(entry.duration) });
        }
      });
      observer.observe({ entryTypes: ["longtask"] });
      window.__benchLongTaskObserver = observer;
    } catch {
      /* longtask not supported in this browser */
    }
  }
  await closeAndDelete();
  const dataset = generateDataset(size, { seed });
  const seedStart = performance.now();
  await seedLegacy(dataset);
  const seedMs = performance.now() - seedStart;

  const openStart = performance.now();
  const { db } = await loadApp();
  await db.open();
  const openMs = performance.now() - openStart;
  let migrationMeta = null;
  try {
    migrationMeta = await db.table("meta").get("migration:v13");
  } catch {
    migrationMeta = null;
  }
  const articleCount = await db.articles.count();
  // Measure a second key-only scan on the already-open v13 database. Comparing
  // this with migration duration separates upgrade/index-build cost from scan cost.
  let rescanMs = null;
  let rescanMeta = null;
  try {
    const { backfillArticleDates } = await import("@/db/migrations/articleDateBackfill.js");
    const idb = db.backendDB();
    const rawTx = idb.transaction("articles", "readonly");
    const rescanStart = performance.now();
    rescanMeta = await backfillArticleDates(db.articles, { idbtrans: rawTx });
    rescanMs = round(performance.now() - rescanStart);
  } catch (error) {
    rescanMeta = { error: String(error?.message || error) };
  }
  const diskBefore = await navigator.storage.estimate();

  const scenarios = [];
  const scenarioList = makeScenarios();
  for (const scenario of scenarioList) {
    const result = await runScenario(scenario, reps);
    scenarios.push(result);
  }
  const liveQueryReruns = await measureLiveQueryReruns();
  const diskAfterReads = await navigator.storage.estimate();
  const writes = await runWriteBenchmark(dataset, reps);
  const diskAfterWrites = await navigator.storage.estimate();
  window.__benchLongTaskObserver?.disconnect();
  const memory = performance.memory
    ? {
        usedJSHeapSize: performance.memory.usedJSHeapSize,
        totalJSHeapSize: performance.memory.totalJSHeapSize,
        jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
      }
    : null;
  // Close the app DB so the next size can delete and recreate the isolated DB.
  try {
    db.close();
  } catch {
    /* ignore */
  }
  return {
    size,
    seed,
    reps,
    dataset: {
      params: dataset.params,
      stats: dataset.stats,
      anomalies: dataset.anomalies,
      articleCount,
    },
    seedMs: round(seedMs),
    open: { ms: round(openMs), migrationMeta, rescanMs, rescanMeta },
    disk: {
      before: diskBefore.usage ?? null,
      afterReads: diskAfterReads.usage ?? null,
      afterWrites: diskAfterWrites.usage ?? null,
      quota: diskBefore.quota ?? null,
    },
    scenarios,
    liveQueryReruns,
    writes,
    memory,
    longTasks: { count: longTasks.length, maxDuration: longTasks.length ? Math.max(...longTasks.map((task) => task.duration)) : 0, samples: longTasks.slice(0, 200) },
  };
}

// Correctness verification is executed in the same real-IndexedDB page.
// It seeds small datasets with the current application mapper and compares
// every scope/filter/sort/direction and pagination window against a naive
// in-memory reference implementation.
async function verifyAgainstReference() {
  const { db, storage } = await loadApp();
  const { mapEntryToArticle } = await import("@/domain/articles/mapEntryToArticle.js");
  const { withNormalizedArticleDates } = await import("@/domain/articles/articleDates.js");
  const { getArticleFeedIds } = await import("@/domain/articles/articleScope.js");
  const { makeArticleCursor, isArticleAfterCursor } = await import(
    "@/domain/articles/readingSession.js"
  );
  const failures = [];
  const checks = [];
  let checksRun = 0;
  const assert = (condition, message) => {
    checksRun += 1;
    if (!condition) failures.push(message);
  };
  const reset = async () => {
    await closeAndDelete();
    await loadApp();
    await db.open();
  };
  // --- Small deterministic edge dataset ---
  await reset();
  const feeds = [
    { id: 1, title: "empty", url: "", hide_globally: false, categoryId: 1 },
    { id: 2, title: "one", url: "", hide_globally: false, categoryId: 1 },
    { id: 3, title: "29", url: "", hide_globally: false, categoryId: 1 },
    { id: 4, title: "30", url: "", hide_globally: false, categoryId: 2 },
    { id: 5, title: "31", url: "", hide_globally: false, categoryId: 2 },
    { id: 6, title: "60", url: "", hide_globally: false, categoryId: 2 },
    { id: 7, title: "hidden", url: "", hide_globally: true, categoryId: 2 },
    { id: 8, title: "ties", url: "", hide_globally: false, categoryId: 3 },
    { id: 9, title: "mixed", url: "", hide_globally: false, categoryId: 3 },
  ];
  await db.feeds.bulkPut(feeds);
  const articles = [];
  let nextId = 1;
  const counts = { 2: 1, 3: 29, 4: 30, 5: 31, 6: 60, 7: 15, 8: 40, 9: 20 };
  for (const [feedIdKey, count] of Object.entries(counts)) {
    const feedId = Number(feedIdKey);
    for (let i = 0; i < count; i += 1) {
      const id = nextId;
      nextId += 1;
      const sharedTime = new Date(Date.UTC(2026, 0, 1, 0, 0, Math.floor(i / 3))).toISOString();
      const raw = {
        id,
        feed: { id: feedId },
        title: "标题 " + id,
        author: "",
        url: "https://example.test/" + id,
        content: "<p>正文 " + id + " 中文</p>",
        status: feedId === 8 ? (i % 2 === 0 ? "unread" : "read") : (i % 4 === 0 ? "read" : "unread"),
        starred: i % 7 === 0,
        published_at: sharedTime,
        created_at: new Date(Date.UTC(2026, 0, 1, 1, 0, Math.floor(i / 5))).toISOString(),
        reading_time: 1,
        enclosures: [],
      };
      articles.push(mapEntryToArticle(raw));
    }
  }
  // Mixed formats / missing values on feed 9.
  articles.push(
    withNormalizedArticleDates({
      ...articles[articles.length - 1],
      id: nextId,
      feedId: 9,
      published_at: undefined,
      created_at: "invalid-date",
      status: "unread",
      starred: 1,
    }),
  );
  nextId += 1;
  articles.push(
    withNormalizedArticleDates({
      ...articles[articles.length - 1],
      id: nextId,
      feedId: 9,
      published_at: "2026-01-01T08:00:00+08:00",
      created_at: "2025-12-31T23:30:00-05:00",
      status: "unread",
      starred: 0,
    }),
  );
  await db.articles.bulkPut(articles);
  let allArticles = await db.articles.toArray();
  const storedFeeds = await db.feeds.toArray();
  const reference = (feedIds, filter, cursor, limit, direction, field) => {
    const feedSet = new Set(feedIds);
    return allArticles
      .filter(
        (article) =>
          feedSet.has(article.feedId) &&
          article.status !== "removed" &&
          (filter !== "unread" || article.status === "unread") &&
          (filter !== "starred" || article.starred === 1) &&
          isArticleAfterCursor(article, cursor, direction, field),
      )
      .sort((left, right) => {
        const directionSign = direction === "asc" ? 1 : -1;
        if (left[field] === right[field]) return (left.id - right.id) * directionSign;
        return (left[field] < right[field] ? -1 : 1) * directionSign;
      })
      .slice(0, limit);
  };
  const scopes = [
    { type: "feed", id: "1" },
    { type: "feed", id: "2" },
    { type: "feed", id: "3" },
    { type: "feed", id: "4" },
    { type: "feed", id: "5" },
    { type: "feed", id: "6" },
    { type: "feed", id: "8" },
    { type: "feed", id: "9" },
    { type: "category", id: "1" },
    { type: "category", id: "2" },
    { type: "category", id: "3" },
    { type: "all", id: null },
  ];
  for (const scope of scopes) {
    const feedIds = getArticleFeedIds(storedFeeds, {
      type: scope.type,
      id: scope.id,
      showHiddenFeeds: false,
    });
    for (const filter of ["all", "unread", "starred"]) {
      for (const field of ["published_at", "created_at"]) {
        for (const direction of ["desc", "asc"]) {
          for (const limit of [1, 29, 30, 31]) {
            const expected = reference(feedIds, filter, null, limit, direction, field);
            const actual = await storage.getArticlesByCursor(
              feedIds,
              filter,
              null,
              limit,
              direction,
              field,
            );
            const label = [scope.type, scope.id, filter, field, direction, limit].join("/");
            assert(
              JSON.stringify(actual.map((a) => a.id)) === JSON.stringify(expected.map((a) => a.id)),
              "page mismatch " + label + " expected=" + expected.map((a) => a.id) + " actual=" + actual.map((a) => a.id),
            );
            // Follow cursor pagination to the end and check duplicate/skip.
            const collected = [];
            let cursor = null;
            for (let guard = 0; guard < 2000; guard += 1) {
              const rows = await storage.getArticlesByCursor(
                feedIds,
                filter,
                cursor,
                limit,
                direction,
                field,
              );
              if (!rows.length) break;
              collected.push(...rows.map((row) => row.id));
              cursor = makeArticleCursor(rows.at(-1), field);
              if (rows.length < limit) break;
            }
            const expectedAll = reference(feedIds, filter, null, 100000, direction, field);
            assert(
              JSON.stringify(collected) === JSON.stringify(expectedAll.map((a) => a.id)),
              "pagination mismatch " + label + " collected=" + collected.length + " expected=" + expectedAll.length,
            );
          }
        }
      }
    }
  }
  // Cursor stability when a page is read (status changes shrink unread set).
  const feedIds3 = [5];
  const firstPage = await storage.getArticlesByCursor(
    feedIds3,
    "unread",
    null,
    10,
    "desc",
    "published_at",
  );
  const cursor = makeArticleCursor(firstPage.at(-1), "published_at");
  await storage.updateArticleStatuses(
    firstPage.slice(0, 5).map((article) => article.id),
    "read",
  );
  allArticles = await db.articles.toArray();
  const secondPage = await storage.getArticlesByCursor(
    feedIds3,
    "unread",
    cursor,
    10,
    "desc",
    "published_at",
  );
  const expectedSecond = reference(
    feedIds3,
    "unread",
    cursor,
    10,
    "desc",
    "published_at",
  ).map((a) => a.id);
  assert(
    JSON.stringify(secondPage.map((a) => a.id)) === JSON.stringify(expectedSecond),
    "cursor after status change mismatch",
  );
  assert(
    !secondPage.some((article) => firstPage.some((first) => first.id === article.id)),
    "cursor page duplicated ids",
  );
  // getArticlesByPage compatibility.
  const legacy = await storage.getArticlesByPage(feedIds3, "all", 2, 10, "desc", "published_at");
  const expectedLegacy = reference(feedIds3, "all", null, 100000, "desc", "published_at").slice(10, 20);
  assert(
    JSON.stringify(legacy.map((a) => a.id)) === JSON.stringify(expectedLegacy.map((a) => a.id)),
    "getArticlesByPage offset mismatch",
  );
  // Counts.
  for (const filter of ["all", "unread", "starred"]) {
    const expectedCount = reference([5, 6], filter, null, 100000, "desc", "published_at").length;
    const actualCount = await storage.getArticlesCount([5, 6], filter);
    assert(actualCount === expectedCount, "count mismatch " + filter + " " + actualCount + " vs " + expectedCount);
  }
  // getUnreadCount / getStarredCount
  assert(
    (await storage.getUnreadCount(5)) === allArticles.filter((a) => a.feedId === 5 && a.status === "unread").length,
    "unread count mismatch",
  );
  assert(
    (await storage.getStarredCount(5)) === allArticles.filter((a) => a.feedId === 5 && a.starred === 1 && a.status !== "removed").length,
    "starred count mismatch",
  );
  checks.push({ name: "repository-reference", run: checksRun, failures: failures.length });
  await closeAndDelete();
  return { checksRun, failures, checks };
}

// Database upgrade verification: seed a genuine v12 database with legacy
// dates and verify that opening the application database upgrades to v13
// without losing records, metadata, account separation or content.
async function verifyMigration() {
  const failures = [];
  let checksRun = 0;
  const assert = (condition, message) => {
    checksRun += 1;
    if (!condition) failures.push(message);
  };
  await closeAndDelete();
  localStorage.clear();
  const legacy = new Dexie(APP_DB_NAME);
  legacy.version(12).stores(SCHEMA_V12);
  await legacy.open();
  const base = Date.UTC(2026, 5, 1, 0, 0, 0);
  const legacyArticles = [];
  for (let id = 1; id <= 500; id += 1) {
    legacyArticles.push({
      id,
      feedId: (id % 5) + 1,
      title: "旧缓存 " + id,
      author: "",
      url: "https://example.test/legacy/" + id,
      content: "<p>不能丢失的正文 " + id + "</p>" + "x".repeat(id % 50),
      status: id % 3 === 0 ? "read" : "unread",
      starred: id % 11 === 0 ? 1 : 0,
      published_at: id % 10 === 0 ? undefined : id % 7 === 0 ? "2026-06-01T08:00:00+08:00" : new Date(base + id * 1000).toISOString(),
      created_at: id % 17 === 0 ? null : new Date(base + id * 2000).toISOString(),
      reading_time: 1,
      enclosures: [],
    });
  }
  await legacy.articles.bulkPut(legacyArticles);
  await legacy.feeds.bulkPut([{ id: 1, title: "a", url: "", hide_globally: false }]);
  await legacy.categories.bulkPut([{ id: 1, title: "c", hide_globally: false }]);
  legacy.close();
  const { db, storage } = await loadApp();
  await db.open();
  const stored = await db.articles.toArray();
  assert(stored.length === legacyArticles.length, "migration count " + stored.length);
  const byId = new Map(legacyArticles.map((a) => [a.id, a]));
  for (const record of stored) {
    const before = byId.get(record.id);
    assert(Boolean(before), "migration lost id " + record.id);
    if (!before) continue;
    assert(record.content === before.content, "migration changed content " + record.id);
    assert(record.status === before.status, "migration changed status " + record.id);
    assert(record.starred === before.starred, "migration changed starred " + record.id);
    assert(typeof record.published_at === "string", "published_at still missing " + record.id);
    assert(typeof record.created_at === "string", "created_at still missing " + record.id);
    assert(!Number.isNaN(Date.parse(record.published_at)), "published_at invalid " + record.id);
  }
  const meta = await db.table("meta").get("migration:v13");
  assert(Boolean(meta), "migration metadata missing");
  assert(meta && meta.articles === legacyArticles.length, "migration metadata count");
  // New v13 indexes exist and serve queries.
  const rows = await storage.getArticlesByCursor([1], "unread", null, 30, "desc", "published_at");
  assert(rows.length > 0, "migration query empty");
  db.close();
  return { checksRun, failures };
}

// Verifies Dexie liveQuery observability for the split ArticleList queries:
// bulkGet(loadedIds) and a scoped compound-index range.
async function verifyLiveQueryScoping() {
  const { db, storage } = await loadApp();
  const failures = [];
  let checksRun = 0;
  const assert = (condition, message) => { checksRun += 1; if (!condition) failures.push(message); };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await closeAndDelete();
  localStorage.clear();
  await loadApp();
  await db.open();
  await db.feeds.bulkPut([
    { id: 1, title: "a", url: "", hide_globally: false, categoryId: 1 },
    { id: 2, title: "b", url: "", hide_globally: false, categoryId: 1 },
  ]);
  const rows = [];
  for (let id = 1; id <= 10; id += 1) {
    rows.push({
      id,
      feedId: id <= 5 ? 1 : 2,
      title: "t" + id,
      author: "",
      url: "https://example.test/" + id,
      content: "<p>c</p>",
      status: id === 4 || id === 5 ? "read" : "unread",
      starred: 0,
      published_at: new Date(Date.UTC(2026, 0, 1, 0, 0, id)).toISOString(),
      created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, id)).toISOString(),
      reading_time: 1,
      enclosures: [],
    });
  }
  await db.articles.bulkPut(rows);
  const loadedIds = [1, 2, 3];
  let loadedRuns = 0;
  let scopeRuns = 0;
  const loadedObservable = liveQuery(async () => { loadedRuns += 1; return db.articles.bulkGet(loadedIds); });
  const scopeObservable = liveQuery(async () => { scopeRuns += 1; return storage.getArticlesByCursor([1], "unread", null, 30, "desc", "published_at"); });
  const subA = loadedObservable.subscribe({ next: () => {}, error: () => {} });
  const subB = scopeObservable.subscribe({ next: () => {}, error: () => {} });
  await sleep(200);
  const baseLoaded = loadedRuns;
  const baseScope = scopeRuns;
  // 1) Write a record outside both observed sets.
  await db.articles.update(8, { title: "other" });
  await sleep(300);
  assert(loadedRuns - baseLoaded === 0, "loaded bulkGet reran for unrelated article: " + (loadedRuns - baseLoaded));
  assert(scopeRuns - baseScope === 0, "scoped index query reran for other feed: " + (scopeRuns - baseScope));
  // 2) Write a loaded id that is inside the unread range: both should rerun.
  await db.articles.update(2, { title: "loaded" });
  await sleep(300);
  assert(loadedRuns - baseLoaded === 1, "loaded bulkGet should rerun once for loaded id, got " + (loadedRuns - baseLoaded));
  assert(scopeRuns - baseScope === 1, "scoped index query should rerun once for in-range id, got " + (scopeRuns - baseScope));
  // 3) Write a feed-1 *read* record outside the unread range and outside loaded ids.
  const afterLoaded = loadedRuns;
  const afterScope = scopeRuns;
  await db.articles.update(4, { title: "read row" });
  await sleep(300);
  assert(loadedRuns - afterLoaded === 0, "loaded bulkGet reran for non-loaded id");
  assert(scopeRuns - afterScope === 0, "scoped unread query reran for read row outside observed range: " + (scopeRuns - afterScope));
  subA.unsubscribe();
  subB.unsubscribe();
  // 4) Key-only head window + pending hint with a Dexie insert (real sync path).
  const { makeArticleCursor, countPendingArticles } = await import("@/domain/articles/readingSession.js");
  const headCursorArticle = rows[2];
  const headCursor = makeArticleCursor(headCursorArticle, "published_at");
  let headRuns = 0;
  const headObservable = liveQuery(async () => {
    headRuns += 1;
    return storage.getArticleHeadRows([1], "unread", headCursor, 30, "desc", "published_at");
  });
  const subC = headObservable.subscribe({ next: () => {}, error: () => {} });
  await sleep(200);
  const baseHead = headRuns;
  await db.articles.put({
    id: 11,
    feedId: 1,
    title: "new head",
    author: "",
    url: "https://example.test/11",
    content: "<p>n</p>",
    status: "unread",
    starred: 0,
    published_at: "2026-01-01T00:00:20.000Z",
    created_at: "2026-01-01T00:00:20.000Z",
    reading_time: 1,
    enclosures: [],
  });
  await sleep(300);
  assert(headRuns - baseHead === 1, "head window liveQuery should rerun once for new head article, got " + (headRuns - baseHead));
  const headRows = await storage.getArticleHeadRows([1], "unread", headCursor, 30, "desc", "published_at");
  const pending = countPendingArticles(headRows, [3, 2, 1], [rows[2], rows[1], rows[0]], "published_at", "desc");
  assert(pending === 1, "pending count should be 1 for one newer article, got " + pending);
  subC.unsubscribe();
  db.close();
  return { checksRun, failures };
}
window.__bench = {
  runAll,
  verifyAgainstReference,
  verifyMigration,
  verifyLiveQueryScoping,
  generateDataset,
};
window.__benchReady = true;