export const READING_SESSION_PAGE_SIZE = 30;

// P1: when read entries leave the current unread reading session.
export const READ_SESSION_CLEANUP = {
  immediate: "immediate",
  onLeave: "onLeave",
  onRefresh: "onRefresh",
};

export function buildReadingScopeKey({
  accountId = null,
  feedId = null,
  categoryId = null,
  filter = "all",
  sortField = "published_at",
  sortDirection = "desc",
  showHiddenFeeds = false,
} = {}) {
  return JSON.stringify([
    accountId ?? null,
    feedId ?? null,
    categoryId ?? null,
    filter,
    sortField,
    sortDirection,
    Boolean(showHiddenFeeds),
  ]);
}

export function createReadingSession(overrides = {}) {
  return {
    scopeKey: null,
    generation: 0,
    refreshToken: 0,
    appliedRefreshToken: -1,
    refreshing: false,
    entryIds: [],
    cursor: null,
    pagesLoaded: 0,
    hasMore: true,
    selectedEntryId: null,
    scrollAnchor: null,
    pendingCount: 0,
    revision: 0,
    ...overrides,
  };
}

export function makeArticleCursor(article, sortField = "published_at") {
  if (!article) return null;
  return { field: sortField, value: article[sortField], id: article.id };
}

function compareSortValues(left, right) {
  if (left === right) return 0;
  if (left === undefined || left === null) return -1;
  if (right === undefined || right === null) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

// Negative: article comes before the cursor in list order; positive: after.
export function compareArticleToCursor(
  article,
  cursor,
  sortDirection = "desc",
  sortField = "published_at",
) {
  if (!cursor) return 1;
  const direction = sortDirection === "asc" ? 1 : -1;
  const byValue = compareSortValues(article?.[sortField], cursor.value);
  if (byValue !== 0) return byValue * direction;
  return ((article?.id ?? 0) - (cursor.id ?? 0)) * direction;
}

export function isArticleAfterCursor(
  article,
  cursor,
  sortDirection = "desc",
  sortField = "published_at",
) {
  if (!cursor) return true;
  return compareArticleToCursor(article, cursor, sortDirection, sortField) > 0;
}

function uniqueArticles(articles) {
  const seen = new Set();
  const result = [];
  for (const article of articles || []) {
    if (!article || seen.has(article.id)) continue;
    seen.add(article.id);
    result.push(article);
  }
  return result;
}

function sameEntryIds(left, right) {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  );
}

function nextRevision(session, entryIds) {
  return sameEntryIds(session.entryIds, entryIds)
    ? session.revision
    : session.revision + 1;
}

// Background sync must not move the list: count only entries that would be
// inserted before the current head of the session.
export function countPendingArticles(
  topArticles,
  entryIds,
  sessionArticles,
  sortField = "published_at",
  sortDirection = "desc",
) {
  const head = sessionArticles?.[0];
  if (!head) return 0;
  const headCursor = makeArticleCursor(head, sortField);
  const known = new Set(entryIds);
  let count = 0;
  for (const article of uniqueArticles(topArticles)) {
    if (known.has(article.id)) continue;
    if (
      compareArticleToCursor(article, headCursor, sortDirection, sortField) < 0
    ) {
      count += 1;
    }
  }
  return count;
}

// Separates the visible session (entryIds order) from the real article state.
// result: { scopeKey, generation, refreshToken, requestedPage, retained: [id, article][],
//           top: { articles, isMore }, next: { articles, isMore } | null }
export function applyReadingSessionResult(session, result, context = {}) {
  if (!result || !result.scopeKey) return null;
  // The caller knows the scope it currently renders; a result for another
  // scope is a late answer from a session that has already been replaced.
  if (context.scopeKey !== undefined && result.scopeKey !== context.scopeKey) {
    return null;
  }
  const {
    filter = "all",
    sortField = "published_at",
    sortDirection = "desc",
    cleanupMode = READ_SESSION_CLEANUP.onRefresh,
    pageSize = READING_SESSION_PAGE_SIZE,
    currentArticles = [],
  } = context;

  const sameScope = session.scopeKey === result.scopeKey;
  if (sameScope && result.generation !== session.generation) return null;

  const top = result.top || { articles: [], isMore: false };
  const topArticles = uniqueArticles(top.articles).slice(0, pageSize);
  const retainedById = new Map(result.retained || []);
  // sessionIds lists the ids the query actually read. Entries added to the
  // session after the query started are kept with their current object; only
  // ids that were read and are missing from the database count as deleted.
  const queriedIds = result.sessionIds ? new Set(result.sessionIds) : null;
  const currentById = new Map();
  if (sameScope) {
    session.entryIds.forEach((id, index) => {
      if (currentArticles[index]?.id === id) currentById.set(id, currentArticles[index]);
    });
  }
  const resolveEntry = (id) => {
    const fresh = retainedById.get(id);
    if (fresh) return fresh;
    if (queriedIds && !queriedIds.has(id)) return currentById.get(id) ?? null;
    return null;
  };
  const aliveIds = sameScope ? session.entryIds.filter((id) => resolveEntry(id)) : [];
  const isRefresh =
    sameScope && result.refreshToken !== session.appliedRefreshToken;
  const isAppend =
    sameScope && !isRefresh && result.requestedPage > session.pagesLoaded;

  // New scope or explicit refresh: rebuild the session from the first page.
  if (!sameScope || isRefresh) {
    const entryIds = topArticles.map(({ id }) => id);
    return {
      rebuilt: true,
      articles: topArticles,
      session: {
        ...session,
        scopeKey: result.scopeKey,
        generation: sameScope ? session.generation : session.generation + 1,
        appliedRefreshToken: result.refreshToken,
        refreshing: false,
        entryIds,
        cursor: makeArticleCursor(topArticles.at(-1), sortField),
        pagesLoaded: 1,
        hasMore: Boolean(top.isMore),
        pendingCount: 0,
        revision: nextRevision(session, entryIds),
      },
    };
  }

  // An empty session (first load or an empty unread list) adopts new entries.
  if (session.entryIds.length === 0 && topArticles.length > 0) {
    const entryIds = topArticles.map(({ id }) => id);
    return {
      rebuilt: true,
      articles: topArticles,
      session: {
        ...session,
        appliedRefreshToken: result.refreshToken,
        refreshing: false,
        entryIds,
        cursor: makeArticleCursor(topArticles.at(-1), sortField),
        pagesLoaded: 1,
        hasMore: Boolean(top.isMore),
        pendingCount: 0,
        revision: nextRevision(session, entryIds),
      },
    };
  }

  // Pagination: append after the stable cursor, deduplicated by article id.
  if (isAppend) {
    const next = result.next || { articles: [], isMore: false };
    const known = new Set(session.entryIds);
    const nextArticles = uniqueArticles(next.articles);
    const appended = nextArticles
      .filter(({ id }) => !known.has(id))
      .slice(0, pageSize);
    const kept = aliveIds.map((id) => resolveEntry(id));
    const articles = [...kept, ...appended];
    const entryIds = articles.map(({ id }) => id);
    const cursorArticle = appended.at(-1) ?? nextArticles.at(-1) ?? null;
    return {
      rebuilt: false,
      articles,
      session: {
        ...session,
        refreshing: false,
        entryIds,
        cursor: cursorArticle
          ? makeArticleCursor(cursorArticle, sortField)
          : session.cursor,
        pagesLoaded: Math.max(session.pagesLoaded, result.requestedPage),
        hasMore: Boolean(next.isMore),
        pendingCount: countPendingArticles(
          topArticles,
          entryIds,
          articles,
          sortField,
          sortDirection,
        ),
        revision: nextRevision(session, entryIds),
      },
    };
  }

  // Background changes: keep order, drop deleted records, patch real state.
  let articles = aliveIds.map((id) => resolveEntry(id));
  if (filter === "starred") {
    // Preserve the original starred-view behaviour for unstarred entries.
    articles = articles.filter(({ starred }) => starred === 1);
  } else if (
    filter === "unread" &&
    cleanupMode === READ_SESSION_CLEANUP.immediate
  ) {
    articles = articles.filter(({ status }) => status !== "read");
  }
  const entryIds = articles.map(({ id }) => id);
  return {
    rebuilt: false,
    articles,
    session: {
      ...session,
      refreshing: false,
      entryIds,
      pendingCount: countPendingArticles(
        topArticles,
        entryIds,
        articles,
        sortField,
        sortDirection,
      ),
      revision: nextRevision(session, entryIds),
    },
  };
}

// P1 onLeave: the article just left is removed when it is already read.
export function leaveReadingSessionEntry(
  session,
  articles,
  nextSelectedId,
  cleanupMode = READ_SESSION_CLEANUP.onRefresh,
  filter = "all",
) {
  const previousId = session.selectedEntryId;
  if (cleanupMode !== READ_SESSION_CLEANUP.onLeave || filter !== "unread") {
    return null;
  }
  if (previousId === null || previousId === undefined) return null;
  if (previousId === nextSelectedId) return null;
  const index = session.entryIds.indexOf(previousId);
  if (index < 0) return null;
  const article = articles[index];
  if (!article || article.status !== "read") return null;
  return {
    entryIds: session.entryIds.filter((id) => id !== previousId),
    articles: articles.filter((_, itemIndex) => itemIndex !== index),
  };
}


// ---------------------------------------------------------------------------
// Split live-query reducers (used by ArticleList). The original combined
// applyReadingSessionResult above stays available for compatibility/tests.
// ---------------------------------------------------------------------------

function currentArticleMap(session, currentArticles) {
  const map = new Map();
  for (const article of currentArticles || []) {
    if (article && article.id !== undefined) map.set(article.id, article);
  }
  return map;
}

// Patch already-loaded session entries in place (status/starred/content) and
// drop records that were really deleted from IndexedDB.
export function applyReadingSessionRetained(session, result, context = {}) {
  if (!result || !result.scopeKey) return null;
  if (context.scopeKey !== undefined && result.scopeKey !== context.scopeKey) {
    return null;
  }
  if (session.scopeKey !== result.scopeKey) return null;
  if (result.generation !== session.generation) return null;
  const {
    filter = "all",
    cleanupMode = READ_SESSION_CLEANUP.onRefresh,
    currentArticles = [],
  } = context;
  const retainedById = new Map(result.retained || []);
  const queriedIds = result.sessionIds ? new Set(result.sessionIds) : null;
  const currentById = currentArticleMap(session, currentArticles);
  const resolveEntry = (id) => {
    const fresh = retainedById.get(id);
    if (fresh) return fresh;
    if (queriedIds && !queriedIds.has(id)) {
      return currentById.get(id) ?? null;
    }
    return null;
  };
  let articles = session.entryIds.map((id) => resolveEntry(id)).filter(Boolean);
  if (filter === "starred") {
    articles = articles.filter(({ starred }) => starred === 1);
  } else if (
    filter === "unread" &&
    cleanupMode === READ_SESSION_CLEANUP.immediate
  ) {
    articles = articles.filter(({ status }) => status !== "read");
  }
  const entryIds = articles.map(({ id }) => id);
  const entryIdsChanged = !sameEntryIds(session.entryIds, entryIds);
  const source = currentArticles || [];
  const articlesUnchanged =
    articles.length === source.length &&
    articles.every((article, index) => article === source[index]);
  return {
    scopeKey: session.scopeKey,
    rebuilt: false,
    articles,
    entryIdsChanged,
    changed: entryIdsChanged || !articlesUnchanged,
    session: entryIdsChanged
      ? { ...session, entryIds, revision: session.revision + 1 }
      : session,
  };
}

// Rebuild the visible session from the first page (new scope, explicit refresh,
// or adopting the first articles after an empty list).
export function applyReadingSessionTop(session, result, context = {}) {
  if (!result || !result.scopeKey) return null;
  if (context.scopeKey !== undefined && result.scopeKey !== context.scopeKey) {
    return null;
  }
  const {
    sortField = "published_at",
    pageSize = READING_SESSION_PAGE_SIZE,
    currentArticles = [],
  } = context;
  const sameScope = session.scopeKey === result.scopeKey;
  if (sameScope && result.generation !== session.generation) return null;
  const top = result.top || { articles: [], isMore: false };
  const topArticles = uniqueArticles(top.articles).slice(0, pageSize);
  const isRefresh = sameScope && result.refreshToken !== session.appliedRefreshToken;
  const shouldRebuild =
    !sameScope ||
    isRefresh ||
    (session.entryIds.length === 0 && topArticles.length > 0);
  if (!shouldRebuild) {
    return {
      scopeKey: result.scopeKey,
      rebuilt: false,
      articles: currentArticles,
      entryIdsChanged: false,
      changed: false,
      session,
    };
  }
  const entryIds = topArticles.map(({ id }) => id);
  return {
    scopeKey: result.scopeKey,
    rebuilt: true,
    articles: topArticles,
    entryIdsChanged: !sameEntryIds(session.entryIds, entryIds),
    changed: true,
    session: {
      ...session,
      scopeKey: result.scopeKey,
      generation: sameScope ? session.generation : session.generation + 1,
      appliedRefreshToken: result.refreshToken,
      refreshing: false,
      entryIds,
      cursor: makeArticleCursor(topArticles.at(-1), sortField),
      pagesLoaded: 1,
      hasMore: Boolean(top.isMore),
      pendingCount: 0,
      revision: nextRevision(session, entryIds),
    },
  };
}

// Append the next cursor page without re-reading already loaded records.
export function applyReadingSessionNext(session, result, context = {}) {
  if (!result || !result.scopeKey) return null;
  if (context.scopeKey !== undefined && result.scopeKey !== context.scopeKey) {
    return null;
  }
  if (session.scopeKey !== result.scopeKey) return null;
  if (result.generation !== session.generation) return null;
  if (result.refreshToken !== session.appliedRefreshToken) return null;
  const {
    sortField = "published_at",
    pageSize = READING_SESSION_PAGE_SIZE,
    currentArticles = [],
  } = context;
  const requestedPage = result.requestedPage;
  if (!(requestedPage > session.pagesLoaded)) {
    return {
      scopeKey: result.scopeKey,
      rebuilt: false,
      articles: currentArticles,
      entryIdsChanged: false,
      changed: false,
      session,
    };
  }
  const next = result.next || { articles: [], isMore: false };
  const known = new Set(session.entryIds);
  const nextArticles = uniqueArticles(next.articles);
  const appended = nextArticles
    .filter(({ id }) => !known.has(id))
    .slice(0, pageSize);
  const currentById = new Map(
    (currentArticles || []).map((article) => [article.id, article]),
  );
  const kept = session.entryIds
    .map((id) => currentById.get(id))
    .filter(Boolean);
  const articles = [...kept, ...appended];
  const entryIds = articles.map(({ id }) => id);
  const cursorArticle = appended.at(-1) ?? nextArticles.at(-1) ?? null;
  return {
    scopeKey: result.scopeKey,
    rebuilt: false,
    articles,
    entryIdsChanged: !sameEntryIds(session.entryIds, entryIds),
    changed: true,
    session: {
      ...session,
      refreshing: false,
      entryIds,
      cursor: cursorArticle
        ? makeArticleCursor(cursorArticle, sortField)
        : session.cursor,
      pagesLoaded: Math.max(session.pagesLoaded, requestedPage),
      hasMore: Boolean(next.isMore),
      revision: nextRevision(session, entryIds),
    },
  };
}

// Update only the pending-new-articles hint from a lightweight head window.
export function applyReadingSessionHead(session, result, context = {}) {
  if (!result || !result.scopeKey) return null;
  if (context.scopeKey !== undefined && result.scopeKey !== context.scopeKey) {
    return null;
  }
  if (session.scopeKey !== result.scopeKey) return null;
  if (result.generation !== session.generation) return null;
  if (result.refreshToken !== session.appliedRefreshToken) return null;
  const {
    sortField = "published_at",
    sortDirection = "desc",
    currentArticles = [],
  } = context;
  const headRows = result.top?.articles || [];
  const pendingCount = countPendingArticles(
    headRows,
    session.entryIds,
    currentArticles,
    sortField,
    sortDirection,
  );
  if (pendingCount === session.pendingCount) {
    return {
      scopeKey: result.scopeKey,
      rebuilt: false,
      articles: currentArticles,
      entryIdsChanged: false,
      changed: false,
      session,
    };
  }
  return {
    scopeKey: result.scopeKey,
    rebuilt: false,
    articles: currentArticles,
    entryIdsChanged: false,
    changed: true,
    session: { ...session, pendingCount },
  };
}
export function isReadingSessionEmpty(session) {
  return !session || session.entryIds.length === 0;
}