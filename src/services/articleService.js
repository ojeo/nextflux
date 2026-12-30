import {
  updateArticleFields,
  updateArticleStatuses,
  getArticlesByCursor,
  getArticleHeadRows,
  getFeeds,
  getStarredCount,
  getUnreadCount,
} from "@/db/storage.js";
import { updateEntries } from "@/api/resources/entries.js";
import { getArticleFeedIds } from "@/domain/articles/articleScope.js";
import {
  makeArticleCursor,
  READING_SESSION_PAGE_SIZE,
} from "@/domain/articles/readingSession.js";

const remoteUpdate = (operation) =>
  navigator.onLine ? operation() : Promise.resolve();

// Loads one page after the stable cursor (null = first page). Read-status
// changes never invalidate the cursor, and callers deduplicate by article id.
export async function loadArticlePage({
  sourceId,
  type,
  filter,
  settings,
  cursor = null,
  pageSize = READING_SESSION_PAGE_SIZE,
}) {
  const storedFeeds = await getFeeds();
  const feedIds = getArticleFeedIds(storedFeeds, {
    type,
    id: sourceId,
    showHiddenFeeds: settings.showHiddenFeeds,
  });

  // Read the page plus one sentinel; no full collection sort or count.
  const rows = await getArticlesByCursor(
    feedIds,
    filter,
    cursor,
    pageSize + 1,
    settings.sortDirection,
    settings.sortField,
  );
  const articles = rows.slice(0, pageSize);
  return {
    articles,
    isMore: rows.length > pageSize,
    cursor: makeArticleCursor(articles.at(-1), settings.sortField),
  };
}

// Computes the lightweight head rows used for the pending-new-articles hint.
export async function loadArticleHeadRows({
  sourceId,
  type,
  filter,
  settings,
  untilCursor,
  limit = READING_SESSION_PAGE_SIZE,
}) {
  const storedFeeds = await getFeeds();
  const feedIds = getArticleFeedIds(storedFeeds, {
    type,
    id: sourceId,
    showHiddenFeeds: settings.showHiddenFeeds,
  });
  return getArticleHeadRows(
    feedIds,
    filter,
    untilCursor,
    limit,
    settings.sortDirection,
    settings.sortField,
  );
}
export async function persistArticleStatus(article, status) {
  await remoteUpdate(() => updateEntries([article.id], { status }));
  await updateArticleFields(article.id, { status });
  return getUnreadCount(article.feedId);
}

export async function persistArticleStarred(article, starred) {
  await remoteUpdate(() =>
    updateEntries([article.id], { starred: starred === 1 }),
  );
  await updateArticleFields(article.id, { starred });
  return getStarredCount(article.feedId);
}

export async function persistArticlesAsRead(articles) {
  const ids = articles.map(({ id }) => id);
  await remoteUpdate(() => updateEntries(ids, { status: "read" }));
  await updateArticleStatuses(ids, "read");
}