import Dexie from "dexie";
import { atom } from "nanostores";
import { reportError } from "@/lib/errors.js";
import { sessionAccount } from "@/stores/authStore.js";
import { backfillArticleDates } from "@/db/migrations/articleDateBackfill.js";

export const db = new Dexie(
  sessionAccount.databaseName || "minifluxReader:anonymous",
);

// Non-destructive database notices consumed by SessionNotices (toast).
export const databaseNotice = atom(null);
let lastNoticeKey = null;
function setDatabaseNotice(key) {
  if (lastNoticeKey === key) return;
  lastNoticeKey = key;
  databaseNotice.set({ key, at: Date.now() });
}
function clearDatabaseNotice() {
  lastNoticeKey = null;
  databaseNotice.set(null);
}

window.addEventListener("nextflux:logout", () => db.close());

// Another tab needs a newer schema or is opening the DB while this tab holds it.
// Keep all cached data; ask the user to refresh/close the other tab instead of
// ever deleting the IndexedDB database.
db.on("versionchange", () => {
  setDatabaseNotice("database.versionchange");
  db.close();
});
db.on("blocked", () => {
  setDatabaseNotice("database.blocked");
});

db.version(11).stores({
  articles:
    "id, feedId, status, starred, created_at, [status+feedId], [starred+feedId]",
  categories: "id, title",
  feeds: "id, url",
  feedIcons: "feedId",
});

db.version(12)
  .stores({
    articles:
      "id, feedId, status, starred, created_at, published_at, [status+feedId], [starred+feedId]",
    categories: "id, title",
    feeds: "id, url",
    feedIcons: "feedId",
  })
  .upgrade((transaction) =>
    transaction.table("articles").where("status").equals("removed").delete(),
  );

// v13: minimal scope-first compound index set for the local article list. All
// old indexes are kept. "all" merges unread+read status streams. Single-feed
// starred views use the existing [starred+feedId] index, and large scopes with
// the non-default created_at sort keep the verified orderBy fallback. id is the
// stable tie-breaker (or sits directly before the trailing feedId on global
// indexes). Benchmarks (docs/perf) show why only these four are added.
const V13_ARTICLE_INDEXES = [
  "id",
  "feedId",
  "status",
  "starred",
  "created_at",
  "published_at",
  "[status+feedId]",
  "[starred+feedId]",
  "[feedId+status+published_at+id]",
  "[feedId+status+created_at+id]",
  "[status+published_at+id+feedId]",
  "[starred+published_at+id+feedId]",
].join(", ");

db.version(13)
  .stores({
    articles: V13_ARTICLE_INDEXES,
    categories: "id, title",
    feeds: "id, url",
    feedIcons: "feedId",
    meta: "key",
  })
  .upgrade(async (transaction) => {
    // Large caches can take a while to add indexes; tell the user to wait
    // instead of showing an empty database. Never delete cached data.
    setDatabaseNotice("database.migrating");
    // Runs inside the versionchange transaction: if it fails, the whole
    // upgrade rolls back to the previous schema and cached data is preserved.
    const stats = await backfillArticleDates(transaction.table("articles"), {
      idbtrans: transaction.idbtrans,
    });
    await transaction.table("meta").put({
      key: "migration:v13",
      ...stats,
      articles: stats.total,
    });
  });

db.open()
  .then(() => {
    if (databaseNotice.get()?.key === "database.migrating") {
      clearDatabaseNotice();
    }
  })
  .catch((error) => {
  reportError(error, "database.open");
  if (
    error?.name === "VersionError" ||
    error?.name === "UpgradeError" ||
    error?.name === "BlockedError" ||
    error?.name === "InvalidStateError"
  ) {
    setDatabaseNotice("database.openFailed");
  }
  // Never delete the database automatically: cached articles, icons, accounts
  // and sync watermarks must survive a failed or interrupted upgrade.
  return undefined;
  });