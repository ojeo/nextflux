import test from "node:test";
import assert from "node:assert/strict";
import {
  articleListDensities,
  DEFAULT_ARTICLE_LIST_DENSITY,
  normalizeArticleListDensity,
  getArticleListDensityStyle,
} from "../../src/domain/preferences/articleListDensity.js";
import { settingsDefaults } from "../../src/domain/preferences/settingsDefaults.js";

const toPx = (rem) => parseFloat(rem) * 16;

test("density defaults to comfortable and unknown values normalize safely", () => {
  assert.equal(DEFAULT_ARTICLE_LIST_DENSITY, "comfortable");
  assert.equal(settingsDefaults.articleListDensity, "comfortable");
  for (const value of [undefined, null, "", "bogus", 0, {}]) {
    assert.equal(normalizeArticleListDensity(value), "comfortable");
  }
  for (const density of articleListDensities) {
    assert.equal(normalizeArticleListDensity(density), density);
  }
});

test("density levels map to progressively tighter gaps and paddings", () => {
  const expectedContentGapPx = {
    comfortable: 32,
    standard: 24,
    compact: 16,
    minimal: 8,
  };
  let previous = Infinity;
  for (const density of articleListDensities) {
    const style = getArticleListDensityStyle(density);
    assert.deepEqual(
      Object.keys(style).sort(),
      ["--article-card-py", "--article-item-gap"],
    );
    const total =
      toPx(style["--article-item-gap"]) +
      toPx(style["--article-card-py"]) * 2;
    assert.equal(total, expectedContentGapPx[density]);
    assert.ok(total < previous);
    previous = total;
  }
});

test("unknown density falls back to the comfortable style", () => {
  assert.deepEqual(
    getArticleListDensityStyle("bogus"),
    getArticleListDensityStyle("comfortable"),
  );
});
