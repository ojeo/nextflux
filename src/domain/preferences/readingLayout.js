import { settingsDefaults } from "./settingsDefaults.js";

export const READING_WIDTH_MODES = ["fluid", "percent", "fixed"];
export const READING_WIDTH_PERCENT_RANGE = { min: 50, max: 100, step: 5, fallback: 100 };
export const READING_MAX_WIDTH_PX_RANGE = { min: 400, max: 2400, step: 50, fallback: 900 };
export const READING_FONT_SIZE_RANGE = { min: 14, max: 24, step: 2, fallback: 16 };
export const READING_LINE_HEIGHT_RANGE = { min: 1.2, max: 2.5, fallback: 1.8 };
export const READING_TITLE_FONT_SIZE_RANGE = { min: 1, max: 3, fallback: 1.6 };

function toFiniteNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function snapToStep(value, range) {
  const numeric = toFiniteNumber(value);
  if (numeric === null) return range.fallback;
  const clamped = clamp(numeric, range.min, range.max);
  const steps = Math.round((clamped - range.min) / range.step);
  return Number((range.min + steps * range.step).toFixed(6));
}

export function normalizeReadingWidthMode(value) {
  return READING_WIDTH_MODES.includes(value)
    ? value
    : settingsDefaults.readingWidthMode;
}

export function normalizeReadingWidthPercent(value) {
  return snapToStep(value, READING_WIDTH_PERCENT_RANGE);
}

export function normalizeReadingMaxWidthPx(value) {
  return snapToStep(value, READING_MAX_WIDTH_PX_RANGE);
}

export function normalizeReadingFontSize(value) {
  return snapToStep(value, READING_FONT_SIZE_RANGE);
}

export function normalizeLineHeight(value) {
  const numeric = toFiniteNumber(value);
  if (numeric === null) return settingsDefaults.lineHeight;
  return Number(
    clamp(numeric, READING_LINE_HEIGHT_RANGE.min, READING_LINE_HEIGHT_RANGE.max).toFixed(2),
  );
}

export function normalizeTitleFontSize(value) {
  const numeric = toFiniteNumber(value);
  if (numeric === null) return settingsDefaults.titleFontSize;
  return Number(
    clamp(
      numeric,
      READING_TITLE_FONT_SIZE_RANGE.min,
      READING_TITLE_FONT_SIZE_RANGE.max,
    ).toFixed(2),
  );
}

export function normalizeFontFamily(value) {
  return typeof value === "string" && value.trim()
    ? value
    : settingsDefaults.fontFamily;
}

export function normalizeTitleAlignType(value) {
  return value === "center" ? "center" : "left";
}

export function normalizeReadingSettings(settings = {}) {
  const source =
    settings && typeof settings === "object" ? settings : {};
  return {
    readingWidthMode: normalizeReadingWidthMode(source.readingWidthMode),
    readingWidthPercent: normalizeReadingWidthPercent(source.readingWidthPercent),
    readingMaxWidthPx: normalizeReadingMaxWidthPx(source.readingMaxWidthPx),
    fontSize: normalizeReadingFontSize(source.fontSize),
    lineHeight: normalizeLineHeight(source.lineHeight),
    fontFamily: normalizeFontFamily(source.fontFamily),
    titleFontSize: normalizeTitleFontSize(source.titleFontSize),
    alignJustify: Boolean(source.alignJustify),
    titleAlignType: normalizeTitleAlignType(source.titleAlignType),
  };
}

/**
 * Pure width calculation. The returned values are safe CSS declarations and
 * never include raw user input: mode, percent and px are normalized first.
 * Percent is relative to the actual reading panel width (the containing block),
 * never the viewport, and fixed px shrinks automatically via max-width.
 */
export function getReadingWidthStyle(settings = {}) {
  const normalized = normalizeReadingSettings(settings);
  switch (normalized.readingWidthMode) {
    case "percent":
      return {
        width: normalized.readingWidthPercent + "%",
        maxWidth: "100%",
      };
    case "fixed":
      return {
        width: "100%",
        maxWidth: normalized.readingMaxWidthPx + "px",
      };
    default:
      return { width: "100%", maxWidth: "none" };
  }
}

/**
 * Body typography is independent from width. fontSize is an explicit CSS px
 * value; lineHeight is a unitless multiplier so child sizes scale naturally.
 */
export function getReadingTypographyStyle(settings = {}) {
  const normalized = normalizeReadingSettings(settings);
  return {
    fontSize: normalized.fontSize + "px",
    lineHeight: normalized.lineHeight,
    textAlign: normalized.alignJustify ? "justify" : "left",
  };
}

export function getTitleFontSize(settings = {}) {
  const normalized = normalizeReadingSettings(settings);
  return Number((normalized.titleFontSize * normalized.fontSize).toFixed(2));
}
