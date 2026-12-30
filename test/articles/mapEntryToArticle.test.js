import test from "node:test";
import assert from "node:assert/strict";

import { mapEntryToArticle } from "../../src/domain/articles/mapEntryToArticle.js";

test("maps a Miniflux entry to the stored article shape", () => {
  const article = mapEntryToArticle({
    id: 42,
    feed: { id: 7 },
    title: "Example",
    author: "Author",
    url: "https://example.com/article",
    content: "<p>Body</p>",
    status: "unread",
    starred: true,
    published_at: "2026-01-01T00:00:00.000Z",
    created_at: "2026-01-01T00:01:00.000Z",
    reading_time: 3,
    enclosures: null,
  });

  assert.deepEqual(article, {
    id: 42,
    feedId: 7,
    title: "Example",
    author: "Author",
    url: "https://example.com/article",
    content: "<p>Body</p>",
    status: "unread",
    starred: 1,
    published_at: "2026-01-01T00:00:00.000Z",
    created_at: "2026-01-01T00:01:00.000Z",
    reading_time: 3,
    enclosures: [],
  });
});

test("supports entry responses that expose feed_id directly", () => {
  const article = mapEntryToArticle({ id: 1, feed_id: 9, starred: false });

  assert.equal(article.feedId, 9);
  assert.equal(article.starred, 0);
});
test("normalizes mixed date formats, missing and invalid dates deterministically", () => {
  const mixed = mapEntryToArticle({
    id: 3,
    feed_id: 2,
    published_at: "2026-01-01T08:00:00+08:00",
    created_at: "2025-12-31T23:30:00-05:00",
  });
  assert.equal(mixed.published_at, "2026-01-01T00:00:00.000Z");
  assert.equal(mixed.created_at, "2026-01-01T04:30:00.000Z");
  const fallback = mapEntryToArticle({
    id: 4,
    feed_id: 2,
    published_at: undefined,
    created_at: "2026-02-02T00:00:00Z",
  });
  assert.equal(fallback.published_at, "2026-02-02T00:00:00.000Z");
  assert.equal(fallback.created_at, "2026-02-02T00:00:00.000Z");
  const invalid = mapEntryToArticle({
    id: 5,
    feed_id: 2,
    published_at: "not-a-date",
    created_at: null,
  });
  assert.equal(invalid.published_at, "1970-01-01T00:00:00.000Z");
  assert.equal(invalid.created_at, "1970-01-01T00:00:00.000Z");
});
