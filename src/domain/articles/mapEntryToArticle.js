import { withNormalizedArticleDates } from "./articleDates.js";

export function mapEntryToArticle(entry) {
  const rawFeedId = entry.feed?.id ?? entry.feed_id;
  const feedId = Number.isFinite(Number(rawFeedId))
    ? Number(rawFeedId)
    : rawFeedId;
  return withNormalizedArticleDates({
    id: entry.id,
    feedId,
    title: entry.title,
    author: entry.author,
    url: entry.url,
    content: entry.content,
    status: entry.status,
    starred: entry.starred ? 1 : 0,
    published_at: entry.published_at,
    created_at: entry.created_at,
    reading_time: entry.reading_time,
    enclosures: entry.enclosures || [],
  });
}