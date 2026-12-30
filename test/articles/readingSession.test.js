import test from "node:test";
import assert from "node:assert/strict";
import {
  applyReadingSessionResult,
  buildReadingScopeKey,
  compareArticleToCursor,
  countPendingArticles,
  createReadingSession,
  isArticleAfterCursor,
  leaveReadingSessionEntry,
  makeArticleCursor,
  READ_SESSION_CLEANUP,
  READING_SESSION_PAGE_SIZE,
} from "../../src/domain/articles/readingSession.js";

const article = (id, status = "unread", extra = {}) => ({
  id,
  feedId: 1,
  status,
  starred: 0,
  published_at: `2026-09-${String(30 - id).padStart(2, "0")}T00:00:00Z`,
  ...extra,
});

const SCOPE = buildReadingScopeKey({
  accountId: "db-1",
  filter: "unread",
  sortField: "published_at",
  sortDirection: "desc",
});
const CONTEXT = {
  filter: "unread",
  sortField: "published_at",
  sortDirection: "desc",
  cleanupMode: READ_SESSION_CLEANUP.onRefresh,
};

// Mirrors getArticlesByCursor + the ArticleList live query.
function query(db, filter, cursor, limit) {
  return db
    .filter(
      (item) =>
        (filter !== "unread" || item.status === "unread") &&
        (filter !== "starred" || item.starred === 1) &&
        isArticleAfterCursor(item, cursor, "desc", "published_at"),
    )
    .slice(0, limit);
}
function liveResult(db, session, options = {}) {
  const {
    scopeKey = SCOPE,
    refreshToken = session.refreshToken,
    requestedPage = 1,
    filter = "unread",
    pageSize = READING_SESSION_PAGE_SIZE,
  } = options;
  const sameScope = session.scopeKey === scopeKey;
  const ids = sameScope ? session.entryIds : [];
  const cursor = sameScope ? session.cursor : null;
  const pagesLoaded = sameScope ? session.pagesLoaded : 0;
  const retained = ids
    .map((id) => [id, db.find((item) => item.id === id)])
    .filter(([, item]) => item);
  const topRows = query(db, filter, null, pageSize + 1);
  const top = {
    articles: topRows.slice(0, pageSize),
    isMore: topRows.length > pageSize,
  };
  let next = null;
  if (requestedPage > pagesLoaded) {
    const rows = query(db, filter, cursor, pageSize + 1);
    next = {
      articles: rows.slice(0, pageSize),
      isMore: rows.length > pageSize,
    };
  }
  return {
    scopeKey,
    generation: sameScope ? session.generation : session.generation + 1,
    refreshToken,
    requestedPage,
    sessionIds: ids,
    retained,
    top,
    next,
  };
}
function openSession(db, session = createReadingSession(), options = {}) {
  const result = liveResult(db, session, options);
  const outcome = applyReadingSessionResult(session, result, CONTEXT);
  assert.ok(outcome, "result should apply");
  return outcome;
}

test("scope key separates account, feed/category, filter, sort and hidden feeds", () => {
  const base = buildReadingScopeKey({
    accountId: "a",
    feedId: "1",
    filter: "unread",
    sortField: "published_at",
    sortDirection: "desc",
    showHiddenFeeds: false,
  });
  assert.equal(
    base,
    buildReadingScopeKey({
      accountId: "a",
      feedId: "1",
      filter: "unread",
      sortField: "published_at",
      sortDirection: "desc",
      showHiddenFeeds: false,
    }),
  );
  for (const patch of [
    { accountId: "b" },
    { feedId: "2" },
    { categoryId: "3" },
    { filter: "all" },
    { sortField: "created_at" },
    { sortDirection: "asc" },
    { showHiddenFeeds: true },
  ]) {
    const key = buildReadingScopeKey({
      accountId: "a",
      feedId: "1",
      filter: "unread",
      sortField: "published_at",
      sortDirection: "desc",
      showHiddenFeeds: false,
      ...patch,
    });
    assert.notEqual(key, base, JSON.stringify(patch));
  }
});

test("cursor ordering follows list order with id tie-breaker for desc and asc", () => {
  const cursorArticle = article(5);
  const older = article(6);
  const sameTimeLowerId = article(4, "unread", {
    published_at: cursorArticle.published_at,
  });
  const sameTimeHigherId = article(6, "unread", {
    published_at: cursorArticle.published_at,
  });
  const cursor = makeArticleCursor(cursorArticle, "published_at");
  assert.equal(compareArticleToCursor(older, cursor, "desc"), 1);
  assert.equal(isArticleAfterCursor(older, cursor, "desc", "published_at"), true);
  // desc lists larger ids first for identical timestamps.
  assert.equal(compareArticleToCursor(sameTimeLowerId, cursor, "desc"), 1);
  assert.equal(compareArticleToCursor(sameTimeHigherId, cursor, "desc"), -1);
  // asc lists smaller ids first for identical timestamps.
  assert.equal(compareArticleToCursor(sameTimeLowerId, cursor, "asc"), -1);
  assert.equal(compareArticleToCursor(sameTimeHigherId, cursor, "asc"), 1);
  assert.equal(isArticleAfterCursor(cursorArticle, null, "desc", "published_at"), true);
});

test("R01-R04: clicking or marking read keeps position and real state updates in place", () => {
  const db = [article(1), article(2), article(3), article(4)];
  const opened = openSession(db);
  assert.deepEqual(opened.session.entryIds, [1, 2, 3, 4]);
  assert.deepEqual(opened.articles.map(({ status }) => status), [
    "unread",
    "unread",
    "unread",
    "unread",
  ]);
  // Click A: the database now reports A as read.
  db[0] = article(1, "read");
  const afterA = openSession(db, opened.session);
  assert.deepEqual(afterA.session.entryIds, [1, 2, 3, 4]);
  assert.deepEqual(afterA.articles.map(({ status }) => status), [
    "read",
    "unread",
    "unread",
    "unread",
  ]);
  // Click B, then mark C read and B unread again.
  db[1] = article(2, "read");
  db[2] = article(3, "read");
  const afterB = openSession(db, afterA.session);
  assert.deepEqual(afterB.session.entryIds, [1, 2, 3, 4]);
  assert.deepEqual(afterB.articles.map(({ status }) => status), [
    "read",
    "read",
    "read",
    "unread",
  ]);
  db[1] = article(2, "unread");
  const afterUnread = openSession(db, afterB.session);
  assert.deepEqual(afterUnread.session.entryIds, [1, 2, 3, 4]);
  assert.deepEqual(afterUnread.articles.map(({ status }) => status), [
    "read",
    "unread",
    "read",
    "unread",
  ]);
  assert.equal(afterUnread.session.pendingCount, 0);
});

test("R06: explicit refresh rebuilds from the real state and drops read entries", () => {
  const db = [article(1, "read"), article(2, "read"), article(3), article(4)];
  const session = openSession(db, createReadingSession(), { scopeKey: SCOPE });
  // Build a session that still contains A and B.
  const stale = createReadingSession({
    scopeKey: SCOPE,
    generation: 1,
    appliedRefreshToken: 0,
    entryIds: [1, 2, 3, 4],
    cursor: makeArticleCursor(article(4), "published_at"),
    pagesLoaded: 1,
    hasMore: false,
  });
  const beforeRefresh = openSession(db, stale);
  assert.deepEqual(beforeRefresh.session.entryIds, [1, 2, 3, 4]);
  const refreshed = stale.refreshToken + 1;
  const outcome = openSession(db, beforeRefresh.session, {
    refreshToken: refreshed,
  });
  assert.equal(outcome.rebuilt, true);
  assert.deepEqual(outcome.session.entryIds, [3, 4]);
  assert.equal(outcome.session.appliedRefreshToken, refreshed);
  assert.equal(outcome.session.pagesLoaded, 1);
  assert.equal(outcome.session.pendingCount, 0);
  assert.equal(session.session.entryIds.length, 2);
});

test("R07: scope change creates a new generation and ignores stale results", () => {
  const db = [article(1, "read"), article(2), article(3)];
  const initial = createReadingSession({
    scopeKey: SCOPE,
    generation: 1,
    appliedRefreshToken: 0,
    entryIds: [1, 2, 3],
    pagesLoaded: 1,
    hasMore: false,
  });
  const otherScope = buildReadingScopeKey({ accountId: "db-1", filter: "all" });
  const result = liveResult(db, initial, { scopeKey: otherScope, filter: "all" });
  assert.equal(result.generation, 2);
  const outcome = applyReadingSessionResult(initial, result, {
    ...CONTEXT,
    filter: "all",
  });
  assert.equal(outcome.rebuilt, true);
  assert.equal(outcome.session.scopeKey, otherScope);
  assert.equal(outcome.session.generation, 2);
  assert.deepEqual(outcome.session.entryIds, [1, 2, 3]);
  // A late result for the old scope or an older generation is dropped.
  const oldScopeResult = liveResult(db, initial);
  assert.equal(
    applyReadingSessionResult(outcome.session, oldScopeResult, {
      ...CONTEXT,
      scopeKey: otherScope,
    }),
    null,
  );
  const sameScopeResult = liveResult(db, outcome.session, {
    scopeKey: otherScope,
    filter: "all",
  });
  assert.equal(
    applyReadingSessionResult(
      { ...outcome.session, generation: outcome.session.generation + 1 },
      sameScopeResult,
      { ...CONTEXT, filter: "all", scopeKey: otherScope },
    ),
    null,
  );
});

test("R08/R09: background read changes keep entries; new articles only raise a hint", () => {
  const db = [article(1), article(2), article(3)];
  const opened = openSession(db);
  // Another device marks B as read.
  db[1] = article(2, "read");
  const synced = openSession(db, opened.session);
  assert.deepEqual(synced.session.entryIds, [1, 2, 3]);
  assert.equal(synced.articles[1].status, "read");
  // Background sync adds a newer article at the top of the list.
  db.unshift(article(0, "unread", { published_at: "2026-10-01T00:00:00Z" }));
  const withNew = openSession(db, synced.session);
  assert.deepEqual(withNew.session.entryIds, [1, 2, 3]);
  assert.equal(withNew.session.pendingCount, 1);
  assert.equal(withNew.rebuilt, false);
  // The hint does not count older unloaded entries as new.
  const more = [article(0, "unread", { published_at: "2026-10-01T00:00:00Z" }), ...Array.from({ length: 40 }, (_, i) => article(i + 1))];
  const longSession = createReadingSession({
    scopeKey: SCOPE,
    generation: 1,
    appliedRefreshToken: 0,
    entryIds: Array.from({ length: 30 }, (_, i) => i + 1),
    cursor: makeArticleCursor(article(30), "published_at"),
    pagesLoaded: 1,
    hasMore: true,
  });
  // Mark 5 of the loaded entries read: the top page then reaches into page 2.
  for (let id = 1; id <= 5; id += 1) more[id] = article(id, "read");
  const longResult = liveResult(more, longSession);
  const longOutcome = applyReadingSessionResult(longSession, longResult, CONTEXT);
  assert.deepEqual(longOutcome.session.entryIds, Array.from({ length: 30 }, (_, i) => i + 1));
  assert.equal(longOutcome.session.pendingCount, 1);
});

test("R10: cursor pagination skips nothing and duplicates nothing after status changes", () => {
  const pageSize = 3;
  const db = Array.from({ length: 9 }, (_, i) => article(i + 1));
  const context = { ...CONTEXT, pageSize };
  const first = applyReadingSessionResult(
    createReadingSession(),
    liveResult(db, createReadingSession(), { pageSize }),
    context,
  );
  assert.deepEqual(first.session.entryIds, [1, 2, 3]);
  assert.equal(first.session.hasMore, true);
  // Reading entries shrinks the live unread query before page 2 is requested.
  db[0] = article(1, "read");
  db[1] = article(2, "read");
  const paged = { ...first.session, pagesLoaded: 1 };
  const result2 = liveResult(db, paged, { requestedPage: 2, pageSize });
  const second = applyReadingSessionResult(paged, result2, context);
  assert.deepEqual(second.session.entryIds, [1, 2, 3, 4, 5, 6]);
  assert.equal(second.session.hasMore, true);
  const result3 = liveResult(db, second.session, { requestedPage: 3, pageSize });
  const third = applyReadingSessionResult(second.session, result3, context);
  assert.deepEqual(third.session.entryIds, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(third.session.hasMore, false);
  assert.equal(new Set(third.session.entryIds).size, 9);
  // Re-applying an already loaded page does not duplicate entries.
  const replay = applyReadingSessionResult(third.session, result3, {
    ...context,
    currentArticles: third.articles,
  });
  assert.deepEqual(replay.session.entryIds, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(replay.rebuilt, false);
});

test("R10: an appended page containing a known id is deduplicated", () => {
  const session = createReadingSession({
    scopeKey: SCOPE,
    generation: 1,
    appliedRefreshToken: 0,
    entryIds: [1, 2],
    cursor: makeArticleCursor(article(2), "published_at"),
    pagesLoaded: 1,
    hasMore: true,
  });
  const result = {
    scopeKey: SCOPE,
    generation: 1,
    refreshToken: 0,
    requestedPage: 2,
    retained: [[1, article(1)], [2, article(2)]],
    top: { articles: [article(1), article(2)], isMore: false },
    next: { articles: [article(2), article(3), article(4)], isMore: false },
  };
  const outcome = applyReadingSessionResult(session, result, CONTEXT);
  assert.deepEqual(outcome.session.entryIds, [1, 2, 3, 4]);
  assert.deepEqual(outcome.session.cursor, makeArticleCursor(article(4), "published_at"));
});

test("R12: deleted records are pruned while existing read records stay", () => {
  const session = createReadingSession({
    scopeKey: SCOPE,
    generation: 1,
    appliedRefreshToken: 0,
    entryIds: [1, 2, 3],
    cursor: makeArticleCursor(article(3), "published_at"),
    pagesLoaded: 1,
    hasMore: false,
  });
  const result = {
    scopeKey: SCOPE,
    generation: 1,
    refreshToken: 0,
    requestedPage: 1,
    retained: [[1, article(1, "read")], [3, article(3)]],
    top: { articles: [article(1, "read"), article(3)], isMore: false },
    next: null,
  };
  const outcome = applyReadingSessionResult(session, result, CONTEXT);
  assert.deepEqual(outcome.session.entryIds, [1, 3]);
  assert.equal(outcome.articles[0].status, "read");
});

test("R13: a zero-unread session can still be reopened until refreshed", () => {
  const db = [article(1, "read"), article(2, "read")];
  const session = createReadingSession({
    scopeKey: SCOPE,
    generation: 1,
    appliedRefreshToken: 0,
    entryIds: [1, 2],
    cursor: makeArticleCursor(article(2), "published_at"),
    pagesLoaded: 1,
    hasMore: false,
  });
  const kept = openSession(db, session);
  assert.deepEqual(kept.session.entryIds, [1, 2]);
  assert.equal(kept.articles.length, 2);
  const refreshed = openSession(db, kept.session, { refreshToken: 1 });
  assert.deepEqual(refreshed.session.entryIds, []);
  assert.equal(refreshed.session.hasMore, false);
});

test("P1 immediate cleanup removes read entries as soon as their state changes", () => {
  const db = [article(1), article(2), article(3)];
  const opened = openSession(db);
  db[0] = article(1, "read");
  const result = liveResult(db, opened.session);
  const kept = applyReadingSessionResult(opened.session, result, CONTEXT);
  assert.deepEqual(kept.session.entryIds, [1, 2, 3]);
  const immediate = applyReadingSessionResult(opened.session, result, {
    ...CONTEXT,
    cleanupMode: READ_SESSION_CLEANUP.immediate,
  });
  assert.deepEqual(immediate.session.entryIds, [2, 3]);
  assert.deepEqual(immediate.articles.map(({ id }) => id), [2, 3]);
});

test("P1 onLeave removes the read article that was just left", () => {
  const articles = [article(1, "read"), article(2, "read"), article(3)];
  const session = createReadingSession({
    scopeKey: SCOPE,
    generation: 1,
    appliedRefreshToken: 0,
    entryIds: [1, 2, 3],
    selectedEntryId: 1,
    pagesLoaded: 1,
  });
  assert.equal(
    leaveReadingSessionEntry(session, articles, 2, READ_SESSION_CLEANUP.onRefresh, "unread"),
    null,
  );
  const removed = leaveReadingSessionEntry(
    session,
    articles,
    2,
    READ_SESSION_CLEANUP.onLeave,
    "unread",
  );
  assert.deepEqual(removed.entryIds, [2, 3]);
  assert.deepEqual(removed.articles.map(({ id }) => id), [2, 3]);
  // Leaving to the same article, or leaving an unread one, keeps the list intact.
  assert.equal(
    leaveReadingSessionEntry(session, articles, 1, READ_SESSION_CLEANUP.onLeave, "unread"),
    null,
  );
  const unreadLeft = leaveReadingSessionEntry(
    { ...session, selectedEntryId: 3 },
    articles,
    null,
    READ_SESSION_CLEANUP.onLeave,
    "unread",
  );
  assert.equal(unreadLeft, null);
  // The "all" view keeps its original behaviour.
  assert.equal(
    leaveReadingSessionEntry(session, articles, 2, READ_SESSION_CLEANUP.onLeave, "all"),
    null,
  );
});

test("starred view keeps its original behaviour when an entry is unstarred", () => {
  const session = createReadingSession({
    scopeKey: SCOPE,
    generation: 1,
    appliedRefreshToken: 0,
    entryIds: [1, 2],
    pagesLoaded: 1,
  });
  const result = {
    scopeKey: SCOPE,
    generation: 1,
    refreshToken: 0,
    requestedPage: 1,
    retained: [[1, article(1, "read", { starred: 0 })], [2, article(2, "unread", { starred: 1 })]],
    top: { articles: [article(2, "unread", { starred: 1 })], isMore: false },
    next: null,
  };
  const outcome = applyReadingSessionResult(session, result, {
    ...CONTEXT,
    filter: "starred",
  });
  assert.deepEqual(outcome.session.entryIds, [2]);
});

test("pending hint counts only entries newer than the session head", () => {
  const head = article(5);
  const top = [article(4), article(5), article(6), article(9)];
  assert.equal(countPendingArticles(top, [5, 6], [head, article(6)], "published_at", "desc"), 1);
});
