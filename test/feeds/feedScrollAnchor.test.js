import test from "node:test";
import assert from "node:assert/strict";
import {
  computeFeedScrollAdjustment,
  pickFeedScrollAnchor,
  pickSurvivingAnchorKey,
} from "../../src/domain/feeds/feedScrollAnchor.js";

test("picks the first visible row and preserves its relative offset", () => {
  const anchor = pickFeedScrollAnchor({
    keys: ["feed:1", "feed:2", "category:3", "feed:4"],
    rects: [
      { top: -40, bottom: -10 },
      { top: -12, bottom: 20 },
      { top: 24, bottom: 56 },
      { top: 60, bottom: 92 },
    ],
    viewportTop: 0,
  });
  assert.deepEqual(anchor, {
    key: "feed:2",
    keys: ["feed:1", "feed:2", "category:3", "feed:4"],
    offset: -12,
  });
  // Moving the surviving row from -12 to 40 requires scrolling by +52px so
  // the row stays 12px above the viewport top.
  assert.equal(
    computeFeedScrollAdjustment({
      anchor,
      rowTop: 40,
      viewportTop: 0,
    }),
    52,
  );
  assert.equal(pickFeedScrollAnchor({ keys: [], rects: [], viewportTop: 0 }), null);
});

test("uses the nearest surviving neighbour when the anchor row is cleaned", () => {
  const anchor = {
    key: "feed:2",
    keys: ["category:1", "feed:1", "feed:2", "feed:3", "category:2", "feed:4"],
    offset: -20,
  };
  assert.equal(
    pickSurvivingAnchorKey(anchor, (key) => key === "feed:2"),
    "feed:2",
  );
  assert.equal(
    pickSurvivingAnchorKey(
      anchor,
      (key) => ["category:1", "feed:1", "feed:3", "category:2"].includes(key),
    ),
    "feed:3",
  );
  assert.equal(
    pickSurvivingAnchorKey(
      anchor,
      (key) => ["category:1", "feed:1", "category:2"].includes(key),
    ),
    "category:2",
  );
  assert.equal(
    pickSurvivingAnchorKey(anchor, () => false),
    null,
  );
  assert.equal(pickSurvivingAnchorKey(null, () => true), null);
});
