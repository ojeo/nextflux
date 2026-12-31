import test from "node:test";
import assert from "node:assert/strict";
import {
  createSettingsBackup,
  parseSettingsBackup,
  MAX_BACKUP_BYTES,
} from "../../src/domain/preferences/settingsBackup.js";
import { settingsDefaults } from "../../src/domain/preferences/settingsDefaults.js";

const input = () => ({
  settings: {
    ...settingsDefaults,
    fontSize: 20,
    aiApiKey: "secret",
    token: "login-secret",
  },
  theme: { themeMode: "dark", lightTheme: "stone", darkTheme: "nord-dark" },
  language: "zh-CN",
});

test("preferences round-trip including theme, language and multiline AI prompts without credentials", () => {
  const source = input();
  source.settings.aiPrompt = "总结文章。\n保留重点。";
  const backup = createSettingsBackup(source, new Date("2026-10-02T00:00:00Z"));
  const text = JSON.stringify(backup);
  assert.equal(backup.exportedAt, "2026-10-02T00:00:00.000Z");
  assert.equal(text.includes("secret"), false);
  const restored = parseSettingsBackup(text);
  const expected = { ...source.settings };
  delete expected.aiApiKey;
  delete expected.token;
  assert.deepEqual(restored, { ...source, settings: expected });
});

test("restore ignores credentials and unknown keys and supports partial older settings", () => {
  const backup = createSettingsBackup(input());
  backup.settings = JSON.parse(
    '{"fontSize":18,"aiApiKey":"bad","password":"bad","__proto__":{"polluted":true},"futureSetting":true}',
  );
  backup.auth = { token: "bad" };
  const restored = parseSettingsBackup(JSON.stringify(backup));
  assert.deepEqual(restored.settings, { fontSize: 18 });
  const merged = {
    ...settingsDefaults,
    aiApiKey: "current",
    ...restored.settings,
  };
  assert.equal(merged.aiApiKey, "current");
  assert.equal(merged.polluted, undefined);
});

test("invalid files, schemas, versions, themes and languages are rejected", () => {
  for (const text of ["", "<opml/>", "null", "[]", "{}", "{broken"]) {
    assert.throws(() => parseSettingsBackup(text), /invalidBackup/);
  }
  for (const patch of [
    { format: "other" },
    { theme: null },
    { theme: { themeMode: "invalid" } },
    { language: "unknown" },
    { settings: [] },
    { settings: {} },
  ]) {
    assert.throws(
      () =>
        parseSettingsBackup(
          JSON.stringify({ ...createSettingsBackup(input()), ...patch }),
        ),
      /invalidBackup/,
    );
  }
  assert.throws(
    () =>
      parseSettingsBackup(
        JSON.stringify({ ...createSettingsBackup(input()), version: 2 }),
      ),
    /unsupportedVersion/,
  );
});

test("invalid settings reject the entire file instead of applying a valid subset", () => {
  for (const settings of [
    { fontSize: "20" },
    { fontSize: 500 },
    { lineHeight: -1 },
    { maxWidth: 65.5 },
    { titleLines: 1.5 },
    { showFavicon: "true" },
    { sortField: "unknown" },
    { syncInterval: "-1" },
    { aiBaseUrl: "javascript:alert(1)" },
    { aiBaseUrl: "https://user:secret@example.com" },
    { aiModel: " " },
    { readingWidthMode: "viewport" },
    { readingWidthPercent: 45 },
    { readingWidthPercent: 62 },
    { readingWidthPercent: "75" },
    { readingMaxWidthPx: 350 },
    { readingMaxWidthPx: 2450 },
    { readingMaxWidthPx: 925 },
    { readingMaxWidthPx: "900" },
    { unreadFeedVisibility: "viewport" },
    { unreadFeedVisibility: "" },
    { unreadFeedVisibility: 1 },
    { articleListDensity: "spacious" },
    { articleListDensity: 1 },
  ]) {
    const backup = createSettingsBackup(input());
    Object.assign(backup.settings, settings);
    assert.throws(
      () => parseSettingsBackup(JSON.stringify(backup)),
      /invalidBackup/,
    );
  }
});

test("oversized and multibyte files are bounded by bytes", () => {
  assert.throws(
    () => parseSettingsBackup(" ".repeat(MAX_BACKUP_BYTES + 1)),
    /invalidBackup/,
  );
  assert.throws(
    () => parseSettingsBackup("文".repeat(MAX_BACKUP_BYTES / 2)),
    /invalidBackup/,
  );
});

test("new reading width settings round-trip in backups", () => {
  const source = input();
  source.settings.readingWidthMode = "fixed";
  source.settings.readingWidthPercent = 75;
  source.settings.readingMaxWidthPx = 1200;
  const backup = createSettingsBackup(source);
  assert.equal(backup.settings.readingWidthMode, "fixed");
  assert.equal(backup.settings.readingWidthPercent, 75);
  assert.equal(backup.settings.readingMaxWidthPx, 1200);
  const restored = parseSettingsBackup(JSON.stringify(backup));
  assert.equal(restored.settings.readingWidthMode, "fixed");
  assert.equal(restored.settings.readingWidthPercent, 75);
  assert.equal(restored.settings.readingMaxWidthPx, 1200);
  assert.equal(restored.settings.fontSize, 20);
});

test("old backups that only contain ch-based maxWidth migrate to fluid without losing other settings", () => {
  const backup = createSettingsBackup(input());
  delete backup.settings.readingWidthMode;
  delete backup.settings.readingWidthPercent;
  delete backup.settings.readingMaxWidthPx;
  backup.settings.maxWidth = 50;
  backup.settings.fontSize = 18;
  const restored = parseSettingsBackup(JSON.stringify(backup));
  assert.equal(restored.settings.readingWidthMode, "fluid");
  assert.equal(restored.settings.readingWidthPercent, 100);
  assert.equal(restored.settings.readingMaxWidthPx, 900);
  assert.equal(restored.settings.maxWidth, 50);
  assert.equal(restored.settings.fontSize, 18);
  assert.equal("aiApiKey" in restored.settings, false);
});

test("partial backups without width fields still restore only the supplied fields", () => {
  const backup = createSettingsBackup(input());
  backup.settings = { fontSize: 22 };
  const restored = parseSettingsBackup(JSON.stringify(backup));
  assert.deepEqual(restored.settings, { fontSize: 22 });
});

test("unread feed visibility round-trips and older backups keep the default", () => {
  const source = input();
  source.settings.unreadFeedVisibility = "strict";
  const backup = createSettingsBackup(source);
  assert.equal(backup.settings.unreadFeedVisibility, "strict");
  assert.equal(parseSettingsBackup(JSON.stringify(backup)).settings.unreadFeedVisibility, "strict");

  const oldBackup = createSettingsBackup(input());
  delete oldBackup.settings.unreadFeedVisibility;
  const restored = parseSettingsBackup(JSON.stringify(oldBackup));
  assert.equal("unreadFeedVisibility" in restored.settings, false);
  assert.equal(
    { ...settingsDefaults, ...restored.settings }.unreadFeedVisibility,
    "session",
  );
});

test("article list density round-trips and older backups keep the default", () => {
  const source = input();
  source.settings.articleListDensity = "compact";
  const backup = createSettingsBackup(source);
  assert.equal(backup.settings.articleListDensity, "compact");
  assert.equal(
    parseSettingsBackup(JSON.stringify(backup)).settings.articleListDensity,
    "compact",
  );

  const oldBackup = createSettingsBackup(input());
  delete oldBackup.settings.articleListDensity;
  const restored = parseSettingsBackup(JSON.stringify(oldBackup));
  assert.equal("articleListDensity" in restored.settings, false);
  assert.equal(
    { ...settingsDefaults, ...restored.settings }.articleListDensity,
    "comfortable",
  );
});
