import {
  isCanonicalArticleDate,
  withNormalizedArticleDates,
} from "../../domain/articles/articleDates.js";

const CHUNK_SIZE = 1000;

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Raw IndexedDB key-cursor scan used inside the versionchange transaction.
// It only reads keys (never record values) and avoids Dexie's per-item
// wrapper overhead, which otherwise dominates large upgrade times.
async function scanWithRawIdb(idbtrans, anomalies) {
  const store = idbtrans.objectStore("articles");
  const total = await requestToPromise(store.count());
  if (total === 0) return;
  for (const field of ["published_at", "created_at"]) {
    const index = store.index(field);
    const indexedCount = await requestToPromise(index.count());
    const needsMissingScan = indexedCount < total;
    const indexedIds = needsMissingScan ? new Set() : null;
    await new Promise((resolve, reject) => {
      const request = index.openKeyCursor();
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) {
          resolve();
          return;
        }
        if (indexedIds) indexedIds.add(cursor.primaryKey);
        if (!isCanonicalArticleDate(cursor.key)) {
          anomalies.add(cursor.primaryKey);
        }
        cursor.continue();
      };
    });
    if (needsMissingScan) {
      await new Promise((resolve, reject) => {
        const request = store.openKeyCursor();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) {
            resolve();
            return;
          }
          if (!indexedIds.has(cursor.primaryKey)) {
            anomalies.add(cursor.primaryKey);
          }
          cursor.continue();
        };
      });
    }
  }
  return total;
}

async function scanWithDexie(table, anomalies) {
  const total = await table.count();
  if (total === 0) return total;
  for (const field of ["published_at", "created_at"]) {
    const indexedIds = new Set();
    await table.orderBy(field).eachKey((key, cursor) => {
      indexedIds.add(cursor.primaryKey);
      if (!isCanonicalArticleDate(key)) anomalies.add(cursor.primaryKey);
    });
    if (indexedIds.size < total) {
      await table
        .toCollection()
        .eachPrimaryKey((primaryKey) => {
          if (!indexedIds.has(primaryKey)) anomalies.add(primaryKey);
        });
    }
  }
  return total;
}

// Safe, targeted backfill used by the v13 upgrade. It only scans index keys to
// find legacy records whose date fields are missing, invalid or not canonical
// UTC ISO strings, then rewrites just those records (content is preserved
// byte-for-byte). Records that are already canonical are never deserialized.
export async function backfillArticleDates(
  table,
  { now = () => Date.now(), idbtrans = null } = {},
) {
  const startedAtMs = now();
  const anomalies = new Set();
  const scanStartMs = now();
  let total;
  if (idbtrans) {
    total = await scanWithRawIdb(idbtrans, anomalies);
  } else {
    total = await scanWithDexie(table, anomalies);
  }
  const scanMs = now() - scanStartMs;
  const writeStartMs = now();
  let normalized = 0;
  const anomalyIds = Array.from(anomalies);
  for (let offset = 0; offset < anomalyIds.length; offset += CHUNK_SIZE) {
    const chunk = anomalyIds.slice(offset, offset + CHUNK_SIZE);
    const rows = await table.bulkGet(chunk);
    const updates = [];
    for (const row of rows) {
      if (!row) continue;
      const next = withNormalizedArticleDates(row);
      if (next !== row) updates.push(next);
    }
    if (updates.length) {
      await table.bulkPut(updates);
      normalized += updates.length;
    }
  }
  const writeMs = now() - writeStartMs;
  const finishedAtMs = now();
  return {
    schemaVersion: 13,
    scanMs,
    writeMs,
    startedAt: new Date(startedAtMs).toISOString(),
    finishedAt: new Date(finishedAtMs).toISOString(),
    durationMs: finishedAtMs - startedAtMs,
    total,
    anomalies: anomalyIds.length,
    normalized,
  };
}
