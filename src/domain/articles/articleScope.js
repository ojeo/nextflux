const isVisibleFeed = (feed, showHiddenFeeds) =>
  showHiddenFeeds || !feed.hide_globally;

const parseScopeId = (id) =>
  id === null || id === undefined ? null : Number.parseInt(id, 10);

export function getArticleFeedIds(
  feeds,
  { type = "all", id = null, showHiddenFeeds = false } = {},
) {
  const parsedId = parseScopeId(id);

  return feeds
    .filter((feed) => isVisibleFeed(feed, showHiddenFeeds))
    .filter((feed) => {
      if (type === "feed") return feed.id === parsedId;
      if (type === "category") return feed.categoryId === parsedId;
      return true;
    })
    .map((feed) => feed.id);
}

export function getAffectedFeedIds(
  feeds,
  { type = "all", id = null, showHiddenFeeds = false } = {},
) {
  const parsedId = parseScopeId(id);

  if (type === "feed") {
    return Number.isInteger(parsedId) ? [parsedId] : [];
  }

  const visibleFeeds = feeds.filter((feed) =>
    isVisibleFeed(feed, showHiddenFeeds),
  );

  if (type === "category") {
    if (!Number.isInteger(parsedId)) return [];

    return visibleFeeds
      .filter((feed) => feed.categoryId === parsedId)
      .map((feed) => feed.id);
  }

  return visibleFeeds.map((feed) => feed.id);
}

export function resolveMarkAllReadScope({ feedId, categoryId } = {}) {
  if (feedId !== undefined && feedId !== null && feedId !== "") {
    return { type: "feed", id: feedId };
  }
  if (categoryId !== undefined && categoryId !== null && categoryId !== "") {
    return { type: "category", id: categoryId };
  }
  return { type: "all", id: null };
}

// 弹窗说明必须使用实际操作范围对应的真实未读计数，
// 不能使用当前分页文章数或阅读会话保留的文章数。
export function getScopeUnreadCount(
  feeds,
  unreadCounts,
  options = {},
) {
  const counts = unreadCounts || {};
  return getAffectedFeedIds(feeds, options).reduce((total, feedId) => {
    const count = Number(counts[feedId]);
    return total + (Number.isFinite(count) && count > 0 ? count : 0);
  }, 0);
}
