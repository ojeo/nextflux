// Pure feed-reading-session logic. Kept free of browser/store imports so the
// retention, cleanup and race rules can be unit tested in Node.

export const UNREAD_FEED_VISIBILITY = Object.freeze({
  session: "session",
  strict: "strict",
  all: "all",
});

const VISIBILITY_VALUES = new Set(Object.values(UNREAD_FEED_VISIBILITY));

export function normalizeUnreadFeedVisibility(value) {
  return VISIBILITY_VALUES.has(value)
    ? value
    : UNREAD_FEED_VISIBILITY.session;
}

export function normalizeFeedId(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

export function normalizeCategoryId(value) {
  if (value === "uncategorized") return "uncategorized";
  return normalizeFeedId(value);
}

export function normalizeFeedRoute(route) {
  if (!route || typeof route !== "object") {
    return { type: "all", feedId: null, categoryId: null };
  }
  if (route.type === "feed") {
    const feedId = normalizeFeedId(route.feedId);
    return feedId === null
      ? { type: "all", feedId: null, categoryId: null }
      : { type: "feed", feedId, categoryId: null };
  }
  if (route.type === "category") {
    const categoryId = normalizeCategoryId(route.categoryId);
    return categoryId === null
      ? { type: "all", feedId: null, categoryId: null }
      : { type: "category", feedId: null, categoryId };
  }
  return { type: "all", feedId: null, categoryId: null };
}

export function parseFeedRoute(pathname = "") {
  let clean = String(pathname || "").split(/[?#]/)[0];
  try {
    clean = decodeURIComponent(clean);
  } catch {
    /* keep the raw path when it is not valid URI encoding */
  }
  const segments = clean.split("/").filter(Boolean);
  if (segments[0] === "feed" && (segments.length === 2 || (segments.length === 4 && segments[2] === "article"))) {
    return normalizeFeedRoute({ type: "feed", feedId: segments[1] });
  }
  if (segments[0] === "category" && (segments.length === 2 || (segments.length === 4 && segments[2] === "article"))) {
    return normalizeFeedRoute({ type: "category", categoryId: segments[1] });
  }
  return { type: "all", feedId: null, categoryId: null };
}

export function sameFeedRoute(left, right) {
  const a = normalizeFeedRoute(left);
  const b = normalizeFeedRoute(right);
  return a.type === b.type && a.feedId === b.feedId && a.categoryId === b.categoryId;
}

export function isFeedVisible(feed, showHiddenFeeds = false) {
  return Boolean(feed) && (showHiddenFeeds || !feed.hide_globally);
}

export function feedMatchesCategoryKey(feed, categoryKey) {
  if (!feed) return false;
  if (categoryKey === "uncategorized") return !feed.categoryId;
  const categoryId = normalizeCategoryId(categoryKey);
  return categoryId !== null && normalizeFeedId(feed.categoryId) === categoryId;
}

export function createFeedReadingSession(overrides = {}) {
  return {
    accountId: null,
    generation: 0,
    active: false,
    initialized: false,
    mode: UNREAD_FEED_VISIBILITY.session,
    retainedFeedIds: [],
    snapshotVersion: 0,
    ...overrides,
  };
}

function sessionEqual(left, right) {
  return (
    left.accountId === right.accountId &&
    left.generation === right.generation &&
    left.active === right.active &&
    left.initialized === right.initialized &&
    left.mode === right.mode &&
    left.snapshotVersion === right.snapshotVersion &&
    left.retainedFeedIds.length === right.retainedFeedIds.length &&
    left.retainedFeedIds.every((id, index) => id === right.retainedFeedIds[index])
  );
}

export function getProtectedFeedIds({
  route,
  feeds = [],
  showHiddenFeeds = false,
  accountMatches = true,
} = {}) {
  const normalized = normalizeFeedRoute(route);
  if (!accountMatches || normalized.type !== "feed") return [];
  const feed = feeds.find((item) => normalizeFeedId(item.id) === normalized.feedId);
  return feed && isFeedVisible(feed, showHiddenFeeds) ? [String(feed.id)] : [];
}

export function getProtectedCategoryKey({
  route,
  categories = [],
  feeds = [],
  showHiddenFeeds = false,
  accountMatches = true,
} = {}) {
  const normalized = normalizeFeedRoute(route);
  if (!accountMatches || normalized.type !== "category") return null;
  if (normalized.categoryId === "uncategorized") {
    return feeds.some(
      (feed) => !feed.categoryId && isFeedVisible(feed, showHiddenFeeds),
    )
      ? "uncategorized"
      : null;
  }
  const category = categories.find(
    (item) => normalizeFeedId(item.id) === normalized.categoryId,
  );
  return category ? String(category.id) : null;
}

export function selectVisibleFeeds({
  feeds = [],
  counts = {},
  starredCounts = {},
  filter = "all",
  showHiddenFeeds = false,
  mode = UNREAD_FEED_VISIBILITY.session,
  retainedFeedIds = [],
  protectedFeedIds = [],
} = {}) {
  const normalizedMode = normalizeUnreadFeedVisibility(mode);
  const retained = new Set((retainedFeedIds || []).map(String));
  const protectedIds = new Set((protectedFeedIds || []).map(String));
  return feeds.filter((feed) => {
    if (!isFeedVisible(feed, showHiddenFeeds)) return false;
    const id = String(feed.id);
    if (filter === "starred") return (starredCounts?.[id] ?? 0) > 0;
    if (filter !== "unread" || normalizedMode === UNREAD_FEED_VISIBILITY.all) {
      return true;
    }
    if (normalizedMode === UNREAD_FEED_VISIBILITY.strict) {
      return (counts?.[id] ?? 0) > 0;
    }
    return (
      (counts?.[id] ?? 0) > 0 ||
      retained.has(id) ||
      protectedIds.has(id)
    );
  });
}

function getCleanupProtectedIds({
  session,
  feeds,
  categories,
  route,
  showHiddenFeeds,
  accountMatches,
}) {
  const protectedIds = new Set(
    getProtectedFeedIds({ route, feeds, showHiddenFeeds, accountMatches }),
  );
  const categoryKey = getProtectedCategoryKey({
    route,
    categories,
    feeds,
    showHiddenFeeds,
    accountMatches,
  });
  if (!categoryKey) return protectedIds;
  const feedById = new Map(feeds.map((feed) => [String(feed.id), feed]));
  for (const rawId of session.retainedFeedIds || []) {
    const id = String(rawId);
    const feed = feedById.get(id);
    if (
      feed &&
      isFeedVisible(feed, showHiddenFeeds) &&
      feedMatchesCategoryKey(feed, categoryKey)
    ) {
      protectedIds.add(id);
    }
  }
  return protectedIds;
}

function canCleanSession(session, data = {}) {
  const {
    accountId = session?.accountId,
    filter = "all",
    mode = UNREAD_FEED_VISIBILITY.session,
    countsReady = true,
    accountMatches = true,
  } = data;
  if (!session || !session.active || !session.initialized) return false;
  if (!countsReady || !accountMatches) return false;
  if (filter !== "unread") return false;
  if (normalizeUnreadFeedVisibility(mode) !== UNREAD_FEED_VISIBILITY.session) {
    return false;
  }
  if (
    session.accountId !== null &&
    accountId !== null &&
    session.accountId !== accountId
  ) {
    return false;
  }
  return true;
}

export function getCleanableFeedIds(session, data = {}) {
  if (!canCleanSession(session, data)) return [];
  const {
    feeds = [],
    categories = [],
    counts = {},
    route,
    showHiddenFeeds = false,
    accountMatches = true,
  } = data;
  const feedById = new Map(feeds.map((feed) => [String(feed.id), feed]));
  const protectedIds = getCleanupProtectedIds({
    session,
    feeds,
    categories,
    route,
    showHiddenFeeds,
    accountMatches,
  });
  const result = [];
  const seen = new Set();
  for (const rawId of session.retainedFeedIds || []) {
    const id = String(rawId);
    if (seen.has(id)) continue;
    seen.add(id);
    const feed = feedById.get(id);
    if (!feed || !isFeedVisible(feed, showHiddenFeeds)) continue;
    if (protectedIds.has(id)) continue;
    if ((counts?.[id] ?? 0) <= 0) result.push(id);
  }
  return result;
}

export function cleanFeedReadingSession(session, data = {}) {
  const { expectedGeneration } = data;
  if (
    expectedGeneration !== undefined &&
    expectedGeneration !== session?.generation
  ) {
    return null;
  }
  if (!canCleanSession(session, data)) return null;
  const {
    feeds = [],
    categories = [],
    counts = {},
    route,
    showHiddenFeeds = false,
    accountMatches = true,
  } = data;
  const feedById = new Map(feeds.map((feed) => [String(feed.id), feed]));
  const protectedIds = getCleanupProtectedIds({
    session,
    feeds,
    categories,
    route,
    showHiddenFeeds,
    accountMatches,
  });
  const previous = [];
  const previousSet = new Set();
  for (const rawId of session.retainedFeedIds || []) {
    const id = String(rawId);
    if (previousSet.has(id)) continue;
    previousSet.add(id);
    previous.push(id);
  }
  const retainedFeedIds = previous.filter((id) => {
    const feed = feedById.get(id);
    if (!feed || !isFeedVisible(feed, showHiddenFeeds)) return false;
    if (protectedIds.has(id)) return true;
    return (counts?.[id] ?? 0) > 0;
  });
  const nextSet = new Set(retainedFeedIds);
  const removedIds = previous.filter((id) => !nextSet.has(id));
  if (!removedIds.length) return { session, removedIds: [] };
  return {
    session: { ...session, retainedFeedIds },
    removedIds,
  };
}

// One reducer drives entering/leaving the unread view, account/mode switches,
// route protection, authoritative DB snapshots and optimistic count updates.
// Authoritative snapshots are the only events allowed to prune deleted/hidden
// members; ordinary count updates can only add newly unread feeds.
export function reduceFeedReadingSession(
  session = createFeedReadingSession(),
  event = {},
) {
  const {
    kind = "view",
    accountId = session.accountId,
    mode = session.mode,
    filter = "all",
    route = { type: "all" },
    previousRoute = null,
    feeds = [],
    counts = {},
    showHiddenFeeds = false,
    version = null,
    authoritative = false,
    accountMatches = true,
    countsReady = true,
  } = event;
  const normalizedMode = normalizeUnreadFeedVisibility(mode);
  const normalizedRoute = normalizeFeedRoute(route);
  const normalizedPreviousRoute = previousRoute
    ? normalizeFeedRoute(previousRoute)
    : null;

  let base = session;
  let reset = false;
  if (accountId !== session.accountId) {
    base = createFeedReadingSession({
      accountId: accountId ?? null,
      mode: normalizedMode,
      generation: session.generation,
    });
    reset = true;
  } else if (normalizedMode !== session.mode) {
    base = { ...session, mode: normalizedMode };
    reset = true;
  }
  if (reset) {
    base = {
      ...base,
      active: false,
      initialized: false,
      retainedFeedIds: [],
      snapshotVersion: 0,
    };
  }

  let nextGeneration = session.generation + (reset ? 1 : 0);
  const shouldBeActive =
    filter === "unread" &&
    normalizedMode === UNREAD_FEED_VISIBILITY.session;

  if (!shouldBeActive) {
    const hadActiveSession =
      base.active || base.initialized || base.retainedFeedIds.length > 0;
    if (hadActiveSession) {
      nextGeneration = Math.max(nextGeneration, base.generation + 1);
    }
    const next = {
      ...base,
      generation: nextGeneration,
      active: false,
      initialized: false,
      retainedFeedIds: hadActiveSession ? [] : base.retainedFeedIds,
    };
    return sessionEqual(session, next) ? session : next;
  }

  if (!base.active) {
    nextGeneration = Math.max(nextGeneration, session.generation + 1);
    base = {
      ...base,
      active: true,
      initialized: false,
      retainedFeedIds: [],
      snapshotVersion: 0,
    };
  }

  if (
    authoritative &&
    version !== null &&
    version !== undefined &&
    version < base.snapshotVersion
  ) {
    const next = { ...base, generation: nextGeneration };
    return sessionEqual(session, next) ? session : next;
  }

  const feedList = feeds || [];
  const feedById = new Map(
    feedList.map((feed) => [String(feed.id), feed]),
  );
  const visibleFeeds = feedList.filter((feed) =>
    isFeedVisible(feed, showHiddenFeeds),
  );
  const retained = new Set(
    (base.retainedFeedIds || []).map((id) => String(id)),
  );

  if (authoritative) {
    for (const id of [...retained]) {
      const feed = feedById.get(id);
      if (!feed || !isFeedVisible(feed, showHiddenFeeds)) retained.delete(id);
    }
  } else if (
    kind === "settings" &&
    !showHiddenFeeds &&
    feedList.length > 0
  ) {
    for (const id of [...retained]) {
      const feed = feedById.get(id);
      if (!feed || !isFeedVisible(feed, showHiddenFeeds)) retained.delete(id);
    }
  }

  // Any visible feed with a real positive unread count is part of the session.
  for (const feed of visibleFeeds) {
    const id = String(feed.id);
    if ((counts?.[id] ?? 0) > 0) retained.add(id);
  }

  // Protect the real, visible feed in the current route. A selected category
  // only protects its header, not every zero-count feed inside it.
  const protectedIds = getProtectedFeedIds({
    route: normalizedRoute,
    feeds: feedList,
    showHiddenFeeds,
    accountMatches,
  });
  for (const id of protectedIds) {
    const feed = feedById.get(id);
    if (feed && isFeedVisible(feed, showHiddenFeeds)) retained.add(id);
  }

  let retainedFeedIds;
  if (feedList.length > 0 || authoritative) {
    const seen = new Set();
    retainedFeedIds = [];
    for (const feed of feedList) {
      const id = String(feed.id);
      if (retained.has(id) && !seen.has(id)) {
        seen.add(id);
        retainedFeedIds.push(id);
      }
    }
    if (!authoritative) {
      const existing = new Set(
        (base.retainedFeedIds || []).map((id) => String(id)),
      );
      for (const id of retained) {
        if (!seen.has(id) && existing.has(id)) {
          seen.add(id);
          retainedFeedIds.push(id);
        }
      }
    }
  } else {
    retainedFeedIds = [...retained];
  }

  // Switching away from a fully-read selected feed is an explicit navigation
  // away from that completed state. Keep the newly selected feed (even when
  // it is also zero) and every positive feed, but drop other zero-unread
  // members so completed feeds do not accumulate while navigating.
  if (
    kind === "route" &&
    base.initialized &&
    countsReady &&
    normalizedPreviousRoute?.type === "feed" &&
    normalizedRoute.type === "feed" &&
    normalizedPreviousRoute.feedId !== normalizedRoute.feedId
  ) {
    const previousId = String(normalizedPreviousRoute.feedId);
    const previousFeed = feedById.get(previousId);
    const previousWasSelectedRead =
      previousFeed &&
      isFeedVisible(previousFeed, showHiddenFeeds) &&
      (counts?.[previousId] ?? 0) <= 0 &&
      (base.retainedFeedIds || []).some(
        (id) => String(id) === previousId,
      );
    if (previousWasSelectedRead) {
      const keepZero = new Set(protectedIds);
      retainedFeedIds = retainedFeedIds.filter(
        (id) => (counts?.[id] ?? 0) > 0 || keepZero.has(id),
      );
    }
  }

  const next = {
    ...base,
    generation: nextGeneration,
    mode: normalizedMode,
    active: true,
    initialized: base.initialized || authoritative,
    retainedFeedIds:
      base.retainedFeedIds.length === retainedFeedIds.length &&
      base.retainedFeedIds.every((id, index) => id === retainedFeedIds[index])
        ? base.retainedFeedIds
        : retainedFeedIds,
    snapshotVersion:
      authoritative && version !== null && version !== undefined
        ? Math.max(base.snapshotVersion || 0, version)
        : base.snapshotVersion,
  };
  return sessionEqual(session, next) ? session : next;
}

export function buildFeedGroups({
  filteredFeeds = [],
  categories = [],
  feeds = [],
  filter = "all",
  mode = UNREAD_FEED_VISIBILITY.session,
  route,
  showHiddenFeeds = false,
  accountMatches = true,
} = {}) {
  const groups = new Map();
  for (const feed of filteredFeeds) {
    const key = String(feed.categoryId || "uncategorized");
    if (!groups.has(key)) {
      const category = categories.find(
        (item) => String(item.id) === key,
      );
      groups.set(key, {
        id: key,
        title: category ? category.title : "未分类",
        isActive: false,
        feeds: [],
      });
    }
    groups.get(key).feeds.push(feed);
  }
  if (
    filter === "unread" &&
    normalizeUnreadFeedVisibility(mode) === UNREAD_FEED_VISIBILITY.session
  ) {
    const protectedKey = getProtectedCategoryKey({
      route,
      categories,
      feeds,
      showHiddenFeeds,
      accountMatches,
    });
    if (protectedKey && !groups.has(protectedKey)) {
      const category = categories.find(
        (item) => String(item.id) === protectedKey,
      );
      groups.set(protectedKey, {
        id: protectedKey,
        title: category ? category.title : "未分类",
        isActive: false,
        feeds: [],
      });
    }
  }
  return Array.from(groups.values()).sort((left, right) =>
    left.title.localeCompare(right.title),
  );
}

export function isFeedReadComplete({ count = 0, filter = "all", mode } = {}) {
  return (
    filter === "unread" &&
    normalizeUnreadFeedVisibility(mode) === UNREAD_FEED_VISIBILITY.session &&
    !(count > 0)
  );
}
