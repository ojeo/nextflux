// Pure helpers for keeping the sidebar anchored when cleanup removes rows.
export function pickFeedScrollAnchor({ keys = [], rects = [], viewportTop = 0 } = {}) {
  for (let index = 0; index < keys.length; index += 1) {
    const rect = rects[index];
    if (!rect) continue;
    if (rect.bottom > viewportTop + 1) {
      return {
        key: keys[index],
        keys: [...keys],
        offset: rect.top - viewportTop,
      };
    }
  }
  return null;
}

export function pickSurvivingAnchorKey(anchor, isExisting) {
  if (!anchor || typeof isExisting !== "function") return null;
  if (isExisting(anchor.key)) return anchor.key;
  const index = anchor.keys.indexOf(anchor.key);
  if (index < 0) return null;
  for (let next = index + 1; next < anchor.keys.length; next += 1) {
    if (isExisting(anchor.keys[next])) return anchor.keys[next];
  }
  for (let previous = index - 1; previous >= 0; previous -= 1) {
    if (isExisting(anchor.keys[previous])) return anchor.keys[previous];
  }
  return null;
}

export function computeFeedScrollAdjustment({
  anchor,
  rowTop,
  viewportTop,
} = {}) {
  if (!anchor || !Number.isFinite(rowTop) || !Number.isFinite(viewportTop)) {
    return 0;
  }
  return rowTop - viewportTop - anchor.offset;
}
