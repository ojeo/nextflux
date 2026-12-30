import test from "node:test";
import assert from "node:assert/strict";
import {
  applyFeedReadingSessionEvent,
  claimFeedAutoLocation,
  cleanReadFeeds,
  feedReadingSession,
  getCleanableReadFeeds,
  resetFeedReadingSession,
  selectedFeedRoute,
  setSelectedFeedRoute,
} from "../../src/stores/feedReadingSessionStore.js";

const feeds = [
  { id: 1, title: "A", categoryId: 1, hide_globally: false },
  { id: 2, title: "B", categoryId: 1, hide_globally: false },
  { id: 3, title: "C", categoryId: 2, hide_globally: false },
];
const categories = [
  { id: 1, title: "X" },
  { id: 2, title: "Y" },
];

const reset = () => {
  resetFeedReadingSession({ accountId: null, mode: "session" });
  setSelectedFeedRoute({ type: "all" });
};

test("store publishes sessions and rejects stale cleanup generations", () => {
  reset();
  const event = {
    kind: "snapshot",
    accountId: "account-A",
    feeds,
    categories,
    counts: { 1: 2, 2: 1, 3: 3 },
    filter: "unread",
    mode: "session",
    route: { type: "all" },
    showHiddenFeeds: false,
    version: 1,
    authoritative: true,
    accountMatches: true,
  };
  const session = applyFeedReadingSessionEvent(event);
  assert.deepEqual(session.retainedFeedIds, ["1", "2", "3"]);
  assert.equal(feedReadingSession.get(), session);
  assert.equal(session.active, true);
  assert.equal(session.initialized, true);

  const zero = applyFeedReadingSessionEvent({
    ...event,
    kind: "counts",
    authoritative: false,
    version: null,
    counts: { 1: 0, 2: 0, 3: 0 },
  });
  assert.deepEqual(zero.retainedFeedIds, ["1", "2", "3"]);
  const data = {
    accountId: "account-A",
    feeds,
    categories,
    counts: { 1: 0, 2: 0, 3: 0 },
    route: { type: "feed", feedId: 1 },
    showHiddenFeeds: false,
    filter: "unread",
    mode: "session",
    countsReady: true,
    accountMatches: true,
  };
  assert.deepEqual(getCleanableReadFeeds(data), ["2", "3"]);
  const stale = cleanReadFeeds({
    ...data,
    expectedGeneration: zero.generation + 1,
  });
  assert.equal(stale.cleaned, false);
  assert.deepEqual(stale.removedIds, []);
  assert.equal(feedReadingSession.get(), zero);

  const cleaned = cleanReadFeeds(data);
  assert.equal(cleaned.cleaned, true);
  assert.deepEqual(cleaned.removedIds, ["2", "3"]);
  assert.deepEqual(feedReadingSession.get().retainedFeedIds, ["1"]);
  assert.equal(feedReadingSession.get().generation, zero.generation);
});

test("store resets account/generation and clears route-based auto-location state", () => {
  reset();
  const before = feedReadingSession.get();
  setSelectedFeedRoute({ type: "feed", feedId: "1" });
  assert.deepEqual(selectedFeedRoute.get(), {
    type: "feed",
    feedId: 1,
    categoryId: null,
  });
  assert.equal(claimFeedAutoLocation(1, 1), true);
  assert.equal(claimFeedAutoLocation(1, 1), false);
  assert.equal(claimFeedAutoLocation(1, 2), true);
  assert.equal(claimFeedAutoLocation(2, 2), true);
  setSelectedFeedRoute({ type: "all" });
  assert.equal(claimFeedAutoLocation(2, 2), true);

  const next = resetFeedReadingSession({ accountId: "account-B", mode: "all" });
  assert.equal(next.accountId, "account-B");
  assert.equal(next.mode, "all");
  assert.equal(next.active, false);
  assert.deepEqual(next.retainedFeedIds, []);
  assert.ok(next.generation > before.generation);
});
