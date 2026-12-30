import { atom } from "nanostores";
import {
  cleanFeedReadingSession,
  createFeedReadingSession,
  getCleanableFeedIds,
  normalizeFeedId,
  normalizeFeedRoute,
  normalizeUnreadFeedVisibility,
  reduceFeedReadingSession,
  sameFeedRoute,
} from "../domain/feeds/feedReadingSession.js";

// In-memory only. Sessions are scoped to one account/page lifetime and are
// intentionally never written to localStorage, IndexedDB or Miniflux.
export const feedReadingSession = atom(createFeedReadingSession());
export const selectedFeedRoute = atom({
  type: "all",
  feedId: null,
  categoryId: null,
});
export const feedSnapshotReady = atom(false);
export const feedCountsReady = atom(false);

// Tracks the last feed/category pair that received automatic expand + scroll.
// It lives outside FeedItem/FeedsGroup state so a sidebar remount, a count
// update or a background sync cannot trigger a second jump.
let lastAutoLocation = { feedId: null, categoryId: null };

export function claimFeedAutoLocation(feedId, categoryId) {
  const normalizedFeedId = normalizeFeedId(feedId);
  if (normalizedFeedId === null || categoryId === null || categoryId === undefined) {
    return false;
  }
  const normalizedCategoryId = String(categoryId);
  if (
    lastAutoLocation.feedId === normalizedFeedId &&
    lastAutoLocation.categoryId === normalizedCategoryId
  ) {
    return false;
  }
  lastAutoLocation = {
    feedId: normalizedFeedId,
    categoryId: normalizedCategoryId,
  };
  return true;
}

function resetFeedAutoLocation() {
  lastAutoLocation = { feedId: null, categoryId: null };
}

export function setSelectedFeedRoute(route) {
  const next = normalizeFeedRoute(route);
  if (sameFeedRoute(selectedFeedRoute.get(), next)) return;
  if (next.type !== "feed") resetFeedAutoLocation();
  selectedFeedRoute.set(next);
}

export function setFeedSnapshotReady(ready) {
  feedSnapshotReady.set(Boolean(ready));
}

export function setFeedCountsReady(ready) {
  feedCountsReady.set(Boolean(ready));
}

export function applyFeedReadingSessionEvent(event = {}) {
  const current = feedReadingSession.get();
  const next = reduceFeedReadingSession(current, event);
  if (next !== current) feedReadingSession.set(next);
  return next;
}

export function getCleanableReadFeeds(data = {}) {
  return getCleanableFeedIds(feedReadingSession.get(), data);
}

export function cleanReadFeeds(data = {}) {
  const current = feedReadingSession.get();
  const result = cleanFeedReadingSession(current, data);
  if (!result) {
    return { cleaned: false, removedIds: [], session: current };
  }
  if (result.session !== current) feedReadingSession.set(result.session);
  return {
    cleaned: result.removedIds.length > 0,
    removedIds: result.removedIds,
    session: result.session,
  };
}

export function resetFeedReadingSession({
  accountId = null,
  mode = "session",
} = {}) {
  const current = feedReadingSession.get();
  const next = createFeedReadingSession({
    accountId,
    mode: normalizeUnreadFeedVisibility(mode),
    generation: current.generation + 1,
  });
  resetFeedAutoLocation();
  feedReadingSession.set(next);
  return next;
}
