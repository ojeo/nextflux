import Dexie, { cmp as compareIndexKeys } from "dexie";
import { db } from "@/db/database.js";
import { reportError } from "@/lib/errors.js";
import { isArticleAfterCursor } from "@/domain/articles/readingSession.js";
import { withNormalizedArticleDates } from "@/domain/articles/articleDates.js";

// Scope sizes up to this threshold merge one ordered per-feed stream per feed.
// Larger scopes use the global status/starred index and filter feedId from the
// trailing key component. Benchmarks justify the threshold (see docs/perf).
export const ARTICLE_MERGE_FEED_THRESHOLD = 24;

const SORT_FIELDS = new Set(["published_at", "created_at"]);
const STATUS_STREAMS = ["unread", "read"];
const KEY_MIN = Dexie.minKey;
const KEY_MAX = Dexie.maxKey;

const resolveSortField = (sortField) =>
  SORT_FIELDS.has(sortField) ? sortField : "published_at";
const resolveDirection = (sortDirection) =>
  sortDirection === "asc" ? "asc" : "desc";

function normalizeFeedIds(feedIds) {
  const seen = new Set();
  const result = [];
  for (const feedId of feedIds || []) {
    if (feedId === null || feedId === undefined || seen.has(feedId)) continue;
    seen.add(feedId);
    result.push(feedId);
  }
  return result;
}

export const addArticles = (articles) =>
  db.articles.bulkPut(articles.map(withNormalizedArticleDates));

export function markUnreadArticlesAsRead(feedIds) {
  const keys = normalizeFeedIds(feedIds).map((feedId) => ["unread", feedId]);
  if (!keys.length) return Promise.resolve(0);
  return db.articles
    .where("[status+feedId]")
    .anyOf(keys)
    .modify({ status: "read" });
}

export const deleteArticlesByFeedId = (feedId) =>
  db.articles.where("feedId").equals(feedId).delete();

export const getUnreadCount = (feedId) =>
  db.articles.where(["status", "feedId"]).equals(["unread", feedId]).count();

export const getStarredCount = (feedId) =>
  db.articles.where(["starred", "feedId"]).equals([1, feedId]).count();

export function getArticlesCount(feedIds, filter = "all") {
  const ids = normalizeFeedIds(feedIds);
  if (!ids.length) return Promise.resolve(0);
  if (filter === "unread") {
    return db.articles
      .where("[status+feedId]")
      .anyOf(ids.map((feedId) => ["unread", feedId]))
      .count();
  }
  if (filter === "starred") {
    return db.articles
      .where("[starred+feedId]")
      .anyOf(ids.map((feedId) => [1, feedId]))
      .count();
  }
  // "all" is the union of the two real Miniflux statuses; removed tombstones
  // are excluded. Count runs on index keys only (no record deserialization).
  return db.articles
    .where("[status+feedId]")
    .anyOf(ids.flatMap((feedId) => STATUS_STREAMS.map((status) => [status, feedId])))
    .count();
}

// ---------------------------------------------------------------------------
// Scoped ordered query engine
// ---------------------------------------------------------------------------
// Minimal index set added in v13:
//   [feedId+status+published_at+id], [feedId+status+created_at+id]
//   [status+published_at+id+feedId], [starred+published_at+id+feedId]
// Per-feed all/unread queries and small categories merge key-only streams.
// Global default-sort queries read the global compound index. Starred scopes
// with few feeds use the existing [starred+feedId] index and sort the (small)
// candidate set in memory. Large scopes sorted by created_at keep the
// reference orderBy(created_at)+filter path, verified against the reference.

function chooseStrategy(feedIds, filter, sortField) {
  if (filter === "starred") {
    if (feedIds.length <= ARTICLE_MERGE_FEED_THRESHOLD) return "scoped-starred";
    if (sortField === "published_at") return "global-starred";
    return "legacy";
  }
  if (feedIds.length <= ARTICLE_MERGE_FEED_THRESHOLD) return "scoped-status";
  if (sortField === "published_at") return "global-status";
  return "legacy";
}

function makeStream({ indexName, prefix, global, direction, sortField }) {
  const sortPos = global ? 1 : 2;
  const idPos = sortPos + 1;
  return {
    indexName,
    prefix,
    global,
    direction,
    sortField,
    sortPos,
    idPos,
    feedPos: global ? idPos + 1 : -1,
  };
}

function buildStreams(feedIds, filter, sortField, direction, strategy) {
  const streams = [];
  if (strategy === "scoped-status") {
    const statuses = filter === "unread" ? ["unread"] : STATUS_STREAMS;
    for (const feedId of feedIds) {
      for (const status of statuses) {
        streams.push(
          makeStream({
            indexName: `[feedId+status+${sortField}+id]`,
            prefix: [feedId, status],
            global: false,
            direction,
            sortField,
          }),
        );
      }
    }
    return streams;
  }
  if (strategy === "global-status") {
    const statuses = filter === "unread" ? ["unread"] : STATUS_STREAMS;
    for (const status of statuses) {
      streams.push(
        makeStream({
          indexName: "[status+published_at+id+feedId]",
          prefix: [status],
          global: true,
          direction,
          sortField: "published_at",
        }),
      );
    }
    return streams;
  }
  if (strategy === "global-starred") {
    streams.push(
      makeStream({
        indexName: "[starred+published_at+id+feedId]",
        prefix: [1],
        global: true,
        direction,
        sortField: "published_at",
      }),
    );
  }
  return streams;
}

function streamWindowSize(strategy, feedIds, streams, limit) {
  if (strategy === "scoped-status") {
    // Many feeds: fetch a few keys per stream and refill only what is needed.
    return streams.length <= 4 ? Math.max(limit + 1, 16) : 4;
  }
  // Global compound index: a subset of feeds can have a low match rate.
  return feedIds.length <= 64 ? 128 : Math.max(limit + 1, 32);
}

function buildStreamRange(stream, cursor) {
  const { prefix, global, direction } = stream;
  const hasCursor = Boolean(cursor);
  if (direction === "asc") {
    const lower = hasCursor
      ? global
        ? [...prefix, cursor.value, cursor.id, KEY_MAX]
        : [...prefix, cursor.value, cursor.id]
      : global
        ? [...prefix, KEY_MIN, KEY_MIN, KEY_MIN]
        : [...prefix, KEY_MIN, KEY_MIN];
    const upper = global
      ? [...prefix, KEY_MAX, KEY_MAX, KEY_MAX]
      : [...prefix, KEY_MAX, KEY_MAX];
    return { lower, upper, lowerOpen: hasCursor, upperOpen: false };
  }
  const lower = global
    ? [...prefix, KEY_MIN, KEY_MIN, KEY_MIN]
    : [...prefix, KEY_MIN, KEY_MIN];
  const upper = hasCursor
    ? global
      ? [...prefix, cursor.value, cursor.id, KEY_MIN]
      : [...prefix, cursor.value, cursor.id]
    : global
      ? [...prefix, KEY_MAX, KEY_MAX, KEY_MAX]
      : [...prefix, KEY_MAX, KEY_MAX];
  return { lower, upper, lowerOpen: false, upperOpen: hasCursor };
}

function buildStreamRangeBounded(stream, after, until) {
  const base = buildStreamRange(stream, after);
  if (!until) return base;
  if (stream.direction === "desc") {
    const untilLower = stream.global
      ? [...stream.prefix, until.value, until.id, KEY_MIN]
      : [...stream.prefix, until.value, until.id];
    if (compareIndexKeys(base.lower, untilLower) < 0) {
      return { ...base, lower: untilLower, lowerOpen: false };
    }
    return base;
  }
  const untilUpper = stream.global
    ? [...stream.prefix, until.value, until.id, KEY_MAX]
    : [...stream.prefix, until.value, until.id];
  if (compareIndexKeys(base.upper, untilUpper) > 0) {
    return { ...base, upper: untilUpper, upperOpen: false };
  }
  return base;
}

function createKeyReader(stream, initialCursor, windowSize, untilCursor = null) {
  let after = initialCursor;
  let queue = [];
  let queueIndex = 0;
  let finished = false;
  let exhaustedAfterQueue = false;

  const refill = async () => {
    if (finished) return false;
    const range = buildStreamRangeBounded(stream, after, untilCursor);
    let collection = db.articles
      .where(stream.indexName)
      .between(range.lower, range.upper, !range.lowerOpen, !range.upperOpen);
    if (stream.direction === "desc") collection = collection.reverse();
    const keys = await collection.limit(windowSize).keys();
    queue = keys;
    queueIndex = 0;
    if (!keys.length) {
      finished = true;
      return false;
    }
    const last = keys[keys.length - 1];
    after = { value: last[stream.sortPos], id: last[stream.idPos] };
    if (keys.length < windowSize) exhaustedAfterQueue = true;
    return true;
  };

  return {
    async next() {
      if (queueIndex >= queue.length) {
        if (exhaustedAfterQueue) {
          finished = true;
          exhaustedAfterQueue = false;
          return null;
        }
        if (!(await refill())) return null;
      }
      return queue[queueIndex++] ?? null;
    },
  };
}

function compareKeyValues(left, right) {
  if (left === right) return 0;
  if (left === undefined || left === null) return -1;
  if (right === undefined || right === null) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareStreamKeys(left, right, stream) {
  const byValue = compareKeyValues(
    left[stream.sortPos],
    right[stream.sortPos],
  );
  const ascending =
    byValue !== 0
      ? byValue
      : compareKeyValues(left[stream.idPos], right[stream.idPos]);
  return stream.direction === "desc" ? -ascending : ascending;
}

function compareArticleOrder(left, right, direction, sortField) {
  const byValue = compareKeyValues(left?.[sortField], right?.[sortField]);
  const ascending =
    byValue !== 0
      ? byValue
      : compareKeyValues(left?.id, right?.id);
  return direction === "desc" ? -ascending : ascending;
}

function articleMatchesScope(article, feedIdSet, filter) {
  if (!article) return false;
  if (!feedIdSet.has(article.feedId)) return false;
  if (article.status === "removed") return false;
  if (filter === "unread") return article.status === "unread";
  if (filter === "starred") return article.starred === 1;
  return true;
}

// Reference fallback for large scopes sorted by created_at. Correct for every
// filter/direction and matches the pre-optimization query semantics.
function queryLegacyArticles(feedIds, filter, cursor, limit, direction, sortField) {
  const feedIdSet = new Set(feedIds);
  let collection = db.articles.orderBy(sortField);
  if (direction === "desc") collection = collection.reverse();
  return collection
    .filter(
      (article) =>
        articleMatchesScope(article, feedIdSet, filter) &&
        (!cursor || isArticleAfterCursor(article, cursor, direction, sortField)),
    )
    .limit(limit)
    .toArray();
}

// Starred scopes with few feeds: the existing [starred+feedId] index narrows to
// the exact starred set, then the (usually small) candidates are ordered in
// memory by the requested sort field and stable id tie-breaker.
async function queryScopedStarred(feedIds, cursor, limit, direction, sortField) {
  const records = await db.articles
    .where("[starred+feedId]")
    .anyOf(feedIds.map((feedId) => [1, feedId]))
    .toArray();
  const candidates = records.filter(
    (article) =>
      article &&
      article.status !== "removed" &&
      article.starred === 1 &&
      (!cursor || isArticleAfterCursor(article, cursor, direction, sortField)),
  );
  candidates.sort((left, right) =>
    compareArticleOrder(left, right, direction, sortField),
  );
  return candidates.slice(0, limit);
}

async function queryArticlesByCursor(
  feedIds,
  filter,
  cursor,
  limit,
  direction,
  sortField,
) {
  if (!feedIds.length || limit <= 0) return [];
  // A missing cursor value sorts first ascending and last descending.
  if (cursor && (cursor.value === undefined || cursor.value === null)) {
    if (direction === "desc") return [];
    cursor = null;
  }
  const strategy = chooseStrategy(feedIds, filter, sortField);
  if (strategy === "legacy") {
    return queryLegacyArticles(
      feedIds,
      filter,
      cursor,
      limit,
      direction,
      sortField,
    );
  }
  if (strategy === "scoped-starred") {
    return queryScopedStarred(feedIds, cursor, limit, direction, sortField);
  }
  const streams = buildStreams(
    feedIds,
    filter,
    sortField,
    direction,
    strategy,
  );
  if (!streams.length) return [];
  const windowSize = streamWindowSize(strategy, feedIds, streams, limit);
  const readers = streams.map((stream) =>
    createKeyReader(stream, cursor, windowSize),
  );
  const feedIdSet = new Set(feedIds);
  const heads = await Promise.all(readers.map((reader) => reader.next()));
  const seenIds = new Set();
  const results = [];

  while (results.length < limit) {
    const batch = [];
    while (batch.length < limit) {
      let best = -1;
      for (let index = 0; index < heads.length; index += 1) {
        const head = heads[index];
        if (!head) continue;
        if (
          best < 0 ||
          compareStreamKeys(head, heads[best], streams[index]) < 0
        ) {
          best = index;
        }
      }
      if (best < 0) break;
      const key = heads[best];
      const stream = streams[best];
      heads[best] = await readers[best].next();
      const id = key[stream.idPos];
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      if (stream.global && !feedIdSet.has(key[stream.feedPos])) continue;
      batch.push(id);
    }
    if (!batch.length) break;
    const rows = await db.articles.bulkGet(batch);
    for (const article of rows) {
      if (!articleMatchesScope(article, feedIdSet, filter)) continue;
      if (
        cursor &&
        !isArticleAfterCursor(article, cursor, direction, sortField)
      ) {
        continue;
      }
      results.push(article);
      if (results.length === limit) break;
    }
  }
  return results;
}

// Lightweight head window used to keep the "N new articles" hint accurate
// without re-reading full records. Key-stream strategies read only compound
// index keys in a range bounded from the scope top down to the head article.
export async function getArticleHeadRows(
  feedIds,
  filter = "all",
  untilCursor = null,
  limit = 30,
  sortDirection = "desc",
  sortField = "published_at",
) {
  const ids = normalizeFeedIds(feedIds);
  if (!ids.length || limit <= 0) return [];
  if (
    untilCursor &&
    (untilCursor.value === undefined || untilCursor.value === null)
  ) {
    return [];
  }
  const direction = resolveDirection(sortDirection);
  const field = resolveSortField(sortField);
  const strategy = chooseStrategy(ids, filter, field);
  if (strategy === "legacy" || strategy === "scoped-starred") {
    const rows = await queryArticlesByCursor(
      ids,
      filter,
      null,
      limit,
      direction,
      field,
    );
    return rows.map((article) => ({ id: article.id, [field]: article[field] }));
  }
  const streams = buildStreams(ids, filter, field, direction, strategy);
  if (!streams.length) return [];
  const windowSize = streamWindowSize(strategy, ids, streams, limit);
  const readers = streams.map((stream) =>
    createKeyReader(stream, null, windowSize, untilCursor),
  );
  const feedIdSet = new Set(ids);
  const heads = await Promise.all(readers.map((reader) => reader.next()));
  const rows = [];
  const seenIds = new Set();
  while (rows.length < limit) {
    let best = -1;
    for (let index = 0; index < heads.length; index += 1) {
      const head = heads[index];
      if (!head) continue;
      if (
        best < 0 ||
        compareStreamKeys(head, heads[best], streams[index]) < 0
      ) {
        best = index;
      }
    }
    if (best < 0) break;
    const key = heads[best];
    const stream = streams[best];
    heads[best] = await readers[best].next();
    const id = key[stream.idPos];
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    if (stream.global && !feedIdSet.has(key[stream.feedPos])) continue;
    rows.push({ id, [field]: key[stream.sortPos] });
  }
  return rows;
}

export async function getArticlesByPage(
  feedIds,
  filter = "all",
  page = 1,
  pageSize = 30,
  sortDirection = "desc",
  sortField = "published_at",
) {
  const field = resolveSortField(sortField);
  const direction = resolveDirection(sortDirection);
  const ids = normalizeFeedIds(feedIds);
  const offset = Math.max(0, (Math.max(1, page) - 1) * pageSize);
  if (!ids.length || pageSize <= 0) return [];
  // Compatibility path; the app now paginates with getArticlesByCursor.
  if (offset === 0) {
    return queryArticlesByCursor(ids, filter, null, pageSize, direction, field);
  }
  const rows = await queryArticlesByCursor(
    ids,
    filter,
    null,
    offset + pageSize,
    direction,
    field,
  );
  return rows.slice(offset, offset + pageSize);
}

// Stable keyset pagination: continue after the last loaded sort key + id.
// Read-status changes shrink a live unread filter, but never move the cursor,
// so the next page cannot skip entries the way an offset would.
export async function getArticlesByCursor(
  feedIds,
  filter = "all",
  cursor = null,
  limit = 30,
  sortDirection = "desc",
  sortField = "published_at",
) {
  const ids = normalizeFeedIds(feedIds);
  if (!ids.length) return [];
  return queryArticlesByCursor(
    ids,
    filter,
    cursor,
    limit,
    resolveDirection(sortDirection),
    resolveSortField(sortField),
  );
}

export async function getArticleById(id) {
  const article = await db.articles.get(Number.parseInt(id, 10));
  if (!article) return null;
  const feed = await db.feeds.get(article.feedId);
  return { ...article, feed };
}

export async function searchArticles(
  keyword,
  showHiddenFeeds = false,
  sortField = "published_at",
) {
  try {
    const feeds = await db.feeds.toArray();
    const visibleFeedIds = feeds
      .filter((feed) => showHiddenFeeds || !feed.hide_globally)
      .map((feed) => feed.id);
    const articles = await db.articles
      .where("feedId")
      .anyOf(visibleFeedIds)
      .filter(
        (article) =>
          article.title &&
          article.title.toLowerCase().includes(keyword.toLowerCase()),
      )
      .sortBy(sortField);
    return articles.reverse();
  } catch (error) {
    throw reportError(error, "articles.search");
  }
}

export const updateArticleFields = (id, changes) =>
  db.articles.update(id, changes);
export const updateArticleStatuses = (ids, status) =>
  db.articles.where("id").anyOf(ids).modify({ status });
