import test from "node:test";
import assert from "node:assert/strict";
import {
  ARTICLE_FILTER_BAR_TIMING,
  ARTICLE_FILTER_BAR_WAKE_ZONE,
  INPUT_MODE_MOUSE,
  INPUT_MODE_TOUCH,
  clampScrollTop,
  createArticleFilterBarController,
  detectInputMode,
  getWakeZoneRect,
  inputModeForPointerType,
  isPointInWakeZone,
  resolveInputMode,
  shouldRevealArticleFilterBar,
} from "../../src/domain/preferences/articleFilterBarAutoHide.js";

function createClock() {
  let time = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => time,
    setTimeout(fn, ms) {
      const id = nextId++;
      timers.set(id, { fn, at: time + ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = time + ms;
      for (;;) {
        let next = null;
        for (const [id, timer] of timers) {
          if (timer.at <= target && (!next || timer.at < next.timer.at)) {
            next = { id, timer };
          }
        }
        if (!next) break;
        timers.delete(next.id);
        time = next.timer.at;
        next.timer.fn();
      }
      time = target;
    },
    pending: () => timers.size,
  };
}

function setup(options = {}) {
  const clock = createClock();
  const changes = [];
  const controller = createArticleFilterBarController({
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    onVisibleChange: (visible) => changes.push(visible),
    ...options,
  });
  return { clock, controller, changes };
}

function fakeMatchMedia(matchesByQuery) {
  return (query) => ({ matches: Boolean(matchesByQuery[query]) });
}

test("input mode uses hover/pointer media queries and any-hover/any-pointer for hybrid devices", () => {
  assert.equal(resolveInputMode({ hover: "hover", pointer: "fine" }), INPUT_MODE_MOUSE);
  assert.equal(
    resolveInputMode({
      hover: "none",
      pointer: "coarse",
      anyHover: "none",
      anyPointer: "coarse",
    }),
    INPUT_MODE_TOUCH,
  );
  // Tablet with an attached mouse: primary input is touch, but a fine hover pointer exists.
  assert.equal(
    resolveInputMode({
      hover: "none",
      pointer: "coarse",
      anyHover: "hover",
      anyPointer: "fine",
    }),
    INPUT_MODE_MOUSE,
  );
  assert.equal(resolveInputMode({ hover: "hover", pointer: "coarse" }), INPUT_MODE_TOUCH);
  assert.equal(inputModeForPointerType("mouse"), INPUT_MODE_MOUSE);
  assert.equal(inputModeForPointerType("touch"), INPUT_MODE_TOUCH);
  assert.equal(inputModeForPointerType("pen"), INPUT_MODE_TOUCH);
  assert.equal(inputModeForPointerType("unknown"), null);

  assert.equal(
    detectInputMode(
      fakeMatchMedia({
        "(hover: hover)": true,
        "(pointer: fine)": true,
        "(any-hover: hover)": true,
        "(any-pointer: fine)": true,
      }),
    ),
    INPUT_MODE_MOUSE,
  );
  assert.equal(
    detectInputMode(
      fakeMatchMedia({
        "(any-hover: hover)": true,
        "(any-pointer: fine)": true,
      }),
    ),
    INPUT_MODE_MOUSE,
  );
  assert.equal(detectInputMode(fakeMatchMedia({})), INPUT_MODE_TOUCH);
  assert.equal(detectInputMode(undefined), INPUT_MODE_MOUSE);
});

test("wake zone matches the toolbar center, adds 24px per side and stays 68px tall", () => {
  const toolbarRect = { left: 400, width: 180, top: 644, bottom: 684 };
  const containerRect = { left: 0, right: 1000, top: 0, bottom: 700 };
  const zone = getWakeZoneRect(toolbarRect, containerRect);
  assert.equal(zone.left, 376);
  assert.equal(zone.right, 604);
  assert.equal(zone.top, 700 - ARTICLE_FILTER_BAR_WAKE_ZONE.heightPx);
  assert.equal(zone.bottom, 700);
  assert.equal(isPointInWakeZone(490, 690, toolbarRect, containerRect), true);
  assert.equal(isPointInWakeZone(376, 690, toolbarRect, containerRect), true);
  assert.equal(isPointInWakeZone(604, 690, toolbarRect, containerRect), true);
  assert.equal(isPointInWakeZone(375.9, 690, toolbarRect, containerRect), false);
  assert.equal(isPointInWakeZone(604.1, 690, toolbarRect, containerRect), false);
  assert.equal(isPointInWakeZone(490, 631.9, toolbarRect, containerRect), false);
  assert.equal(isPointInWakeZone(490, 700, toolbarRect, containerRect), true);
  assert.equal(isPointInWakeZone(490, 701, toolbarRect, containerRect), false);
});

test("wake zone keeps the whole toolbar reachable when safe-area padding lifts it", () => {
  const toolbarRect = { left: 400, width: 180, top: 620, bottom: 660 };
  const containerRect = { bottom: 700 };
  const zone = getWakeZoneRect(toolbarRect, containerRect);
  assert.equal(zone.top, 616);
  assert.equal(isPointInWakeZone(490, 620, toolbarRect, containerRect), true);
  assert.equal(zone.right - zone.left, 180 + 48);
});

test("scrollTop is clamped to the valid range including elastic overscroll", () => {
  assert.equal(clampScrollTop(-30, 1000, 300), 0);
  assert.equal(clampScrollTop(0, 1000, 300), 0);
  assert.equal(clampScrollTop(200, 1000, 300), 200);
  assert.equal(clampScrollTop(800, 1000, 300), 700);
  assert.equal(clampScrollTop(200, 200, 300), 0);
  assert.equal(clampScrollTop(Number.NaN, 1000, 300), 0);
});

test("mouse mode hides 1s after leaving, stays visible while inside and cancels on re-entry", () => {
  const { clock, controller, changes } = setup();
  assert.equal(controller.getState().visible, true);
  assert.equal(clock.pending(), 1);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs - 1);
  assert.equal(controller.getState().visible, true);
  clock.advance(1);
  assert.equal(controller.getState().visible, false);
  assert.deepEqual(changes, [false]);

  // Entering the wake zone shows the bar immediately and cancels the timer.
  controller.setPointerInside(true);
  assert.equal(controller.getState().visible, true);
  assert.equal(clock.pending(), 0);
  clock.advance(10_000);
  assert.equal(controller.getState().visible, true);

  // Leaving restarts a full timer; moving outside again must not restart it.
  controller.setPointerInside(false);
  assert.equal(clock.pending(), 1);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs * 0.75);
  controller.setPointerInside(false);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs * 0.25);
  assert.equal(controller.getState().visible, false);

  // Re-entering during a countdown cancels the pending hide.
  controller.setPointerInside(true);
  controller.setPointerInside(false);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs * 0.5);
  controller.setPointerInside(true);
  clock.advance(5000);
  assert.equal(controller.getState().visible, true);
  assert.equal(clock.pending(), 0);
});

test("only one hide timer exists and a stale timer never hides a re-woken bar", () => {
  const { clock, controller } = setup();
  assert.equal(clock.pending(), 1);
  controller.reveal(0);
  controller.reveal(0);
  assert.equal(clock.pending(), 1);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs * 0.75);
  controller.reveal(0);
  assert.equal(clock.pending(), 1);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs * 0.75);
  assert.equal(controller.getState().visible, true);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs * 0.25);
  assert.equal(controller.getState().visible, false);

  controller.setPointerInside(true);
  controller.setPointerInside(false);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs * 0.5);
  controller.setPointerInside(true);
  clock.advance(10_000);
  assert.equal(controller.getState().visible, true);
  assert.equal(clock.pending(), 0);
});

test("touch mode hides after the down threshold and shows after the smaller up threshold", () => {
  const { clock, controller, changes } = setup({ inputMode: INPUT_MODE_TOUCH });
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
  changes.length = 0;

  controller.scroll(0, true);
  controller.scroll(10, true);
  assert.equal(controller.getState().visible, false);
  controller.scroll(16, true);
  assert.equal(controller.getState().visible, false);
  // Scrolling down again keeps the bar hidden and never shows it.
  controller.scroll(40, true);
  assert.equal(controller.getState().visible, false);

  // Upward browsing: 16px shows the bar and starts the 1s idle timer.
  controller.scroll(25, true);
  assert.equal(controller.getState().visible, false);
  controller.scroll(23, true);
  assert.equal(controller.getState().visible, true);
  assert.deepEqual(changes, [true]);
  assert.equal(clock.pending(), 1);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
});

test("small jitter is ignored and direction changes reset the accumulated distance", () => {
  const { controller } = setup({ inputMode: INPUT_MODE_TOUCH });
  controller.scroll(100, true);
  assert.equal(controller.getState().visible, false);
  // A 20px upward scroll wakes the bar again.
  controller.scroll(80, true);
  assert.equal(controller.getState().visible, true);
  // 1.5px steps stay below the 2px ignore threshold.
  controller.scroll(78.5, true);
  controller.scroll(77, true);
  controller.scroll(75.5, true);
  assert.equal(controller.getState().accumulatedScrollDelta, 0);
  // Tiny jitter neither accumulates nor resets the current direction.
  assert.equal(controller.getState().scrollDirection, "up");

  // Up 15px then a reversal: the down leg starts accumulating from zero.
  controller.scroll(65.5, true);
  assert.equal(controller.getState().accumulatedScrollDelta, 10);
  controller.scroll(85.5, true);
  assert.equal(controller.getState().scrollDirection, "down");
  assert.equal(controller.getState().accumulatedScrollDelta, 20);
  assert.equal(controller.getState().visible, true);
  controller.scroll(90.5, true);
  assert.equal(controller.getState().visible, false);

  // Up 15px (below 16) is not enough; a further 2px crosses the threshold
  // (a 1px step stays below the ignore threshold and is discarded).
  controller.scroll(75.5, true);
  assert.equal(controller.getState().visible, false);
  controller.scroll(73.5, true);
  assert.equal(controller.getState().visible, true);
});

test("continuous upward scrolling keeps the bar visible; stopping starts a full 1s countdown", () => {
  const { clock, controller } = setup({ inputMode: INPUT_MODE_TOUCH });
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  controller.scroll(200, true);
  controller.scroll(180, true);
  assert.equal(controller.getState().visible, true);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs * 0.75);
  controller.scroll(170, true);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs * 0.75);
  assert.equal(controller.getState().visible, true);
  controller.scroll(160, true);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs - 1);
  assert.equal(controller.getState().visible, true);
  clock.advance(1);
  assert.equal(controller.getState().visible, false);
});

test("turning downward during the countdown hides immediately without waiting", () => {
  const { clock, controller } = setup({ inputMode: INPUT_MODE_TOUCH });
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  controller.scroll(100, true);
  controller.scroll(80, true);
  assert.equal(controller.getState().visible, true);
  clock.advance(500);
  controller.scroll(104, true);
  assert.equal(controller.getState().visible, false);
  assert.equal(clock.pending(), 0);
});

test("programmatic and background scrolls never show or hide the bar", () => {
  const { clock, controller } = setup({ inputMode: INPUT_MODE_TOUCH });
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
  // Sync inserts rows / images resize / Virtuoso recalculates / scrollTo runs.
  for (const top of [50, 300, 10, 120]) controller.scroll(top, false);
  assert.equal(controller.getState().visible, false);
  controller.reveal(120);
  for (const top of [20, 400, 120]) controller.scroll(top, false);
  assert.equal(controller.getState().visible, true);
  // The baseline follows programmatic scrolls, so the next user delta is real.
  controller.scroll(130, true);
  assert.equal(controller.getState().visible, true);
  controller.scroll(154, true);
  assert.equal(controller.getState().visible, false);
});

test("top-edge downward gesture wakes the bar without affecting mouse mode", () => {
  const { clock, controller } = setup({ inputMode: INPUT_MODE_TOUCH });
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
  controller.wakeFromTopGesture();
  assert.equal(controller.getState().visible, true);
  assert.equal(clock.pending(), 1);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);

  const mouse = setup();
  mouse.clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(mouse.controller.getState().visible, false);
  mouse.controller.wakeFromTopGesture();
  assert.equal(mouse.controller.getState().visible, false);
  assert.equal(mouse.clock.pending(), 0);
});

test("keyboard focus and toolbar interaction keep the bar visible and reschedule on leave", () => {
  const { clock, controller } = setup({ inputMode: INPUT_MODE_TOUCH });
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
  controller.setKeyboardFocused(true);
  assert.equal(controller.getState().visible, true);
  assert.equal(clock.pending(), 0);
  clock.advance(10_000);
  assert.equal(controller.getState().visible, true);
  controller.setKeyboardFocused(false);
  assert.equal(clock.pending(), 1);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);

  controller.setInteracting(true);
  assert.equal(controller.getState().visible, true);
  clock.advance(10_000);
  assert.equal(controller.getState().visible, true);
  controller.setInteracting(false);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs - 1);
  assert.equal(controller.getState().visible, true);
  clock.advance(1);
  assert.equal(controller.getState().visible, false);
});

test("touch focus that is not keyboard focus does not block auto-hide", () => {
  const { clock, controller } = setup({ inputMode: INPUT_MODE_TOUCH });
  controller.setInteracting(true);
  controller.setInteracting(false);
  controller.setKeyboardFocused(false);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
});

test("switching input mode cancels timers, resets scroll state, shows and applies the new strategy", () => {
  const { clock, controller } = setup({ inputMode: INPUT_MODE_TOUCH });
  controller.scroll(100, true);
  controller.scroll(200, true);
  assert.equal(controller.getState().visible, false);
  assert.equal(controller.getState().scrollDirection, "down");
  controller.setInputMode(INPUT_MODE_MOUSE);
  assert.equal(controller.getState().visible, true);
  assert.equal(controller.getState().scrollDirection, null);
  assert.equal(controller.getState().accumulatedScrollDelta, 0);
  assert.equal(clock.pending(), 1);
  // Mouse strategy: hovering keeps it visible indefinitely.
  controller.setPointerInside(true);
  clock.advance(10_000);
  assert.equal(controller.getState().visible, true);
  // Switching back to touch while the pointer is inside restarts the touch timer.
  controller.setInputMode(INPUT_MODE_TOUCH);
  assert.equal(controller.getState().visible, true);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
  // Same-mode calls are no-ops and never wake a hidden bar.
  controller.setInputMode(INPUT_MODE_TOUCH);
  assert.equal(controller.getState().visible, false);
});

test("reveal (filter/feed/category/detail changes) shows the bar and resets scroll state", () => {
  const { clock, controller } = setup({ inputMode: INPUT_MODE_TOUCH });
  controller.scroll(100, true);
  controller.scroll(200, true);
  assert.equal(controller.getState().visible, false);
  controller.reveal(0);
  assert.equal(controller.getState().visible, true);
  assert.equal(controller.getState().scrollDirection, null);
  assert.equal(controller.getState().accumulatedScrollDelta, 0);
  assert.equal(controller.getState().lastScrollTop, 0);
  assert.equal(clock.pending(), 1);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
});

test("disabling auto-hide always shows the bar, cancels timers and resumes cleanly", () => {
  const { clock, controller } = setup();
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
  controller.setEnabled(false);
  assert.equal(controller.getState().visible, true);
  assert.equal(clock.pending(), 0);
  clock.advance(10_000);
  controller.setPointerInside(false);
  controller.scroll(100, true);
  controller.reveal(0);
  assert.equal(controller.getState().visible, true);
  assert.equal(clock.pending(), 0);
  controller.setEnabled(true);
  assert.equal(controller.getState().visible, true);
  assert.equal(clock.pending(), 1);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
});

test("dispose clears the pending timer", () => {
  const { clock, controller } = setup();
  assert.equal(clock.pending(), 1);
  controller.dispose();
  assert.equal(clock.pending(), 0);
  clock.advance(5000);
  assert.equal(controller.getState().visible, true);
});

test("default hide delay is 1 second", () => {
  assert.equal(ARTICLE_FILTER_BAR_TIMING.hideDelayMs, 1000);
});

test("re-attaching after a list remount keeps a hidden bar hidden (feed switch)", () => {
  const { clock, controller } = setup();
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
  controller.reset(0);
  assert.equal(controller.getState().visible, false, "remount must not wake a hidden bar");
  assert.equal(clock.pending(), 0);
  clock.advance(5000);
  assert.equal(controller.getState().visible, false);

  // A visible bar stays visible on remount and resumes the hide timer.
  controller.reveal(0);
  assert.equal(controller.getState().visible, true);
  controller.reset(120);
  assert.equal(controller.getState().visible, true);
  assert.equal(controller.getState().lastScrollTop, 120);
  assert.equal(clock.pending(), 1);
  clock.advance(ARTICLE_FILTER_BAR_TIMING.hideDelayMs);
  assert.equal(controller.getState().visible, false);
});

test("switching feeds never reveals the bar, even when leaving an article for another feed", () => {
  const list = { feedId: "101", filter: "unread" };
  assert.equal(shouldRevealArticleFilterBar(list, { feedId: "102", filter: "unread" }), false);
  const article = { feedId: "101", articleId: "5", filter: "unread" };
  assert.equal(
    shouldRevealArticleFilterBar(article, { feedId: "102", filter: "unread" }),
    false,
  );
  assert.equal(
    shouldRevealArticleFilterBar(article, { feedId: "102", articleId: "7", filter: "unread" }),
    false,
  );
  assert.equal(shouldRevealArticleFilterBar(null, list), false);
  assert.equal(shouldRevealArticleFilterBar(list, null), false);
});

test("filter/category changes and returning from an article reveal the bar", () => {
  const list = { feedId: "101", filter: "unread" };
  assert.equal(shouldRevealArticleFilterBar(list, { feedId: "101", filter: "all" }), true);
  assert.equal(shouldRevealArticleFilterBar(list, { categoryId: "2", filter: "unread" }), true);
  const article = { feedId: "101", articleId: "5", filter: "unread" };
  // Returning from the reader to the same list.
  assert.equal(shouldRevealArticleFilterBar(article, { feedId: "101", filter: "unread" }), true);
  // Selecting an article keeps the current visibility.
  assert.equal(shouldRevealArticleFilterBar(list, article), false);
  // Category switch while an article is open.
  assert.equal(
    shouldRevealArticleFilterBar(
      { categoryId: "1", articleId: "5", filter: "unread" },
      { categoryId: "2", articleId: "5", filter: "unread" },
    ),
    true,
  );
  // Leaving a feed for the all-articles view is a scope switch, not a feed switch.
  assert.equal(shouldRevealArticleFilterBar(list, { filter: "unread" }), true);
  // Unchanged state never reveals.
  assert.equal(shouldRevealArticleFilterBar(list, { ...list }), false);
});
