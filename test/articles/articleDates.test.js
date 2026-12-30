import test from "node:test";
import assert from "node:assert/strict";
import {
  FALLBACK_ARTICLE_DATE,
  isCanonicalArticleDate,
  normalizeArticleDate,
  withNormalizedArticleDates,
} from "../../src/domain/articles/articleDates.js";

test("normalizes RFC3339 variants to fixed-width UTC ISO strings", () => {
  assert.equal(normalizeArticleDate("2026-01-01T08:00:00+08:00"), "2026-01-01T00:00:00.000Z");
  assert.equal(normalizeArticleDate("2026-01-01T00:00:00Z"), "2026-01-01T00:00:00.000Z");
  assert.equal(normalizeArticleDate(1767225600000), "2026-01-01T00:00:00.000Z");
  assert.equal(isCanonicalArticleDate("2026-01-01T00:00:00.000Z"), true);
  assert.equal(isCanonicalArticleDate("2026-01-01T00:00:00Z"), false);
  assert.equal(isCanonicalArticleDate(undefined), false);
});

test("falls back to the sibling date and finally a deterministic epoch", () => {
  assert.equal(normalizeArticleDate(undefined, "2026-02-02T00:00:00Z"), "2026-02-02T00:00:00.000Z");
  assert.equal(normalizeArticleDate("invalid", null), FALLBACK_ARTICLE_DATE);
  const normalized = withNormalizedArticleDates({
    id: 1,
    published_at: undefined,
    created_at: "2026-02-02T00:00:00Z",
    content: "<p>unchanged</p>",
  });
  assert.equal(normalized.published_at, "2026-02-02T00:00:00.000Z");
  assert.equal(normalized.created_at, "2026-02-02T00:00:00.000Z");
  assert.equal(normalized.content, "<p>unchanged</p>");
});

test("keeps record identity when both dates are already canonical", () => {
  const record = {
    id: 1,
    published_at: "2026-01-01T00:00:00.000Z",
    created_at: "2026-01-01T00:01:00.000Z",
  };
  assert.equal(withNormalizedArticleDates(record), record);
  const canonical = withNormalizedArticleDates({
    id: 2,
    published_at: "2026-01-01T08:00:00+08:00",
    created_at: "2026-01-01T00:01:00Z",
  });
  assert.notEqual(canonical.published_at, "2026-01-01T08:00:00+08:00");
  assert.equal(canonical.published_at, "2026-01-01T00:00:00.000Z");
  assert.equal(canonical.created_at, "2026-01-01T00:01:00.000Z");
});
