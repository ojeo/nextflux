import test from "node:test";
import assert from "node:assert/strict";

const raw = new Map();
raw.set(
  "settings",
  JSON.stringify({ fontSize: 18, unreadFeedVisibility: "not-a-mode" }),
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
      if (typeof property === "string") {
        return raw.has(property) ? raw.get(property) : undefined;
      }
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

test("invalid stored unread feed visibility falls back to session without losing other settings", () => {
  const state = settingsState.get();
  assert.equal(state.unreadFeedVisibility, "session");
  assert.equal(state.fontSize, 18);
  updateSettings({ unreadFeedVisibility: "all" });
  assert.equal(settingsState.get().unreadFeedVisibility, "all");
  assert.equal(
    JSON.parse(localStorage.getItem("settings")).unreadFeedVisibility,
    "all",
  );
  assert.equal(JSON.parse(localStorage.getItem("settings")).fontSize, 18);
});
