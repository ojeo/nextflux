import { useEffect, useRef, useState } from "react";
import {
  ANY_MOUSE_MEDIA_QUERY,
  ARTICLE_FILTER_BAR_TIMING,
  INPUT_MODE_MOUSE,
  INPUT_MODE_TOUCH,
  PRIMARY_MOUSE_MEDIA_QUERY,
  clampScrollTop,
  createArticleFilterBarController,
  detectInputMode,
  inputModeForPointerType,
  isPointInWakeZone,
  shouldRevealArticleFilterBar,
} from "@/domain/preferences/articleFilterBarAutoHide.js";

// A scroll event is attributed to the user only while a touch/wheel/key intent
// is active or the previous user-driven scroll event happened recently (inertia).
const USER_SCROLL_GRACE_MS = 160;
const SCROLL_KEYS = new Set([
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
]);
const ORIENTATION_MEDIA_QUERY = "(orientation: portrait)";

function isFocusVisible(element) {
  if (!element) return false;
  try {
    return element.matches(":focus-visible");
  } catch {
    return false;
  }
}

function readScrollTop(viewport) {
  if (!viewport) return 0;
  return clampScrollTop(
    viewport.scrollTop,
    viewport.scrollHeight,
    viewport.clientHeight,
  );
}

/**
 * NF-UI-003: auto-hide + smart wake-up for the article-list filter bar.
 *
 * The hook keeps its visibility state local to the filter bar so showing or
 * hiding the bar never re-renders the article list, reading session or
 * Virtuoso. It listens to the real scrolling viewport and uses pointer
 * coordinates (never an overlay element) for the desktop wake zone.
 */
export function useAutoHideArticleFilterBar({
  enabled,
  containerRef,
  toolbarRef,
  scrollViewport,
  revealTarget,
}) {
  const [visible, setVisible] = useState(true);
  const controllerRef = useRef(null);
  const scrollViewportRef = useRef(null);
  const lastMouseRef = useRef(null);
  const previousRevealRef = useRef(null);
  scrollViewportRef.current = scrollViewport;

  // One controller for the whole component lifetime.
  useEffect(() => {
    const controller = createArticleFilterBarController({
      enabled,
      inputMode: detectInputMode(
        typeof window !== "undefined" && window.matchMedia
          ? window.matchMedia.bind(window)
          : undefined,
      ),
      onVisibleChange: setVisible,
    });
    controllerRef.current = controller;
    // Remember where a stationary mouse is, so re-attaching after the list
    // remounts (filter/feed change) can restore the hover guard.
    const trackMouse = (event) => {
      if (event.pointerType === "mouse") {
        lastMouseRef.current = { x: event.clientX, y: event.clientY };
      }
    };
    window.addEventListener("pointermove", trackMouse, { passive: true });
    return () => {
      window.removeEventListener("pointermove", trackMouse);
      controller.dispose();
      controllerRef.current = null;
    };
    // Initial values only; later changes are handled by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Settings toggle: turning it off always shows the bar and cancels timers.
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    controller.setEnabled(enabled);
    if (enabled && toolbarRef.current?.contains(document.activeElement)) {
      controller.setKeyboardFocused(isFocusVisible(document.activeElement));
    }
  }, [enabled, toolbarRef]);

  // DOM listeners. Re-attached only when the setting or the real scroll
  // container changes (e.g. the list swaps between loader and content).
  useEffect(() => {
    const controller = controllerRef.current;
    const container = containerRef.current;
    const toolbar = toolbarRef.current;
    if (!controller || !enabled || !scrollViewport || !container || !toolbar) {
      return undefined;
    }

    let disposed = false;
    let scrollRafId = 0;
    let pointerRafId = 0;
    let pendingPointer = null;
    let focusOutTimer = 0;
    let lastIntentAt = -Infinity;
    let lastUserScrollAt = -Infinity;
    let touchLastY = null;
    let touchDownAccum = 0;
    let lastInputWasKeyboard = false;
    const removals = [];

    const now = () =>
      typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now();

    const listen = (target, type, handler, options) => {
      target.addEventListener(type, handler, options);
      removals.push(() => target.removeEventListener(type, handler, options));
    };

    const markScrollIntent = () => {
      lastIntentAt = now();
    };

    const applyPointerMode = (pointerType) => {
      const mode = inputModeForPointerType(pointerType);
      if (mode) controller.setInputMode(mode);
      return mode;
    };

    const evaluatePointer = (x, y) => {
      const inside = isPointInWakeZone(
        x,
        y,
        toolbar.getBoundingClientRect(),
        container.getBoundingClientRect(),
      );
      controller.setPointerInside(inside);
    };

    const handlePointerMove = (event) => {
      if (event.pointerType !== "mouse") return;
      applyPointerMode("mouse");
      pendingPointer = { x: event.clientX, y: event.clientY };
      if (pointerRafId) return;
      pointerRafId = requestAnimationFrame(() => {
        pointerRafId = 0;
        if (disposed || !pendingPointer) return;
        const { x, y } = pendingPointer;
        pendingPointer = null;
        evaluatePointer(x, y);
      });
    };

    const handlePointerLeave = (event) => {
      if (event.pointerType !== "mouse") return;
      if (pointerRafId) {
        cancelAnimationFrame(pointerRafId);
        pointerRafId = 0;
      }
      pendingPointer = null;
      controller.setPointerInside(false);
    };

    const handleContainerPointerDown = (event) => {
      lastInputWasKeyboard = false;
      applyPointerMode(event.pointerType);
      const target = event.target;
      if (
        target?.closest?.('[data-slot="scroll-area-scrollbar"]') &&
        event.pointerType === "mouse"
      ) {
        markScrollIntent();
      }
    };

    const handleWheel = () => {
      // A wheel/trackpad scroll means a hover-capable pointer is in use.
      controller.setInputMode(INPUT_MODE_MOUSE);
      markScrollIntent();
    };

    const handleScroll = () => {
      if (scrollRafId) return;
      scrollRafId = requestAnimationFrame(() => {
        scrollRafId = 0;
        if (disposed) return;
        const top = readScrollTop(scrollViewport);
        const time = now();
        const userInitiated =
          time - lastIntentAt <= USER_SCROLL_GRACE_MS ||
          time - lastUserScrollAt <= USER_SCROLL_GRACE_MS;
        if (userInitiated) lastUserScrollAt = time;
        controller.scroll(top, userInitiated);
      });
    };

    const handleTouchStart = (event) => {
      lastInputWasKeyboard = false;
      controller.setInputMode(INPUT_MODE_TOUCH);
      markScrollIntent();
      if (event.touches.length !== 1) {
        touchLastY = null;
        touchDownAccum = 0;
        return;
      }
      touchLastY = event.touches[0].clientY;
      touchDownAccum = 0;
    };

    const handleTouchMove = (event) => {
      markScrollIntent();
      if (touchLastY === null || event.touches.length !== 1) return;
      const y = event.touches[0].clientY;
      const deltaY = y - touchLastY;
      touchLastY = y;
      if (deltaY === 0) return;
      // At the very top the list cannot scroll further. A downward finger
      // swipe (content pulled down) still wakes the bar. Never preventDefault.
      if (scrollViewport.scrollTop <= 0) {
        if (deltaY > 0) {
          if (touchDownAccum < 0) touchDownAccum = 0;
          touchDownAccum += deltaY;
          if (
            touchDownAccum >= ARTICLE_FILTER_BAR_TIMING.showUpThresholdPx
          ) {
            touchDownAccum = 0;
            controller.wakeFromTopGesture();
          }
        } else {
          touchDownAccum = Math.min(0, touchDownAccum + deltaY);
        }
      } else {
        touchDownAccum = 0;
      }
    };

    const handleTouchEnd = () => {
      touchLastY = null;
      touchDownAccum = 0;
    };

    const handleToolbarPointerDown = (event) => {
      lastInputWasKeyboard = false;
      applyPointerMode(event.pointerType);
      controller.setInteracting(true);
    };

    const handleWindowPointerEnd = () => {
      controller.setInteracting(false);
    };

    const handleWindowPointerDown = () => {
      lastInputWasKeyboard = false;
    };

    const handleWindowKeyDown = (event) => {
      lastInputWasKeyboard = true;
      if (
        SCROLL_KEYS.has(event.key) &&
        !toolbar.contains(event.target) &&
        (event.target === scrollViewport ||
          scrollViewport.contains(event.target))
      ) {
        markScrollIntent();
      }
    };

    const handleToolbarFocusIn = (event) => {
      if (lastInputWasKeyboard || isFocusVisible(event.target)) {
        controller.setKeyboardFocused(true);
      }
    };

    const handleToolbarFocusOut = () => {
      if (focusOutTimer) clearTimeout(focusOutTimer);
      focusOutTimer = setTimeout(() => {
        focusOutTimer = 0;
        if (disposed) return;
        if (toolbar.contains(document.activeElement)) return;
        controller.setKeyboardFocused(false);
      }, 0);
    };

    const handleOrientationChange = () => {
      controller.reveal(readScrollTop(scrollViewport));
    };

    const handleInputMediaChange = () => {
      controller.setInputMode(
        detectInputMode(
          typeof window !== "undefined" && window.matchMedia
            ? window.matchMedia.bind(window)
            : undefined,
        ),
      );
    };

    controller.reset(readScrollTop(scrollViewport));
    if (toolbar.contains(document.activeElement)) {
      controller.setKeyboardFocused(isFocusVisible(document.activeElement));
    }
    if (lastMouseRef.current) {
      evaluatePointer(lastMouseRef.current.x, lastMouseRef.current.y);
    }

    listen(container, "pointermove", handlePointerMove, { passive: true });
    listen(container, "pointerleave", handlePointerLeave, { passive: true });
    listen(container, "pointerdown", handleContainerPointerDown, {
      passive: true,
    });
    listen(container, "wheel", handleWheel, { passive: true });
    listen(scrollViewport, "scroll", handleScroll, { passive: true });
    listen(scrollViewport, "touchstart", handleTouchStart, { passive: true });
    listen(scrollViewport, "touchmove", handleTouchMove, { passive: true });
    listen(scrollViewport, "touchend", handleTouchEnd, { passive: true });
    listen(scrollViewport, "touchcancel", handleTouchEnd, { passive: true });
    listen(toolbar, "pointerdown", handleToolbarPointerDown, { passive: true });
    listen(toolbar, "focusin", handleToolbarFocusIn);
    listen(toolbar, "focusout", handleToolbarFocusOut);
    listen(window, "pointerup", handleWindowPointerEnd, { passive: true });
    listen(window, "pointercancel", handleWindowPointerEnd, { passive: true });
    listen(window, "pointerdown", handleWindowPointerDown, {
      capture: true,
      passive: true,
    });
    listen(window, "keydown", handleWindowKeyDown, { capture: true });

    const orientationQuery = window.matchMedia?.(ORIENTATION_MEDIA_QUERY);
    const primaryQuery = window.matchMedia?.(PRIMARY_MOUSE_MEDIA_QUERY);
    const anyQuery = window.matchMedia?.(ANY_MOUSE_MEDIA_QUERY);
    orientationQuery?.addEventListener?.("change", handleOrientationChange);
    primaryQuery?.addEventListener?.("change", handleInputMediaChange);
    anyQuery?.addEventListener?.("change", handleInputMediaChange);

    return () => {
      disposed = true;
      if (scrollRafId) cancelAnimationFrame(scrollRafId);
      if (pointerRafId) cancelAnimationFrame(pointerRafId);
      if (focusOutTimer) clearTimeout(focusOutTimer);
      orientationQuery?.removeEventListener?.("change", handleOrientationChange);
      primaryQuery?.removeEventListener?.("change", handleInputMediaChange);
      anyQuery?.removeEventListener?.("change", handleInputMediaChange);
      for (const remove of removals) remove();
    };
  }, [enabled, scrollViewport, containerRef, toolbarRef]);

  // Filter/category changes and returning from an article show the bar;
  // switching feeds or selecting an article keeps its current visibility.
  useEffect(() => {
    const previous = previousRevealRef.current;
    previousRevealRef.current = revealTarget;
    const controller = controllerRef.current;
    if (!controller || !previous) return;
    if (shouldRevealArticleFilterBar(previous, revealTarget)) {
      controller.reveal(readScrollTop(scrollViewportRef.current));
    }
  }, [revealTarget]);

  return { visible: enabled ? visible : true };
}
