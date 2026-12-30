import test from "node:test";
import assert from "node:assert/strict";
import { backfillArticleDates } from "../../src/db/migrations/articleDateBackfill.js";
import { isCanonicalArticleDate } from "../../src/domain/articles/articleDates.js";

class FakeIndexedTable {
  constructor(rows) {
    this.rows = new Map(rows.map((row) => [row.id, row]));
    this.puts = 0;
  }
  async count() {
    return this.rows.size;
  }
  orderBy(field) {
    const self = this;
    return {
      async eachKey(callback) {
        const indexed = [...self.rows.values()]
          .filter((row) => row[field] !== undefined && row[field] !== null)
          .sort((left, right) => (left[field] < right[field] ? -1 : left[field] > right[field] ? 1 : 0));
        for (const row of indexed) callback(row[field], { primaryKey: row.id });
      },
    };
  }
  toCollection() {
    const self = this;
    return {
      async eachPrimaryKey(callback) {
        for (const id of self.rows.keys()) callback(id);
      },
    };
  }
  async bulkGet(ids) {
    return ids.map((id) => this.rows.get(id));
  }
  async bulkPut(rows) {
    for (const row of rows) {
      this.rows.set(row.id, row);
      this.puts += 1;
    }
  }
}

test("v13 backfill rewrites only anomalous date records and preserves content", async () => {
  const rows = [
    {
      id: 1,
      published_at: "2026-01-01T00:00:00.000Z",
      created_at: "2026-01-01T00:01:00.000Z",
      content: "<p>canonical</p>",
      status: "unread",
      starred: 1,
    },
    {
      id: 2,
      published_at: "2026-01-02T08:00:00+08:00",
      created_at: "2026-01-02T00:01:00Z",
      content: "<p>offset</p>",
      status: "read",
      starred: 0,
    },
    {
      id: 3,
      published_at: undefined,
      created_at: "2026-01-03T00:00:00Z",
      content: "<p>missing</p>",
      status: "unread",
      starred: 0,
    },
    {
      id: 4,
      published_at: "invalid-date",
      created_at: null,
      content: "<p>invalid</p>",
      status: "read",
      starred: 1,
    },
  ];
  const table = new FakeIndexedTable(rows);
  const stats = await backfillArticleDates(table, { now: (() => { let t = 1000; return () => t++; })() });
  assert.equal(stats.total, 4);
  assert.equal(stats.anomalies, 3);
  assert.equal(stats.normalized, 3);
  assert.equal(table.puts, 3);
  assert.equal(table.rows.get(2).published_at, "2026-01-02T00:00:00.000Z");
  assert.equal(table.rows.get(2).created_at, "2026-01-02T00:01:00.000Z");
  assert.equal(table.rows.get(3).published_at, "2026-01-03T00:00:00.000Z");
  assert.equal(table.rows.get(4).published_at, "1970-01-01T00:00:00.000Z");
  assert.equal(table.rows.get(4).created_at, "1970-01-01T00:00:00.000Z");
  for (const row of table.rows.values()) {
    assert.equal(isCanonicalArticleDate(row.published_at), true);
    assert.equal(isCanonicalArticleDate(row.created_at), true);
  }
  assert.equal(table.rows.get(1).content, "<p>canonical</p>");
  assert.equal(table.rows.get(2).content, "<p>offset</p>");
  assert.equal(table.rows.get(2).status, "read");
  assert.equal(table.rows.get(4).starred, 1);
  // A second run is a no-op and never writes records again.
  const again = await backfillArticleDates(table);
  assert.equal(again.anomalies, 0);
  assert.equal(again.normalized, 0);
  assert.equal(table.puts, 3);
});
