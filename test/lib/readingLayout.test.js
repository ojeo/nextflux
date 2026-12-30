import test from "node:test";
import assert from "node:assert/strict";
import { settingsDefaults } from "../../src/domain/preferences/settingsDefaults.js";
import {
  getReadingTypographyStyle,
  getReadingWidthStyle,
  getTitleFontSize,
  normalizeReadingMaxWidthPx,
  normalizeReadingSettings,
  normalizeReadingWidthMode,
  normalizeReadingWidthPercent,
} from "../../src/domain/preferences/readingLayout.js";

test("defaults use adaptive fluid width with no character or pixel cap", () => {
  assert.equal(settingsDefaults.readingWidthMode, "fluid");
  assert.equal(settingsDefaults.readingWidthPercent, 100);
  assert.equal(settingsDefaults.readingMaxWidthPx, 900);
  assert.deepEqual(getReadingWidthStyle(settingsDefaults), {
    width: "100%",
    maxWidth: "none",
  });
});

test("percent mode is relative to the containing reading area and keeps 100%", () => {
  assert.deepEqual(
    getReadingWidthStyle({ readingWidthMode: "percent", readingWidthPercent: 75 }),
    { width: "75%", maxWidth: "100%" },
  );
  assert.deepEqual(
    getReadingWidthStyle({ readingWidthMode: "percent", readingWidthPercent: 100 }),
    { width: "100%", maxWidth: "100%" },
  );
});

test("fixed mode uses a pixel max-width and shrinks below the cap", () => {
  assert.deepEqual(
    getReadingWidthStyle({ readingWidthMode: "fixed", readingMaxWidthPx: 900 }),
    { width: "100%", maxWidth: "900px" },
  );
  assert.deepEqual(
    getReadingWidthStyle({ readingWidthMode: "fixed", readingMaxWidthPx: 2400 }),
    { width: "100%", maxWidth: "2400px" },
  );
});

test("width style does not depend on font size, line height, title size or interface font", () => {
  const base = { readingWidthMode: "fixed", readingMaxWidthPx: 1600 };
  const first = getReadingWidthStyle({
    ...base,
    fontSize: 14,
    lineHeight: 1.2,
    titleFontSize: 1,
    interfaceFontSize: "18",
  });
  const second = getReadingWidthStyle({
    ...base,
    fontSize: 24,
    lineHeight: 2.5,
    titleFontSize: 3,
    interfaceFontSize: "14",
  });
  assert.deepEqual(first, second);
});

test("invalid modes and out-of-range or non-finite numbers are normalized safely", () => {
  assert.equal(normalizeReadingWidthMode("fluid"), "fluid");
  assert.equal(normalizeReadingWidthMode("percent"), "percent");
  assert.equal(normalizeReadingWidthMode("fixed"), "fixed");
  for (const value of ["width:100vw", "", null, undefined, 42, {}, []]) {
    assert.equal(normalizeReadingWidthMode(value), "fluid");
  }
  assert.equal(normalizeReadingWidthPercent(49), 50);
  assert.equal(normalizeReadingWidthPercent(101), 100);
  assert.equal(normalizeReadingWidthPercent(73), 75);
  assert.equal(normalizeReadingWidthPercent("80"), 80);
  assert.equal(normalizeReadingWidthPercent(Number.NaN), 100);
  assert.equal(normalizeReadingWidthPercent(Number.POSITIVE_INFINITY), 100);
  assert.equal(normalizeReadingMaxWidthPx(399), 400);
  assert.equal(normalizeReadingMaxWidthPx(2401), 2400);
  assert.equal(normalizeReadingMaxWidthPx(926), 950);
  assert.equal(normalizeReadingMaxWidthPx("900"), 900);
  assert.equal(normalizeReadingMaxWidthPx(Number.NaN), 900);
  assert.deepEqual(
    getReadingWidthStyle({
      readingWidthMode: "fixed; background: red",
      readingMaxWidthPx: "calc(100vw)",
    }),
    { width: "100%", maxWidth: "none" },
  );
  assert.deepEqual(
    getReadingWidthStyle({
      readingWidthMode: "fixed",
      readingMaxWidthPx: "calc(100vw)",
    }),
    { width: "100%", maxWidth: "900px" },
  );
});

test("body font sizes are exact CSS pixels including the distinct 22px step", () => {
  const expected = [14, 16, 18, 20, 22, 24];
  for (const fontSize of expected) {
    const style = getReadingTypographyStyle({ fontSize, lineHeight: 1.8 });
    assert.equal(style.fontSize, fontSize + "px");
    assert.equal(style.lineHeight, 1.8);
    assert.equal(typeof style.lineHeight, "number");
  }
  assert.equal(normalizeReadingSettings({ fontSize: 22 }).fontSize, 22);
  assert.equal(normalizeReadingSettings({ fontSize: 24 }).fontSize, 24);
  assert.equal(normalizeReadingSettings({ fontSize: 15 }).fontSize, 16);
  assert.equal(normalizeReadingSettings({ fontSize: Number.NaN }).fontSize, 16);
  assert.equal(normalizeReadingSettings({ fontSize: 100 }).fontSize, 24);
});

test("typography helpers normalize alignment, line height and title multiplier", () => {
  assert.equal(
    getReadingTypographyStyle({ alignJustify: true, fontSize: 18 }).textAlign,
    "justify",
  );
  assert.equal(getReadingTypographyStyle({ alignJustify: false }).textAlign, "left");
  assert.equal(getReadingTypographyStyle({ lineHeight: 9 }).lineHeight, 2.5);
  assert.equal(getReadingTypographyStyle({ lineHeight: "bad" }).lineHeight, 1.8);
  assert.equal(getTitleFontSize({ fontSize: 22, titleFontSize: 1.6 }), 35.2);
  assert.equal(getTitleFontSize({ fontSize: 24, titleFontSize: 1.6 }), 38.4);
});

test("normalizing old settings fills the new width fields without touching typography", () => {
  const normalized = normalizeReadingSettings({
    fontSize: 20,
    lineHeight: 1.7,
    fontFamily: "serif",
    titleFontSize: 2,
    alignJustify: true,
    titleAlignType: "center",
    maxWidth: 65,
  });
  assert.deepEqual(normalized, {
    readingWidthMode: "fluid",
    readingWidthPercent: 100,
    readingMaxWidthPx: 900,
    fontSize: 20,
    lineHeight: 1.7,
    fontFamily: "serif",
    titleFontSize: 2,
    alignJustify: true,
    titleAlignType: "center",
  });
});
