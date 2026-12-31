import test from "node:test";
import assert from "node:assert/strict";

import {
  getAffectedFeedIds,
  getArticleFeedIds,
  getScopeUnreadCount,
  resolveMarkAllReadScope,
} from "../../src/domain/articles/articleScope.js";

const feeds = [
  { id: 1, categoryId: 10, hide_globally: false },
  { id: 2, categoryId: 10, hide_globally: true },
  { id: 3, categoryId: 20, hide_globally: false },
];

test("global scope excludes hidden feeds by default", () => {
  assert.deepEqual(getAffectedFeedIds(feeds), [1, 3]);
});

test("global scope includes hidden feeds when they are visible", () => {
  assert.deepEqual(
    getAffectedFeedIds(feeds, { showHiddenFeeds: true }),
    [1, 2, 3],
  );
});

test("category scope applies category and visibility filters", () => {
  assert.deepEqual(
    getAffectedFeedIds(feeds, { type: "category", id: "10" }),
    [1],
  );
});

test("an explicit feed scope targets only that feed", () => {
  assert.deepEqual(getAffectedFeedIds(feeds, { type: "feed", id: "2" }), [2]);
});

test("invalid scoped identifiers do not produce API targets", () => {
  assert.deepEqual(
    getAffectedFeedIds(feeds, { type: "feed", id: undefined }),
    [],
  );
  assert.deepEqual(
    getAffectedFeedIds(feeds, { type: "category", id: "invalid" }),
    [],
  );
});

test("article queries apply visibility to explicit feeds", () => {
  assert.deepEqual(getArticleFeedIds(feeds, { type: "feed", id: "2" }), []);
  assert.deepEqual(
    getArticleFeedIds(feeds, {
      type: "feed",
      id: "2",
      showHiddenFeeds: true,
    }),
    [2],
  );
});

test("mark-all scope resolves feed, category, then global", () => {
  assert.deepEqual(resolveMarkAllReadScope({ feedId: "7", categoryId: "3" }), {
    type: "feed",
    id: "7",
  });
  assert.deepEqual(resolveMarkAllReadScope({ categoryId: "3" }), {
    type: "category",
    id: "3",
  });
  assert.deepEqual(resolveMarkAllReadScope({}), { type: "all", id: null });
});

test("scope unread count uses the real counts of affected feeds", () => {
  const counts = { 1: 5, 2: 7, 3: 2 };
  // 全局默认排除隐藏订阅源，计数必须与实际操作范围一致。
  assert.equal(getScopeUnreadCount(feeds, counts), 7);
  assert.equal(
    getScopeUnreadCount(feeds, counts, { showHiddenFeeds: true }),
    14,
  );
  assert.equal(
    getScopeUnreadCount(feeds, counts, { type: "category", id: "10" }),
    5,
  );
  // 显式订阅源始终只操作该源，即使它在全局面板中隐藏。
  assert.equal(
    getScopeUnreadCount(feeds, counts, { type: "feed", id: "2" }),
    7,
  );
});

test("scope unread count tolerates missing or invalid counts and empty scope", () => {
  assert.equal(
    getScopeUnreadCount(feeds, { 1: "4", 3: -2 }),
    4,
  );
  assert.equal(getScopeUnreadCount(feeds, null), 0);
  assert.equal(
    getScopeUnreadCount(feeds, { 1: 5 }, { type: "category", id: "999" }),
    0,
  );
  assert.equal(getScopeUnreadCount([], { 1: 5 }), 0);
});
