import test from "node:test";
import assert from "node:assert/strict";
import {
  applyReadingSessionHead,
  applyReadingSessionNext,
  applyReadingSessionRetained,
  applyReadingSessionTop,
  buildReadingScopeKey,
  createReadingSession,
  makeArticleCursor,
  READ_SESSION_CLEANUP,
} from "../../src/domain/articles/readingSession.js";

const article = (id, status = "unread", extra = {}) => ({
  id,
  feedId: 1,
  status,
  starred: 0,
  published_at: `2026-09-${String(30 - id).padStart(2, "0")}T00:00:00.000Z`,
  ...extra,
});
const SCOPE = buildReadingScopeKey({ accountId: "db-1", filter: "unread" });
const CONTEXT = {
  scopeKey: SCOPE,
  filter: "unread",
  sortField: "published_at",
  sortDirection: "desc",
  cleanupMode: READ_SESSION_CLEANUP.onRefresh,
};

test("top reducer rebuilds on new scope and refresh, but not on unchanged empty data", () => {
  const fresh = createReadingSession({ scopeKey: "old", generation: 1, appliedRefreshToken: -1 });
  const top = { scopeKey: SCOPE, generation: 2, refreshToken: 0, top: { articles: [article(1), article(2)], isMore: true } };
  const built = applyReadingSessionTop(fresh, top, { ...CONTEXT, currentArticles: [] });
  assert.equal(built.rebuilt, true);
  assert.equal(built.session.scopeKey, SCOPE);
  assert.equal(built.session.generation, 2);
  assert.deepEqual(built.session.entryIds, [1, 2]);
  assert.equal(built.session.hasMore, true);
  // Same page and same refresh token: no-op, keeps current entries.
  const noop = applyReadingSessionTop(built.session, { ...top, generation: 2 }, { ...CONTEXT, currentArticles: built.articles });
  assert.equal(noop.changed, false);
  assert.deepEqual(noop.session.entryIds, [1, 2]);
  // Refresh token changed: rebuild from real state.
  const refreshed = applyReadingSessionTop(
    built.session,
    { scopeKey: SCOPE, generation: 2, refreshToken: 1, top: { articles: [article(2)], isMore: false } },
    { ...CONTEXT, currentArticles: built.articles },
  );
  assert.equal(refreshed.rebuilt, true);
  assert.deepEqual(refreshed.session.entryIds, [2]);
  assert.equal(refreshed.session.appliedRefreshToken, 1);
  // Stale generation is ignored.
  assert.equal(applyReadingSessionTop(built.session, { ...top, generation: 1, refreshToken: 1 }, CONTEXT), null);
  // Empty result on an already-empty same-scope session is a no-op.
  const empty = createReadingSession({ scopeKey: SCOPE, generation: 2, appliedRefreshToken: 0, entryIds: [], pagesLoaded: 1 });
  const emptyAgain = applyReadingSessionTop(empty, { scopeKey: SCOPE, generation: 2, refreshToken: 0, top: { articles: [], isMore: false } }, CONTEXT);
  assert.equal(emptyAgain.changed, false);
  // A new article appearing for an empty session is adopted.
  const adopted = applyReadingSessionTop(empty, { scopeKey: SCOPE, generation: 2, refreshToken: 0, top: { articles: [article(5)], isMore: false } }, { ...CONTEXT, currentArticles: [] });
  assert.equal(adopted.rebuilt, true);
  assert.deepEqual(adopted.session.entryIds, [5]);
});

test("retained reducer patches read status in place, prunes deleted records and guards late ids", () => {
  const session = createReadingSession({
    scopeKey: SCOPE,
    generation: 3,
    appliedRefreshToken: 0,
    entryIds: [1, 2, 3],
    pagesLoaded: 1,
    hasMore: false,
  });
  const current = [article(1), article(2), article(3)];
  const patched = applyReadingSessionRetained(
    session,
    { scopeKey: SCOPE, generation: 3, sessionIds: [1, 2, 3], retained: [[1, article(1, "read")], [2, article(2)], [3, article(3, "read")]] },
    { ...CONTEXT, currentArticles: current },
  );
  assert.deepEqual(patched.session.entryIds, [1, 2, 3]);
  assert.equal(patched.articles[0].status, "read");
  assert.equal(patched.articles[2].status, "read");
  assert.equal(patched.entryIdsChanged, false);
  // Record 2 is really deleted: it leaves the session.
  const deleted = applyReadingSessionRetained(
    patched.session,
    { scopeKey: SCOPE, generation: 3, sessionIds: [1, 2, 3], retained: [[1, article(1, "read")], [3, article(3, "read")]] },
    { ...CONTEXT, currentArticles: patched.articles },
  );
  assert.deepEqual(deleted.session.entryIds, [1, 3]);
  assert.equal(deleted.entryIdsChanged, true);
  assert.equal(deleted.session.revision, session.revision + 1);
  // Ids added after the query started are kept with their current object.
  const late = applyReadingSessionRetained(
    { ...session, entryIds: [1, 2, 3, 4] },
    { scopeKey: SCOPE, generation: 3, sessionIds: [1, 2, 3], retained: [[1, article(1, "read")], [2, article(2)], [3, article(3)]] },
    { ...CONTEXT, currentArticles: [...current, article(4)] },
  );
  assert.deepEqual(late.session.entryIds, [1, 2, 3, 4]);
  // Old scope/generation results are ignored.
  assert.equal(applyReadingSessionRetained(session, { scopeKey: "other", generation: 3, sessionIds: [], retained: [] }, CONTEXT), null);
  assert.equal(applyReadingSessionRetained(session, { scopeKey: SCOPE, generation: 2, sessionIds: [], retained: [] }, CONTEXT), null);
  // Immediate cleanup drops entries as soon as they are read.
  const immediate = applyReadingSessionRetained(
    session,
    { scopeKey: SCOPE, generation: 3, sessionIds: [1, 2, 3], retained: [[1, article(1, "read")], [2, article(2)], [3, article(3)]] },
    { ...CONTEXT, cleanupMode: READ_SESSION_CLEANUP.immediate, currentArticles: current },
  );
  assert.deepEqual(immediate.session.entryIds, [2, 3]);
  // Starred view removes an unstarred entry, matching existing behaviour.
  const unstarred = applyReadingSessionRetained(
    session,
    { scopeKey: SCOPE, generation: 3, sessionIds: [1, 2, 3], retained: [[1, article(1, "unread", { starred: 0 })], [2, article(2, "unread", { starred: 1 })], [3, article(3)] ] },
    { ...CONTEXT, filter: "starred", currentArticles: current },
  );
  assert.deepEqual(unstarred.session.entryIds, [2]);
});

test("next reducer appends after the cursor once and dedupes known ids", () => {
  const session = createReadingSession({
    scopeKey: SCOPE,
    generation: 1,
    appliedRefreshToken: 0,
    entryIds: [1, 2],
    cursor: makeArticleCursor(article(2), "published_at"),
    pagesLoaded: 1,
    hasMore: true,
    pendingCount: 4,
    revision: 5,
  });
  const current = [article(1), article(2)];
  const result = {
    scopeKey: SCOPE,
    generation: 1,
    refreshToken: 0,
    requestedPage: 2,
    next: { articles: [article(2), article(3), article(4)], isMore: true },
  };
  const appended = applyReadingSessionNext(session, result, { ...CONTEXT, currentArticles: current });
  assert.deepEqual(appended.session.entryIds, [1, 2, 3, 4]);
  assert.equal(appended.session.pagesLoaded, 2);
  assert.equal(appended.session.hasMore, true);
  assert.equal(appended.session.pendingCount, 4);
  assert.deepEqual(appended.session.cursor, makeArticleCursor(article(4), "published_at"));
  assert.equal(appended.session.revision, 6);
  // Replaying the same page is a no-op (no duplicates).
  const replay = applyReadingSessionNext(appended.session, result, { ...CONTEXT, currentArticles: appended.articles });
  assert.equal(replay.changed, false);
  assert.deepEqual(replay.session.entryIds, [1, 2, 3, 4]);
  // Old scope/generation or mismatched refresh token cannot append.
  assert.equal(applyReadingSessionNext(session, { ...result, scopeKey: "other" }, CONTEXT), null);
  assert.equal(applyReadingSessionNext(session, { ...result, generation: 0 }, CONTEXT), null);
  assert.equal(applyReadingSessionNext(session, { ...result, refreshToken: 9 }, CONTEXT), null);
});

test("head reducer only updates the pending hint and counts only newer entries", () => {
  const session = createReadingSession({
    scopeKey: SCOPE,
    generation: 2,
    appliedRefreshToken: 0,
    entryIds: [5, 6],
    pagesLoaded: 1,
    pendingCount: 0,
  });
  const current = [article(5), article(6)];
  const head = {
    scopeKey: SCOPE,
    generation: 2,
    refreshToken: 0,
    top: { articles: [article(3), article(4), article(5), article(6)] },
  };
  const updated = applyReadingSessionHead(session, head, { ...CONTEXT, currentArticles: current });
  assert.equal(updated.changed, true);
  assert.equal(updated.session.pendingCount, 2);
  assert.deepEqual(updated.session.entryIds, [5, 6]);
  assert.equal(updated.articles, current);
  assert.equal(updated.session.revision, session.revision);
  // Same hint again is a no-op.
  const same = applyReadingSessionHead(updated.session, head, { ...CONTEXT, currentArticles: current });
  assert.equal(same.changed, false);
  // Stale scope/generation/refresh token ignored.
  assert.equal(applyReadingSessionHead(session, { ...head, scopeKey: "other" }, CONTEXT), null);
  assert.equal(applyReadingSessionHead(session, { ...head, generation: 1 }, CONTEXT), null);
  assert.equal(applyReadingSessionHead(session, { ...head, refreshToken: 2 }, CONTEXT), null);
});
