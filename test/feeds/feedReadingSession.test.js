import test from "node:test";
import assert from "node:assert/strict";
import {
  UNREAD_FEED_VISIBILITY,
  buildFeedGroups,
  cleanFeedReadingSession,
  createFeedReadingSession,
  getCleanableFeedIds,
  getProtectedCategoryKey,
  getProtectedFeedIds,
  isFeedReadComplete,
  normalizeUnreadFeedVisibility,
  parseFeedRoute,
  reduceFeedReadingSession,
  selectVisibleFeeds,
} from "../../src/domain/feeds/feedReadingSession.js";

const feed = (id, categoryId = 1, overrides = {}) => ({
  id,
  title: "Feed " + id,
  categoryId,
  hide_globally: false,
  parsing_error_count: 0,
  ...overrides,
});

const categories = [
  { id: 1, title: "Category X", hide_globally: false },
  { id: 2, title: "Category Y", hide_globally: false },
];

const feeds = [
  feed(1, 1),
  feed(2, 1),
  feed(3, 2),
  feed(4, 2),
  feed(5, 2, { hide_globally: true }),
];

const counts = { 1: 2, 2: 1, 3: 3, 4: 0, 5: 9 };

const snapshot = (overrides = {}) => ({
  kind: "snapshot",
  accountId: "account-A",
  feeds,
  categories,
  counts,
  filter: "unread",
  mode: "session",
  route: { type: "all", feedId: null, categoryId: null },
  showHiddenFeeds: false,
  version: 1,
  authoritative: true,
  accountMatches: true,
  ...overrides,
});

const startSession = (overrides = {}) =>
  reduceFeedReadingSession(
    createFeedReadingSession(),
    snapshot(overrides),
  );

const visibleIds = (session, overrides = {}) =>
  selectVisibleFeeds({
    feeds,
    counts,
    starredCounts: {},
    filter: "unread",
    showHiddenFeeds: false,
    mode: "session",
    retainedFeedIds: session.retainedFeedIds,
    protectedFeedIds: [],
    ...overrides,
  }).map((item) => item.id);

const cleanupData = (session, overrides = {}) => ({
  accountId: "account-A",
  feeds,
  categories,
  counts,
  route: { type: "all", feedId: null, categoryId: null },
  showHiddenFeeds: false,
  filter: "unread",
  mode: "session",
  countsReady: true,
  accountMatches: true,
  ...overrides,
});

test("routes and settings normalize IDs and reject invalid values safely", () => {
  assert.deepEqual(parseFeedRoute("/feed/12/article/99"), {
    type: "feed",
    feedId: 12,
    categoryId: null,
  });
  assert.deepEqual(parseFeedRoute("/category/3/article/99"), {
    type: "category",
    feedId: null,
    categoryId: 3,
  });
  assert.deepEqual(parseFeedRoute("/category/uncategorized"), {
    type: "category",
    feedId: null,
    categoryId: "uncategorized",
  });
  assert.deepEqual(parseFeedRoute("/article/99"), {
    type: "all",
    feedId: null,
    categoryId: null,
  });
  assert.deepEqual(parseFeedRoute("/feed/not-a-number"), {
    type: "all",
    feedId: null,
    categoryId: null,
  });
  assert.equal(normalizeUnreadFeedVisibility("strict"), "strict");
  assert.equal(normalizeUnreadFeedVisibility("all"), "all");
  assert.equal(normalizeUnreadFeedVisibility("bogus"), "session");
  assert.equal(normalizeUnreadFeedVisibility(undefined), "session");
});

test("F01/F18/F31: unread session includes positive visible feeds only; all/strict/hidden rules differ", () => {
  const session = startSession();
  assert.deepEqual(session.retainedFeedIds, ["1", "2", "3"]);
  assert.deepEqual(visibleIds(session), [1, 2, 3]);

  assert.deepEqual(
    visibleIds(session, { mode: UNREAD_FEED_VISIBILITY.strict }).map(String),
    ["1", "2", "3"],
  );
  assert.deepEqual(
    visibleIds(session, {
      mode: UNREAD_FEED_VISIBILITY.strict,
      counts: { 1: 2, 2: 1, 3: 3, 4: 0, 5: 9 },
      retainedFeedIds: ["1", "2", "3", "4"],
    }),
    [1, 2, 3],
  );
  assert.deepEqual(
    visibleIds(session, {
      mode: UNREAD_FEED_VISIBILITY.all,
      retainedFeedIds: [],
    }),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    visibleIds(session, {
      mode: UNREAD_FEED_VISIBILITY.all,
      showHiddenFeeds: true,
      retainedFeedIds: [],
    }),
    [1, 2, 3, 4, 5],
  );
  // The starred view keeps its own real-count filter.
  assert.deepEqual(
    visibleIds(session, {
      filter: "starred",
      mode: UNREAD_FEED_VISIBILITY.all,
      starredCounts: { 2: 1, 4: 2 },
      retainedFeedIds: ["1", "2", "3", "4"],
    }),
    [2, 4],
  );
});

test("F02-F06: zero unread keeps every session member and never rewrites real counts", () => {
  const session = startSession();
  const zeroCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const next = reduceFeedReadingSession(session, snapshot({ counts: zeroCounts, version: 2 }));
  assert.equal(next.generation, session.generation);
  assert.deepEqual(next.retainedFeedIds, ["1", "2", "3"]);
  assert.deepEqual(visibleIds(next, { counts: zeroCounts }), [1, 2, 3]);
  assert.deepEqual(zeroCounts, { 1: 0, 2: 0, 3: 0, 4: 0 });
  assert.equal(next.initialized, true);
});

test("F07/F21/F28: route changes and repeated snapshots keep session order, generation and identity", () => {
  const session = startSession();
  const toFeed = reduceFeedReadingSession(
    session,
    snapshot({ kind: "route", route: { type: "feed", feedId: 3 }, version: null, authoritative: false }),
  );
  assert.equal(toFeed.generation, session.generation);
  assert.deepEqual(toFeed.retainedFeedIds, ["1", "2", "3"]);

  const toCategory = reduceFeedReadingSession(
    toFeed,
    snapshot({ kind: "route", route: { type: "category", categoryId: 2 }, version: null, authoritative: false }),
  );
  assert.equal(toCategory.generation, session.generation);
  assert.deepEqual(toCategory.retainedFeedIds, ["1", "2", "3"]);

  const repeated = reduceFeedReadingSession(
    toCategory,
    snapshot({ version: 2, route: { type: "category", categoryId: 2 } }),
  );
  assert.equal(repeated.retainedFeedIds, toCategory.retainedFeedIds);
  assert.equal(repeated.generation, session.generation);
});

test("F08: category groups retain real members and only the selected real category may be an empty header", () => {
  const session = startSession();
  const zeroCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const afterZero = reduceFeedReadingSession(session, snapshot({ counts: zeroCounts, version: 2 }));
  const visible = selectVisibleFeeds({
    feeds,
    counts: zeroCounts,
    filter: "unread",
    mode: "session",
    retainedFeedIds: afterZero.retainedFeedIds,
  });
  const groups = buildFeedGroups({
    filteredFeeds: visible,
    categories,
    feeds,
    filter: "unread",
    mode: "session",
    route: { type: "all" },
  });
  assert.deepEqual(groups.map((group) => group.id), ["1", "2"]);
  assert.deepEqual(groups.find((group) => group.id === "1").feeds.map((item) => item.id), [1, 2]);

  const emptySelectedCategory = buildFeedGroups({
    filteredFeeds: [],
    categories,
    feeds,
    filter: "unread",
    mode: "session",
    route: { type: "category", categoryId: 2 },
  });
  assert.deepEqual(emptySelectedCategory, [
    { id: "2", title: "Category Y", isActive: false, feeds: [] },
  ]);
  // A deleted category or a selected category in strict mode never creates a ghost header.
  assert.deepEqual(
    buildFeedGroups({
      filteredFeeds: [],
      categories,
      feeds,
      filter: "unread",
      mode: "session",
      route: { type: "category", categoryId: 99 },
    }),
    [],
  );
  assert.deepEqual(
    buildFeedGroups({
      filteredFeeds: [],
      categories,
      feeds,
      filter: "unread",
      mode: "strict",
      route: { type: "category", categoryId: 2 },
    }),
    [],
  );
  // Uncategorized only gets a header while real uncategorized feeds exist.
  const uncategorizedFeeds = [feed(10, null), feed(11, null)];
  assert.equal(
    getProtectedCategoryKey({
      route: { type: "category", categoryId: "uncategorized" },
      categories,
      feeds: uncategorizedFeeds,
    }),
    "uncategorized",
  );
  assert.equal(
    getProtectedCategoryKey({
      route: { type: "category", categoryId: "uncategorized" },
      categories,
      feeds: [feed(1, 1)],
    }),
    null,
  );
});

test("F09/F10/F11/F27: authoritative sync prunes real deletions, adds new unread, updates metadata and keeps order", () => {
  const session = startSession();
  const movedFeeds = [
    feed(1, 1, { title: "Renamed A" }),
    feed(2, 2),
    feed(3, 2),
    feed(6, 2, { title: "New feed" }),
  ];
  const synced = reduceFeedReadingSession(
    session,
    snapshot({
      feeds: movedFeeds,
      categories: [
        { id: 1, title: "Category X renamed" },
        { id: 2, title: "Category Y" },
      ],
      counts: { 1: 0, 2: 0, 3: 0, 6: 4 },
      version: 2,
    }),
  );
  assert.deepEqual(synced.retainedFeedIds, ["1", "2", "3", "6"]);
  const groups = buildFeedGroups({
    filteredFeeds: selectVisibleFeeds({
      feeds: movedFeeds,
      counts: { 1: 0, 2: 0, 3: 0, 6: 4 },
      filter: "unread",
      mode: "session",
      retainedFeedIds: synced.retainedFeedIds,
    }),
    categories: [
      { id: 1, title: "Category X renamed" },
      { id: 2, title: "Category Y" },
    ],
    feeds: movedFeeds,
    filter: "unread",
    mode: "session",
  });
  assert.deepEqual(groups.map((group) => group.title), ["Category X renamed", "Category Y"]);
  assert.deepEqual(groups.find((group) => group.id === "2").feeds.map((item) => item.id), [2, 3, 6]);
  assert.equal(groups.find((group) => group.id === "1").feeds[0].title, "Renamed A");
});

test("F12/F22: count updates and rollbacks can only add members, never drop zero counts or duplicates", () => {
  const session = startSession();
  const noUnread = reduceFeedReadingSession(
    session,
    snapshot({ counts: { 1: 0, 2: 0, 3: 0, 4: 0 }, version: 2 }),
  );
  const restored = reduceFeedReadingSession(
    noUnread,
    snapshot({
      kind: "counts",
      authoritative: false,
      version: null,
      counts: { 1: 1, 2: 0, 3: 0, 4: 0 },
    }),
  );
  assert.deepEqual(restored.retainedFeedIds, ["1", "2", "3"]);
  const rolledBack = reduceFeedReadingSession(
    restored,
    snapshot({
      kind: "counts",
      authoritative: false,
      version: null,
      counts: { 1: 0, 2: 0, 3: 0, 4: 0 },
    }),
  );
  assert.deepEqual(rolledBack.retainedFeedIds, ["1", "2", "3"]);

  const newFeedAppears = reduceFeedReadingSession(
    rolledBack,
    snapshot({
      kind: "counts",
      authoritative: false,
      version: null,
      counts: { 1: 0, 2: 0, 3: 0, 4: 1 },
    }),
  );
  assert.deepEqual(newFeedAppears.retainedFeedIds, ["1", "2", "3", "4"]);
  const newFeedRolledBack = reduceFeedReadingSession(
    newFeedAppears,
    snapshot({
      kind: "counts",
      authoritative: false,
      version: null,
      counts: { 1: 0, 2: 0, 3: 0, 4: 0 },
    }),
  );
  assert.deepEqual(newFeedRolledBack.retainedFeedIds, ["1", "2", "3", "4"]);
  assert.equal(new Set(newFeedRolledBack.retainedFeedIds).size, newFeedRolledBack.retainedFeedIds.length);
});

test("F13-F15: cleanup removes only unprotected zero-count visible members and respects route protection", () => {
  const session = startSession();
  const zeroCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const active = reduceFeedReadingSession(session, snapshot({ counts: zeroCounts, version: 2 }));
  const data = cleanupData(active, { counts: zeroCounts });
  assert.deepEqual(getCleanableFeedIds(active, data), ["1", "2", "3"]);

  const currentFeed = cleanFeedReadingSession(active, {
    ...data,
    route: { type: "feed", feedId: 1 },
  });
  assert.deepEqual(currentFeed.removedIds, ["2", "3"]);
  assert.deepEqual(currentFeed.session.retainedFeedIds, ["1"]);
  assert.equal(currentFeed.session.generation, active.generation);

  const currentCategory = cleanFeedReadingSession(active, {
    ...data,
    route: { type: "category", categoryId: 1 },
  });
  assert.deepEqual(currentCategory.removedIds, ["3"]);
  assert.deepEqual(currentCategory.session.retainedFeedIds, ["1", "2"]);

  const withPositive = cleanFeedReadingSession(active, {
    ...data,
    counts: { 1: 0, 2: 2, 3: 0, 4: 0, 5: 0 },
  });
  assert.deepEqual(withPositive.removedIds, ["1", "3"]);
  assert.deepEqual(withPositive.session.retainedFeedIds, ["2"]);

  // Cleanup is a no-op when counts are unknown, the view/mode is wrong, or the session is stale.
  assert.deepEqual(getCleanableFeedIds(active, { ...data, countsReady: false }), []);
  assert.equal(cleanFeedReadingSession(active, { ...data, countsReady: false }), null);
  assert.equal(cleanFeedReadingSession(active, { ...data, filter: "all" }), null);
  assert.equal(cleanFeedReadingSession(active, { ...data, mode: "strict" }), null);
  assert.equal(
    cleanFeedReadingSession(active, {
      ...data,
      expectedGeneration: active.generation + 1,
    }),
    null,
  );
  assert.equal(
    cleanFeedReadingSession(active, { ...data, accountId: "account-B" }),
    null,
  );
  // Empty selected category still keeps its real group header after cleanup.
  const emptyCategory = cleanFeedReadingSession(active, {
    ...data,
    route: { type: "category", categoryId: 2 },
  });
  assert.deepEqual(emptyCategory.removedIds, ["1", "2"]);
  assert.deepEqual(emptyCategory.session.retainedFeedIds, ["3"]);
  assert.deepEqual(
    buildFeedGroups({
      filteredFeeds: selectVisibleFeeds({
        feeds,
        counts: zeroCounts,
        filter: "unread",
        mode: "session",
        retainedFeedIds: emptyCategory.session.retainedFeedIds,
      }),
      categories,
      feeds,
      filter: "unread",
      mode: "session",
      route: { type: "category", categoryId: 2 },
    }).map((group) => group.id),
    ["2"],
  );
});

test("switching away from a fully-read selected feed hides other zero-unread feeds", () => {
  const zeroCounts = { 1: 0, 2: 0, 3: 2 };
  const zeroSession = reduceFeedReadingSession(
    startSession(),
    snapshot({ counts: zeroCounts, version: 2 }),
  );
  const selectedA = reduceFeedReadingSession(
    zeroSession,
    snapshot({
      kind: "route",
      route: { type: "feed", feedId: 1 },
      previousRoute: { type: "all" },
      counts: zeroCounts,
      version: null,
      authoritative: false,
    }),
  );
  assert.deepEqual(selectedA.retainedFeedIds, ["1", "2", "3"]);

  const switchToZeroB = reduceFeedReadingSession(
    selectedA,
    snapshot({
      kind: "route",
      route: { type: "feed", feedId: 2 },
      previousRoute: { type: "feed", feedId: 1 },
      counts: zeroCounts,
      version: null,
      authoritative: false,
    }),
  );
  // New selected zero feed B stays; positive C stays; left-behind zero A hides.
  assert.deepEqual(switchToZeroB.retainedFeedIds, ["2", "3"]);

  const switchToPositiveC = reduceFeedReadingSession(
    selectedA,
    snapshot({
      kind: "route",
      route: { type: "feed", feedId: 3 },
      previousRoute: { type: "feed", feedId: 1 },
      counts: zeroCounts,
      version: null,
      authoritative: false,
    }),
  );
  assert.deepEqual(switchToPositiveC.retainedFeedIds, ["3"]);

  // Leaving a positive selected feed keeps the normal session behavior.
  const positiveSession = reduceFeedReadingSession(
    zeroSession,
    snapshot({
      kind: "counts",
      counts: { 1: 2, 2: 0, 3: 2 },
      version: null,
      authoritative: false,
    }),
  );
  const positiveA = reduceFeedReadingSession(
    positiveSession,
    snapshot({
      kind: "route",
      route: { type: "feed", feedId: 1 },
      previousRoute: { type: "all" },
      counts: { 1: 2, 2: 0, 3: 2 },
      version: null,
      authoritative: false,
    }),
  );
  const fromPositive = reduceFeedReadingSession(
    positiveA,
    snapshot({
      kind: "route",
      route: { type: "feed", feedId: 3 },
      previousRoute: { type: "feed", feedId: 1 },
      counts: { 1: 2, 2: 0, 3: 2 },
      version: null,
      authoritative: false,
    }),
  );
  assert.deepEqual(fromPositive.retainedFeedIds, ["1", "2", "3"]);

  // Same feed, non-feed destination, unknown counts and uninitialized session do not prune.
  const sameFeed = reduceFeedReadingSession(
    selectedA,
    snapshot({
      kind: "route",
      route: { type: "feed", feedId: 1 },
      previousRoute: { type: "feed", feedId: 1 },
      counts: zeroCounts,
      version: null,
      authoritative: false,
    }),
  );
  assert.deepEqual(sameFeed.retainedFeedIds, ["1", "2", "3"]);
  const toCategory = reduceFeedReadingSession(
    selectedA,
    snapshot({
      kind: "route",
      route: { type: "category", categoryId: 1 },
      previousRoute: { type: "feed", feedId: 1 },
      counts: zeroCounts,
      version: null,
      authoritative: false,
    }),
  );
  assert.deepEqual(toCategory.retainedFeedIds, ["1", "2", "3"]);
  const unknownCounts = reduceFeedReadingSession(
    selectedA,
    snapshot({
      kind: "route",
      route: { type: "feed", feedId: 3 },
      previousRoute: { type: "feed", feedId: 1 },
      counts: zeroCounts,
      countsReady: false,
      version: null,
      authoritative: false,
    }),
  );
  assert.deepEqual(unknownCounts.retainedFeedIds, ["1", "2", "3"]);
});

test("F16/F17/F18: cleanup/re-entry, view switching and mode switching rebuild from real data", () => {
  const session = startSession();
  const zeroCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const active = reduceFeedReadingSession(session, snapshot({ counts: zeroCounts, version: 2 }));
  const cleaned = cleanFeedReadingSession(active, cleanupData(active, { counts: zeroCounts }));
  assert.deepEqual(cleaned.session.retainedFeedIds, []);
  const readded = reduceFeedReadingSession(
    cleaned.session,
    snapshot({
      kind: "counts",
      authoritative: false,
      version: null,
      counts: { 1: 1, 2: 0, 3: 0, 4: 0 },
    }),
  );
  assert.deepEqual(readded.retainedFeedIds, ["1"]);
  const zeroAgain = reduceFeedReadingSession(
    readded,
    snapshot({ counts: { 1: 0, 2: 0, 3: 0, 4: 0 }, version: 3 }),
  );
  assert.deepEqual(zeroAgain.retainedFeedIds, ["1"]);

  const leftUnread = reduceFeedReadingSession(
    zeroAgain,
    snapshot({ filter: "all", version: 4 }),
  );
  assert.equal(leftUnread.active, false);
  assert.deepEqual(leftUnread.retainedFeedIds, []);
  assert.ok(leftUnread.generation > zeroAgain.generation);
  const reentered = reduceFeedReadingSession(
    leftUnread,
    snapshot({ filter: "unread", counts: { 1: 0, 2: 0, 3: 2, 4: 0 }, version: 5 }),
  );
  assert.deepEqual(reentered.retainedFeedIds, ["3"]);
  assert.equal(reentered.initialized, true);

  const strict = reduceFeedReadingSession(
    reentered,
    snapshot({ mode: "strict", counts: { 1: 0, 2: 0, 3: 2, 4: 0 }, version: 6 }),
  );
  assert.equal(strict.active, false);
  assert.deepEqual(strict.retainedFeedIds, []);
  const all = reduceFeedReadingSession(strict, snapshot({ mode: "all", version: 7 }));
  assert.equal(all.active, false);
  assert.deepEqual(all.retainedFeedIds, []);
  const backToSession = reduceFeedReadingSession(
    all,
    snapshot({ mode: "session", counts: { 1: 0, 2: 0, 3: 2, 4: 0 }, version: 8 }),
  );
  assert.deepEqual(backToSession.retainedFeedIds, ["3"]);
});

test("F19/F20: hidden rules prune members; real deletion removes ghosts; re-showing adds only positive feeds", () => {
  const session = startSession();
  const hiddenVisible = reduceFeedReadingSession(
    session,
    snapshot({ showHiddenFeeds: true, version: 2, counts: { ...counts, 5: 9 } }),
  );
  assert.deepEqual(hiddenVisible.retainedFeedIds, ["1", "2", "3", "5"]);
  const hiddenAgain = reduceFeedReadingSession(
    hiddenVisible,
    snapshot({ kind: "settings", showHiddenFeeds: false, version: null, authoritative: false }),
  );
  assert.deepEqual(hiddenAgain.retainedFeedIds, ["1", "2", "3"]);

  const deleted = reduceFeedReadingSession(
    hiddenAgain,
    snapshot({
      feeds: feeds.filter((item) => item.id !== 2),
      counts: { 1: 2, 3: 3, 5: 9 },
      version: 3,
    }),
  );
  assert.deepEqual(deleted.retainedFeedIds, ["1", "3"]);
  assert.deepEqual(
    buildFeedGroups({
      filteredFeeds: selectVisibleFeeds({
        feeds: feeds.filter((item) => item.id !== 2),
        counts: { 1: 2, 3: 3, 5: 9 },
        filter: "unread",
        mode: "session",
        retainedFeedIds: deleted.retainedFeedIds,
      }),
      categories,
      feeds: feeds.filter((item) => item.id !== 2),
      filter: "unread",
      mode: "session",
    }).map((group) => group.id),
    ["1", "2"],
  );
});

test("F23/F24/F25: account switches clear members, unknown counts disable cleanup, positive feeds join progressively", () => {
  const session = startSession();
  const switched = reduceFeedReadingSession(
    session,
    snapshot({
      accountId: "account-B",
      version: 1,
      counts: { 1: 1 },
    }),
  );
  assert.equal(switched.accountId, "account-B");
  assert.deepEqual(switched.retainedFeedIds, ["1"]);
  assert.ok(switched.generation > session.generation);

  const notReady = reduceFeedReadingSession(
    createFeedReadingSession(),
    snapshot({
      kind: "view",
      authoritative: false,
      version: null,
      counts: {},
    }),
  );
  assert.equal(notReady.active, true);
  assert.equal(notReady.initialized, false);
  assert.deepEqual(notReady.retainedFeedIds, []);
  assert.deepEqual(getCleanableFeedIds(notReady, cleanupData(notReady, { counts: {} })), []);
  assert.equal(cleanFeedReadingSession(notReady, cleanupData(notReady, { counts: {} })), null);

  const partial = reduceFeedReadingSession(
    notReady,
    snapshot({
      kind: "counts",
      authoritative: false,
      version: null,
      counts: { 3: 2 },
    }),
  );
  assert.deepEqual(partial.retainedFeedIds, ["3"]);
  assert.equal(partial.initialized, false);
  assert.deepEqual(getCleanableFeedIds(partial, cleanupData(partial, { counts: { 3: 2 } })), []);
});

test("F26: cleanup and new-unread races never remove positive members or overwrite a newer generation", () => {
  const session = startSession();
  const zeroCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const active = reduceFeedReadingSession(session, snapshot({ counts: zeroCounts, version: 2 }));
  const cleaned = cleanFeedReadingSession(active, cleanupData(active, { counts: zeroCounts }));
  const raced = reduceFeedReadingSession(
    cleaned.session,
    snapshot({
      kind: "counts",
      authoritative: false,
      version: null,
      counts: { 1: 1, 2: 0, 3: 0, 4: 0 },
    }),
  );
  assert.deepEqual(raced.retainedFeedIds, ["1"]);

  const positiveBeforeCleanup = cleanFeedReadingSession(active, {
    ...cleanupData(active, { counts: { 1: 1, 2: 0, 3: 0, 4: 0 } }),
  });
  assert.deepEqual(positiveBeforeCleanup.removedIds, ["2", "3"]);
  assert.deepEqual(positiveBeforeCleanup.session.retainedFeedIds, ["1"]);

  const newer = reduceFeedReadingSession(
    active,
    snapshot({ version: 3, counts: zeroCounts }),
  );
  assert.ok(newer.generation >= active.generation);
  assert.equal(
    cleanFeedReadingSession(active, {
      ...cleanupData(active, { counts: zeroCounts }),
      expectedGeneration: active.generation + 1,
    }),
    null,
  );
});

test("F30: a zero-unread route is protected on a fresh session; category headers stay real", () => {
  const zeroCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const session = startSession({
    counts: zeroCounts,
    route: { type: "feed", feedId: 4 },
  });
  assert.deepEqual(session.retainedFeedIds, ["4"]);
  assert.deepEqual(
    selectVisibleFeeds({
      feeds,
      counts: zeroCounts,
      filter: "unread",
      mode: "session",
      retainedFeedIds: session.retainedFeedIds,
      protectedFeedIds: getProtectedFeedIds({
        route: { type: "feed", feedId: 4 },
        feeds,
        showHiddenFeeds: false,
      }),
    }).map((item) => item.id),
    [4],
  );
  const groups = buildFeedGroups({
    filteredFeeds: selectVisibleFeeds({
      feeds,
      counts: zeroCounts,
      filter: "unread",
      mode: "session",
      retainedFeedIds: session.retainedFeedIds,
      protectedFeedIds: getProtectedFeedIds({
        route: { type: "feed", feedId: 4 },
        feeds,
        showHiddenFeeds: false,
      }),
    }),
    categories,
    feeds,
    filter: "unread",
    mode: "session",
    route: { type: "feed", feedId: 4 },
  });
  assert.deepEqual(groups.map((group) => group.id), ["2"]);
  assert.deepEqual(groups[0].feeds.map((item) => item.id), [4]);

  const categorySession = startSession({
    counts: zeroCounts,
    route: { type: "category", categoryId: 2 },
  });
  assert.deepEqual(categorySession.retainedFeedIds, []);
  const emptyCategoryGroups = buildFeedGroups({
    filteredFeeds: [],
    categories,
    feeds,
    filter: "unread",
    mode: "session",
    route: { type: "category", categoryId: 2 },
  });
  assert.deepEqual(emptyCategoryGroups.map((group) => group.id), ["2"]);
});

test("F32: large feeds keep stable identity on no-op sync and unique ordered members", () => {
  const manyFeeds = Array.from({ length: 1000 }, (_, index) =>
    feed(index + 1, (index % 50) + 1),
  );
  const manyCategories = Array.from({ length: 50 }, (_, index) => ({
    id: index + 1,
    title: "Category " + (index + 1),
  }));
  const manyCounts = Object.fromEntries(
    manyFeeds
      .filter((item) => item.id % 2 === 0)
      .map((item) => [String(item.id), (item.id % 7) + 1]),
  );
  const first = startSession({
    feeds: manyFeeds,
    categories: manyCategories,
    counts: manyCounts,
  });
  assert.equal(first.retainedFeedIds.length, 500);
  assert.equal(new Set(first.retainedFeedIds).size, 500);
  const second = reduceFeedReadingSession(
    first,
    snapshot({
      feeds: manyFeeds,
      categories: manyCategories,
      counts: manyCounts,
      version: 2,
    }),
  );
  assert.equal(second.retainedFeedIds, first.retainedFeedIds);
  assert.equal(second.generation, first.generation);
  const zeroCounts = { ...manyCounts };
  zeroCounts["2"] = 0;
  const zeroed = reduceFeedReadingSession(
    first,
    snapshot({
      feeds: manyFeeds,
      categories: manyCategories,
      counts: zeroCounts,
      version: 3,
    }),
  );
  assert.equal(zeroed.retainedFeedIds.length, 500);
  assert.equal(zeroed.retainedFeedIds.includes("2"), true);
  const visible = selectVisibleFeeds({
    feeds: manyFeeds,
    counts: zeroCounts,
    filter: "unread",
    mode: "session",
    retainedFeedIds: zeroed.retainedFeedIds,
  });
  assert.equal(visible.length, 500);
  assert.equal(visible[0].id, 2);
});

test("read-complete styling only applies to the unread session view", () => {
  assert.equal(isFeedReadComplete({ count: 0, filter: "unread", mode: "session" }), true);
  assert.equal(isFeedReadComplete({ count: 1, filter: "unread", mode: "session" }), false);
  assert.equal(isFeedReadComplete({ count: 0, filter: "all", mode: "session" }), false);
  assert.equal(isFeedReadComplete({ count: 0, filter: "unread", mode: "all" }), false);
  assert.equal(isFeedReadComplete({ count: 0, filter: "unread", mode: "strict" }), false);
});
