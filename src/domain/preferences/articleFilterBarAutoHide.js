// NF-UI-003: pure state logic for the article-list filter bar auto-hide.
// DOM wiring lives in src/hooks/useAutoHideArticleFilterBar.js so this module
// can be unit-tested without a browser.

export const INPUT_MODE_MOUSE = "mouse";
export const INPUT_MODE_TOUCH = "touch";

export const ARTICLE_FILTER_BAR_TIMING = Object.freeze({
  hideDelayMs: 1000,
  hideDownThresholdPx: 24,
  showUpThresholdPx: 16,
  ignoreDeltaPx: 2,
});

export const ARTICLE_FILTER_BAR_WAKE_ZONE = Object.freeze({
  heightPx: 68,
  sidePaddingPx: 24,
});

export const PRIMARY_MOUSE_MEDIA_QUERY = "(hover: hover) and (pointer: fine)";
export const ANY_MOUSE_MEDIA_QUERY =
  "(any-hover: hover) and (any-pointer: fine)";

/** Resolve the control strategy from hover/pointer media query results. */
export function resolveInputMode({ hover, pointer, anyHover, anyPointer } = {}) {
  if (hover === "hover" && pointer === "fine") return INPUT_MODE_MOUSE;
  if (anyHover === "hover" && anyPointer === "fine") return INPUT_MODE_MOUSE;
  return INPUT_MODE_TOUCH;
}

/** Map a PointerEvent.pointerType to a control strategy. */
export function inputModeForPointerType(pointerType) {
  if (pointerType === "mouse") return INPUT_MODE_MOUSE;
  if (pointerType === "touch" || pointerType === "pen") return INPUT_MODE_TOUCH;
  return null;
}

export function detectInputMode(matchMedia) {
  if (typeof matchMedia !== "function") return INPUT_MODE_MOUSE;
  return resolveInputMode({
    hover: matchMedia("(hover: hover)")?.matches ? "hover" : "none",
    pointer: matchMedia("(pointer: fine)")?.matches ? "fine" : "coarse",
    anyHover: matchMedia("(any-hover: hover)")?.matches ? "hover" : "none",
    anyPointer: matchMedia("(any-pointer: fine)")?.matches ? "fine" : "coarse",
  });
}

/**
 * Decide whether a route/filter change should reveal the filter bar.
 *
 * - Entering or switching a feed never reveals the bar (even when leaving an
 *   article for another feed, where articleId becomes empty).
 * - Switching category or the starred/unread/all filter reveals it.
 * - Returning from an article to its list (same feed & category, articleId
 *   goes from set to empty) reveals it; selecting an article does not.
 */
export function shouldRevealArticleFilterBar(previous, next) {
  if (!previous || !next) return false;
  const previousFeed = previous.feedId ?? "";
  const nextFeed = next.feedId ?? "";
  if (nextFeed && nextFeed !== previousFeed) return false;
  if ((previous.categoryId ?? "") !== (next.categoryId ?? "")) return true;
  if ((previous.filter ?? "") !== (next.filter ?? "")) return true;
  if (previousFeed !== nextFeed) return true;
  return Boolean(previous.articleId) && !next.articleId;
}

export function clampScrollTop(scrollTop, scrollHeight, clientHeight) {
  const max = Math.max(0, (Number(scrollHeight) || 0) - (Number(clientHeight) || 0));
  const value = Number.isFinite(scrollTop) ? scrollTop : 0;
  return Math.min(Math.max(value, 0), max);
}

/** Invisible wake zone: toolbar width + 24px on each side, anchored to the list bottom. */
export function getWakeZoneRect(toolbarRect, containerRect) {
  const toolbarWidth = Math.max(0, Number(toolbarRect?.width) || 0);
  const toolbarLeft = Number(toolbarRect?.left) || 0;
  const centerX = toolbarLeft + toolbarWidth / 2;
  const halfWidth = toolbarWidth / 2 + ARTICLE_FILTER_BAR_WAKE_ZONE.sidePaddingPx;
  const bottom = Number(containerRect?.bottom) || 0;
  const toolbarTop = Number(toolbarRect?.top);
  const suggestedTop = bottom - ARTICLE_FILTER_BAR_WAKE_ZONE.heightPx;
  // Keep the whole toolbar inside the zone when safe-area padding pushes it up.
  const top = Number.isFinite(toolbarTop) ? Math.min(suggestedTop, toolbarTop - 4) : suggestedTop;
  return { left: centerX - halfWidth, right: centerX + halfWidth, top, bottom };
}

export function isPointInWakeZone(x, y, toolbarRect, containerRect) {
  const zone = getWakeZoneRect(toolbarRect, containerRect);
  return x >= zone.left && x <= zone.right && y >= zone.top && y <= zone.bottom;
}

export function createArticleFilterBarController(options = {}) {
  const {
    enabled: initialEnabled = true,
    inputMode: initialInputMode = INPUT_MODE_MOUSE,
    hideDelayMs = ARTICLE_FILTER_BAR_TIMING.hideDelayMs,
    hideDownThresholdPx = ARTICLE_FILTER_BAR_TIMING.hideDownThresholdPx,
    showUpThresholdPx = ARTICLE_FILTER_BAR_TIMING.showUpThresholdPx,
    ignoreDeltaPx = ARTICLE_FILTER_BAR_TIMING.ignoreDeltaPx,
    setTimeout: scheduleTimeout = (fn, ms) => setTimeout(fn, ms),
    clearTimeout: cancelTimeout = (id) => clearTimeout(id),
    onVisibleChange = () => {},
  } = options;

  let enabled = Boolean(initialEnabled);
  let inputMode =
    initialInputMode === INPUT_MODE_TOUCH ? INPUT_MODE_TOUCH : INPUT_MODE_MOUSE;
  let visible = true;
  let pointerInside = false;
  let keyboardFocused = false;
  let interacting = false;
  let scrollDirection = null;
  let lastScrollTop = 0;
  let accumulatedScrollDelta = 0;
  let timerId = null;
  let timerToken = 0;
  let disposed = false;
  let notify = onVisibleChange;

  function cancelTimer() {
    timerToken += 1;
    if (timerId !== null) {
      cancelTimeout(timerId);
      timerId = null;
    }
  }

  function resetScrollDirection() {
    scrollDirection = null;
    accumulatedScrollDelta = 0;
  }

  function setVisible(next) {
    const value = Boolean(next);
    if (visible === value) return;
    visible = value;
    if (!visible) cancelTimer();
    notify(visible);
  }

  function canAutoHide() {
    if (!enabled || !visible || disposed) return false;
    if (interacting || keyboardFocused) return false;
    if (inputMode === INPUT_MODE_MOUSE && pointerInside) return false;
    return true;
  }

  // Exactly one hide timer may exist at a time. A newer call invalidates the
  // previous token so an expired old callback can never hide a re-woken bar.
  function scheduleHide() {
    cancelTimer();
    if (!canAutoHide()) return;
    const token = ++timerToken;
    timerId = scheduleTimeout(() => {
      timerId = null;
      if (token !== timerToken) return;
      if (!canAutoHide()) return;
      setVisible(false);
    }, hideDelayMs);
  }

  function setEnabled(next) {
    const value = Boolean(next);
    if (enabled === value) return;
    enabled = value;
    cancelTimer();
    resetScrollDirection();
    pointerInside = false;
    keyboardFocused = false;
    interacting = false;
    setVisible(true);
    if (enabled) scheduleHide();
  }

  function setInputMode(next) {
    if (next !== INPUT_MODE_MOUSE && next !== INPUT_MODE_TOUCH) return;
    if (inputMode === next) return;
    inputMode = next;
    cancelTimer();
    resetScrollDirection();
    pointerInside = false;
    setVisible(true);
    scheduleHide();
  }

  function setPointerInside(next) {
    if (inputMode !== INPUT_MODE_MOUSE) return;
    const value = Boolean(next);
    if (pointerInside === value) return;
    pointerInside = value;
    if (value) {
      setVisible(true);
      cancelTimer();
    } else {
      scheduleHide();
    }
  }

  function setKeyboardFocused(next) {
    const value = Boolean(next);
    if (keyboardFocused === value) return;
    keyboardFocused = value;
    if (value) {
      setVisible(true);
      cancelTimer();
    } else {
      scheduleHide();
    }
  }

  function setInteracting(next) {
    const value = Boolean(next);
    if (interacting === value) return;
    interacting = value;
    if (value) {
      setVisible(true);
      cancelTimer();
    } else {
      scheduleHide();
    }
  }

  function reveal(scrollTop) {
    if (typeof scrollTop === "number" && Number.isFinite(scrollTop)) {
      lastScrollTop = scrollTop;
    }
    resetScrollDirection();
    setVisible(true);
    if (enabled) scheduleHide();
    else cancelTimer();
  }

  // Re-attach after the list remounts (feed switch, refresh, filter change):
  // reset the scroll baseline and timers but keep the current visibility and
  // hover/focus/interaction guards. A hidden bar must not be woken by a
  // remount; explicit reveals go through reveal() instead.
  function reset(scrollTop) {
    resetScrollDirection();
    if (typeof scrollTop === "number" && Number.isFinite(scrollTop)) {
      lastScrollTop = scrollTop;
    }
    cancelTimer();
    if (!enabled) {
      setVisible(true);
      return;
    }
    if (visible) scheduleHide();
  }

  function scroll(top, userInitiated = false) {
    if (!Number.isFinite(top)) return;
    const delta = top - lastScrollTop;
    lastScrollTop = top;
    if (!enabled || inputMode !== INPUT_MODE_TOUCH || !userInitiated) {
      resetScrollDirection();
      return;
    }
    if (Math.abs(delta) < ignoreDeltaPx) return;
    const direction = delta > 0 ? "down" : "up";
    if (direction !== scrollDirection) {
      scrollDirection = direction;
      accumulatedScrollDelta = 0;
    }
    accumulatedScrollDelta += Math.abs(delta);
    if (direction === "down") {
      if (accumulatedScrollDelta >= hideDownThresholdPx) {
        accumulatedScrollDelta = 0;
        setVisible(false);
      } else if (visible) {
        scheduleHide();
      }
    } else if (accumulatedScrollDelta >= showUpThresholdPx) {
      accumulatedScrollDelta = 0;
      setVisible(true);
      scheduleHide();
    } else if (visible) {
      scheduleHide();
    }
  }

  // Top-edge downward finger swipe: the list cannot scroll further, so this
  // gesture only wakes the bar without blocking native scrolling.
  function wakeFromTopGesture() {
    if (!enabled || inputMode !== INPUT_MODE_TOUCH) return;
    resetScrollDirection();
    setVisible(true);
    scheduleHide();
  }

  function dispose() {
    disposed = true;
    cancelTimer();
    notify = () => {};
  }

  function getState() {
    return {
      visible,
      enabled,
      inputMode,
      pointerInside,
      keyboardFocused,
      interacting,
      scrollDirection,
      lastScrollTop,
      accumulatedScrollDelta,
    };
  }

  if (enabled) scheduleHide();

  return {
    setEnabled,
    setInputMode,
    setPointerInside,
    setKeyboardFocused,
    setInteracting,
    reveal,
    reset,
    scroll,
    wakeFromTopGesture,
    dispose,
    getState,
  };
}
