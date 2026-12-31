import test from "node:test";
import assert from "node:assert/strict";

// The persistent settings atom reads localStorage on mount and writes every
// update through its whitelist encoder. Provide a small browser-like stub so
// migration, persistence and reset semantics can be tested in Node.
const raw = new Map();
raw.set(
  "settings",
  JSON.stringify({
    fontSize: 20,
    maxWidth: 65,
    lineHeight: 1.7,
    fontFamily: "serif",
    titleFontSize: 2,
    interfaceFontSize: "18",
    syncInterval: "30",
    sortField: "created_at",
  }),
);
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
      if (typeof property === "string") return raw.has(property) ? raw.get(property) : undefined;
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

const { settingsState, updateSettings, resetSettings } = await import(
  "../../src/stores/settingsStore.js"
);
settingsState.subscribe(() => {});
const storedSettings = () => JSON.parse(localStorage.getItem("settings"));

test("old stored settings migrate to fluid width and keep unrelated values", () => {
  const state = settingsState.get();
  assert.equal(state.readingWidthMode, "fluid");
  assert.equal(state.readingWidthPercent, 100);
  assert.equal(state.readingMaxWidthPx, 900);
  assert.equal(state.maxWidth, 65);
  assert.equal(state.fontSize, 20);
  assert.equal(state.lineHeight, 1.7);
  assert.equal(state.fontFamily, "serif");
  assert.equal(state.titleFontSize, 2);
  assert.equal(state.interfaceFontSize, "18");
  assert.equal(state.syncInterval, "30");
  assert.equal(state.sortField, "created_at");
  assert.equal(state.unreadFeedVisibility, "session");
});

test("unread feed visibility defaults safely and persists all three modes", () => {
  updateSettings({ unreadFeedVisibility: "bogus" });
  assert.equal(settingsState.get().unreadFeedVisibility, "session");
  assert.equal(storedSettings().unreadFeedVisibility, "session");

  updateSettings({ unreadFeedVisibility: "strict" });
  assert.equal(settingsState.get().unreadFeedVisibility, "strict");
  assert.equal(storedSettings().unreadFeedVisibility, "strict");

  updateSettings({ unreadFeedVisibility: "all" });
  assert.equal(settingsState.get().unreadFeedVisibility, "all");
  assert.equal(storedSettings().unreadFeedVisibility, "all");

  resetSettings();
  // resetSettings only resets reading typography/width settings.
  assert.equal(settingsState.get().unreadFeedVisibility, "all");
});

test("article list density defaults safely and persists all four modes", () => {
  assert.equal(settingsState.get().articleListDensity, "comfortable");
  updateSettings({ articleListDensity: "bogus" });
  assert.equal(settingsState.get().articleListDensity, "comfortable");
  assert.equal(storedSettings().articleListDensity, "comfortable");

  for (const density of ["standard", "compact", "minimal"]) {
    updateSettings({ articleListDensity: density });
    assert.equal(settingsState.get().articleListDensity, density);
    assert.equal(storedSettings().articleListDensity, density);
  }

  resetSettings();
  // resetSettings only resets reading typography/width settings.
  assert.equal(settingsState.get().articleListDensity, "minimal");
});

test("width mode and values persist through the settings whitelist and remember previous values", () => {
  updateSettings({
    readingWidthMode: "percent",
    readingWidthPercent: 75,
    readingMaxWidthPx: 1200,
    unknownSetting: "ignored",
  });
  let stored = storedSettings();
  assert.equal(stored.readingWidthMode, "percent");
  assert.equal(stored.readingWidthPercent, 75);
  assert.equal(stored.readingMaxWidthPx, 1200);
  assert.equal("unknownSetting" in stored, false);
  updateSettings({ readingWidthMode: "fixed" });
  stored = storedSettings();
  assert.equal(stored.readingWidthMode, "fixed");
  assert.equal(stored.readingWidthPercent, 75);
  assert.equal(stored.readingMaxWidthPx, 1200);
  updateSettings({ readingWidthMode: "fluid" });
  stored = storedSettings();
  assert.equal(stored.readingWidthMode, "fluid");
  assert.equal(stored.readingWidthPercent, 75);
  assert.equal(stored.readingMaxWidthPx, 1200);
});

test("invalid width values are normalized before they reach CSS or storage", () => {
  updateSettings({
    readingWidthMode: "width:100vw",
    readingWidthPercent: 999,
    readingMaxWidthPx: "not-a-number",
  });
  const state = settingsState.get();
  assert.equal(state.readingWidthMode, "fluid");
  assert.equal(state.readingWidthPercent, 100);
  assert.equal(state.readingMaxWidthPx, 900);
  const stored = storedSettings();
  assert.equal(stored.readingWidthMode, "fluid");
  assert.equal(stored.readingWidthPercent, 100);
  assert.equal(stored.readingMaxWidthPx, 900);
});

test("changing width settings never changes body, title, line-height or interface typography", () => {
  updateSettings({
    fontSize: 22,
    titleFontSize: 1.6,
    lineHeight: 1.8,
    alignJustify: false,
    interfaceFontSize: "18",
    readingWidthMode: "fluid",
    readingWidthPercent: 75,
    readingMaxWidthPx: 1200,
  });
  const before = settingsState.get();
  for (const patch of [
    { readingWidthMode: "percent", readingWidthPercent: 50 },
    { readingWidthMode: "fixed", readingMaxWidthPx: 1600 },
    { readingWidthMode: "fluid" },
  ]) {
    updateSettings(patch);
    const after = settingsState.get();
    assert.equal(after.fontSize, before.fontSize);
    assert.equal(after.titleFontSize, before.titleFontSize);
    assert.equal(after.lineHeight, before.lineHeight);
    assert.equal(after.alignJustify, before.alignJustify);
    assert.equal(after.interfaceFontSize, before.interfaceFontSize);
  }
});

test("resetSettings restores the new width defaults and leaves unrelated settings alone", () => {
  updateSettings({
    readingWidthMode: "fixed",
    readingWidthPercent: 75,
    readingMaxWidthPx: 1200,
    fontSize: 22,
    lineHeight: 2,
    titleFontSize: 2,
    interfaceFontSize: "18",
    sortField: "created_at",
    syncInterval: "30",
  });
  resetSettings();
  const state = settingsState.get();
  assert.equal(state.readingWidthMode, "fluid");
  assert.equal(state.readingWidthPercent, 100);
  assert.equal(state.readingMaxWidthPx, 900);
  assert.equal(state.maxWidth, 65);
  assert.equal(state.fontSize, 16);
  assert.equal(state.lineHeight, 1.8);
  assert.equal(state.titleFontSize, 1.6);
  assert.equal(state.interfaceFontSize, "18");
  assert.equal(state.sortField, "created_at");
  assert.equal(state.syncInterval, "30");
  const stored = storedSettings();
  assert.equal(stored.readingWidthMode, "fluid");
  assert.equal(stored.readingWidthPercent, 100);
  assert.equal(stored.readingMaxWidthPx, 900);
});
