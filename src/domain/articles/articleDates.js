// Canonical article date keys keep IndexedDB compound-index ordering identical
// to chronological ordering. Miniflux-compatible RFC3339 values are normalized
// to a fixed-width UTC ISO string; invalid/missing values fall back to the
// sibling date and finally to a deterministic epoch sentinel so records stay
// indexed and are never silently dropped from sorted lists.

export const ARTICLE_DATE_FIELDS = ["published_at", "created_at"];
export const FALLBACK_ARTICLE_DATE = "1970-01-01T00:00:00.000Z";

export function parseArticleDate(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.getTime();
  }
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

function toIso(ms) {
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

export function normalizeArticleDate(value, fallback = null) {
  const ms = parseArticleDate(value);
  if (ms !== null) {
    const iso = toIso(ms);
    if (iso) return iso;
  }
  const fallbackMs = parseArticleDate(fallback);
  if (fallbackMs !== null) {
    const iso = toIso(fallbackMs);
    if (iso) return iso;
  }
  return FALLBACK_ARTICLE_DATE;
}

export function isCanonicalArticleDate(value) {
  if (typeof value !== "string") return false;
  const ms = parseArticleDate(value);
  return ms !== null && toIso(ms) === value;
}

// Returns the same object when both fields are already canonical so unchanged
// records keep their identity and no unnecessary write is issued.
export function withNormalizedArticleDates(article) {
  const published_at = normalizeArticleDate(
    article.published_at,
    article.created_at,
  );
  const created_at = normalizeArticleDate(article.created_at, published_at);
  if (
    published_at === article.published_at &&
    created_at === article.created_at
  ) {
    return article;
  }
  return { ...article, published_at, created_at };
}
