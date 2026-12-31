import test from "node:test";
import assert from "node:assert/strict";
import zhCN from "../../src/i18n/locales/zh-CN.js";
import enUS from "../../src/i18n/locales/en-US.js";
import frFR from "../../src/i18n/locales/fr-FR.js";
import trTR from "../../src/i18n/locales/tr-TR.js";

const locales = { "zh-CN": zhCN, "en-US": enUS, "fr-FR": frFR, "tr-TR": trTR };

test("all locales provide the confirmation copy with scope and count placeholders", () => {
  for (const [name, locale] of Object.entries(locales)) {
    const copy = locale.articleList?.markAllReadConfirm;
    assert.ok(copy, name + " is missing markAllReadConfirm");
    for (const key of [
      "title",
      "descriptionFeed",
      "descriptionCategory",
      "descriptionAll",
      "failed",
    ]) {
      assert.ok(
        typeof copy[key] === "string" && copy[key].trim().length > 0,
        name + " is missing " + key,
      );
    }
    assert.ok(
      copy.descriptionFeed.includes("{{name}}") &&
        copy.descriptionFeed.includes("{{count}}"),
      name + " feed description placeholders",
    );
    assert.ok(
      copy.descriptionCategory.includes("{{name}}") &&
        copy.descriptionCategory.includes("{{count}}"),
      name + " category description placeholders",
    );
    assert.ok(
      copy.descriptionAll.includes("{{count}}") &&
        !copy.descriptionAll.includes("{{name}}"),
      name + " global description placeholders",
    );
    assert.ok(locale.articleList?.markAllRead, name + " is missing confirm text");
    assert.ok(locale.common?.cancel, name + " is missing cancel text");
    assert.ok(locale.common?.close, name + " is missing close text");
    assert.ok(locale.common?.processing, name + " is missing processing text");
  }
});

test("Chinese copy matches the required scope descriptions", () => {
  const copy = zhCN.articleList.markAllReadConfirm;
  assert.equal(copy.title, "全部标记为已读？");
  assert.match(
    copy.descriptionFeed,
    /^将「\{\{name\}\}」中的 \{\{count\}\} 篇未读文章全部标记为已读。之后仍可重新标记为未读。$/, 
  );
  assert.match(
    copy.descriptionCategory,
    /^将「\{\{name\}\}」分类中的 \{\{count\}\} 篇未读文章全部标记为已读。之后仍可重新标记为未读。$/, 
  );
  assert.match(
    copy.descriptionAll,
    /^将全部 \{\{count\}\} 篇未读文章标记为已读。之后仍可重新标记为未读。$/, 
  );
});
