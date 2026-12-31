import { persistentAtom } from "@nanostores/persistent";

import { settingsDefaults as defaultValue } from "../domain/preferences/settingsDefaults.js";
import { normalizeReadingSettings } from "../domain/preferences/readingLayout.js";
import { normalizeArticleListDensity } from "../domain/preferences/articleListDensity.js";
import { normalizeUnreadFeedVisibility } from "../domain/feeds/feedReadingSession.js";
import { isDesktopRuntime } from "../desktop/runtime.js";

export const settingsState = persistentAtom("settings", defaultValue, {
  encode: (value) => {
    const filteredValue = Object.keys(value).reduce((acc, key) => {
      if (key in defaultValue) {
        acc[key] = value[key];
      }
      return acc;
    }, {});
    // Desktop stores the AI provider key through the native DPAPI layer.
    // Keep it in memory during the session, never in LocalStorage.
    if (isDesktopRuntime()) {
      filteredValue.aiApiKey = "";
    }
    filteredValue.unreadFeedVisibility = normalizeUnreadFeedVisibility(
      value.unreadFeedVisibility,
    );
    filteredValue.articleListDensity = normalizeArticleListDensity(
      value.articleListDensity,
    );
    return JSON.stringify(filteredValue);
  },
  decode: (str) => {
    let storedValue = {};
    try {
      const parsed = JSON.parse(str);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        storedValue = parsed;
      }
    } catch {
      storedValue = {};
    }
    const merged = Object.fromEntries(
      Object.entries(defaultValue).map(([key, value]) => [
        key,
        key in storedValue ? storedValue[key] : value,
      ]),
    );
    // Old settings without the new width fields migrate to the defaults
    // (fluid / 100% / 900px). Legacy maxWidth is kept but never used for layout.
    return {
      ...merged,
      ...normalizeReadingSettings(merged),
      unreadFeedVisibility: normalizeUnreadFeedVisibility(
        merged.unreadFeedVisibility,
      ),
      articleListDensity: normalizeArticleListDensity(
        merged.articleListDensity,
      ),
    };
  },
});

export const updateSettings = (settingsChanges) => {
  const next = { ...settingsState.get(), ...settingsChanges };
  settingsState.set({
    ...next,
    ...normalizeReadingSettings(next),
    unreadFeedVisibility: normalizeUnreadFeedVisibility(
      next.unreadFeedVisibility,
    ),
    articleListDensity: normalizeArticleListDensity(next.articleListDensity),
  });
};

export const resetSettings = () => {
  // 定义阅读相关的设置项
  const readingSettings = [
    "lineHeight",
    "fontSize",
    "maxWidth",
    "readingWidthMode",
    "readingWidthPercent",
    "readingMaxWidthPx",
    "alignJustify",
    "fontFamily",
    "titleFontSize",
    "titleAlignType",
    "autoHideToolbar",
    "showReadingRail",
    "useThirdPartyMediaPlayer",
    "showLineNumbers",
    "forceDarkCodeTheme",
  ];
  const currentSettings = settingsState.get();
  const newSettings = { ...currentSettings };

  // 只重置阅读相关的设置
  readingSettings.forEach((key) => {
    newSettings[key] = defaultValue[key];
  });

  settingsState.set(newSettings);
};
