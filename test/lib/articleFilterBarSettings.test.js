import test from "node:test";
import assert from "node:assert/strict";
import { settingsDefaults } from "../../src/domain/preferences/settingsDefaults.js";
import {
  createSettingsBackup,
  parseSettingsBackup,
} from "../../src/domain/preferences/settingsBackup.js";
import zhCN from "../../src/i18n/locales/zh-CN.js";
import enUS from "../../src/i18n/locales/en-US.js";
import frFR from "../../src/i18n/locales/fr-FR.js";
import trTR from "../../src/i18n/locales/tr-TR.js";

const raw = new Map();
// Older stored settings do not contain autoHideArticleFilterBar.
raw.set("settings", JSON.stringify({ fontSize: 20, sortField: "created_at" }));
const storage = new Proxy(
  {
    getItem: (key) => (raw.has(key) ? raw.get(key) : null),
    setItem: (key, value) => raw.set(key, String(value)),
    removeItem: (key) => raw.delete(key),
    clear: () => raw.clear(),
    key: (index) => Array.from(raw.keys())[index] ?? null,
  },
  {
    get(target, property) {
      if (property in target) return target[property];
      if (typeof property === "string")
        return raw.has(property) ? raw.get(property) : undefined;
      return undefined;
    },
    set(target, property, value) {
      if (typeof property === "string") {
        raw.set(property, String(value));
        return true;
      }
      return false;
    },
    deleteProperty(target, property) {
      raw.delete(property);
      return true;
    },
  },
);
Object.defineProperty(globalThis, "localStorage", {
  value: storage,
  configurable: true,
  writable: true,
});
globalThis.window = { addEventListener() {}, removeEventListener() {} };
const { settingsState, updateSettings } = await import(
  "../../src/stores/settingsStore.js"
);
settingsState.subscribe(() => {});
const storedSettings = () => JSON.parse(localStorage.getItem("settings"));

test("auto-hide setting defaults to true and migrates old stored settings", () => {
  assert.equal(settingsDefaults.autoHideArticleFilterBar, true);
  const state = settingsState.get();
  assert.equal(state.autoHideArticleFilterBar, true);
  assert.equal(state.fontSize, 20);
  assert.equal(state.sortField, "created_at");
});

test("auto-hide setting persists through the settings whitelist", () => {
  updateSettings({ autoHideArticleFilterBar: false });
  assert.equal(settingsState.get().autoHideArticleFilterBar, false);
  assert.equal(storedSettings().autoHideArticleFilterBar, false);
  updateSettings({ autoHideArticleFilterBar: true });
  assert.equal(settingsState.get().autoHideArticleFilterBar, true);
  assert.equal(storedSettings().autoHideArticleFilterBar, true);
  updateSettings({ autoHideArticleFilterBar: false });
  assert.equal(storedSettings().autoHideArticleFilterBar, false);
});

test("settings backup round-trips the auto-hide flag and rejects invalid values", () => {
  const source = () => ({
    settings: { ...settingsDefaults, autoHideArticleFilterBar: false },
    theme: { themeMode: "light", lightTheme: "light", darkTheme: "dark" },
    language: "zh-CN",
  });
  const backup = createSettingsBackup(source());
  assert.equal(backup.settings.autoHideArticleFilterBar, false);
  const restored = parseSettingsBackup(JSON.stringify(backup));
  assert.equal(restored.settings.autoHideArticleFilterBar, false);

  const older = createSettingsBackup(source());
  delete older.settings.autoHideArticleFilterBar;
  const restoredOlder = parseSettingsBackup(JSON.stringify(older));
  assert.equal("autoHideArticleFilterBar" in restoredOlder.settings, false);
  const merged = { ...settingsDefaults, ...restoredOlder.settings };
  assert.equal(merged.autoHideArticleFilterBar, true);

  const invalid = createSettingsBackup(source());
  invalid.settings.autoHideArticleFilterBar = "true";
  assert.throws(
    () => parseSettingsBackup(JSON.stringify(invalid)),
    /invalidBackup/,
  );
});

test("all four locales provide the auto-hide setting label and description", () => {
  for (const [name, locale] of Object.entries({
    "zh-CN": zhCN,
    "en-US": enUS,
    "fr-FR": frFR,
    "tr-TR": trTR,
  })) {
    const appearance = locale.settings?.appearance;
    for (const key of [
      "autoHideArticleFilterBar",
      "autoHideArticleFilterBarDescription",
    ]) {
      assert.ok(
        typeof appearance?.[key] === "string" &&
          appearance[key].trim().length > 0,
        `${name} is missing ${key}`,
      );
    }
  }
  assert.equal(
    zhCN.settings.appearance.autoHideArticleFilterBar,
    "自动隐藏文章筛选工具栏",
  );
});
