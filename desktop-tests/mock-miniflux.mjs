import http from "node:http";
import { pathToFileURL } from "node:url";

export const MOCK_TOKEN = "test-token-123";
export const MOCK_USERNAME = "alice";
export const MOCK_PASSWORD = "test-password";
const USER = {
  id: 42,
  username: MOCK_USERNAME,
  is_admin: true,
  language: "en_US",
  timezone: "UTC",
};
const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";

function isoMinutesAgo(minutes) {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function buildEntries(origin) {
  const entries = [];
  for (let id = 1; id <= 45; id += 1) {
    const feedId = id <= 30 ? 101 : 102;
    const malicious =
      id === 45
        ? `
<p>Safe <strong>content</strong> for the desktop smoke test.</p>
<script>window.__nextfluxXss = (window.__nextfluxXss || 0) + 1;</script>
<img id="xss-img" src="${origin}/broken.png" onerror="window.__nextfluxXss = 99">
<a id="bad-link" href="javascript:window.__nextfluxXss=100">bad link</a>
<a id="external-link" href="${origin}/opened">open external</a>
<a id="article-link" href="https://example.com/article/45">external article</a>
<iframe id="good-frame" src="${origin}/embed"></iframe>
<iframe id="bad-frame" src="http://tauri.localhost/"></iframe>
<p id="styled-paragraph" style="color: rgb(1, 2, 3)">Styled paragraph</p>
<img id="safe-image" src="${origin}/image.png" alt="safe image">
`
        : `<p>Article ${id} body for mock Miniflux.</p><p>Second paragraph.</p>`;
    entries.push({
      id,
      user_id: 42,
      feed_id: feedId,
      feed: {
        id: feedId,
        user_id: 42,
        title: feedId === 101 ? "Nextflux Test Feed" : "Second Test Feed",
        site_url: "https://example.com/",
        feed_url: `${origin}/feed-${feedId}.xml`,
      },
      title: id === 45 ? "Security Test Article" : `Test Article ${id}`,
      author: "test-author",
      url: `https://example.com/article/${id}`,
      content: malicious,
      status: id % 3 === 0 ? "read" : "unread",
      starred: false,
      published_at: isoMinutesAgo(45 - id),
      created_at: isoMinutesAgo(45 - id),
      updated_at: Date.now() - (45 - id) * 60_000,
      reading_time: id,
      enclosures: [],
    });
  }
  return entries;
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function noContent(res) {
  res.writeHead(204);
  res.end();
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 6 * 1024 * 1024) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export async function startMockMiniflux({
  port = 18088,
  basePath = "/miniflux",
} = {}) {
  const origin = `http://127.0.0.1:${port}`;
  const state = {
    entries: buildEntries(origin),
    logs: [],
    token: MOCK_TOKEN,
    password: MOCK_PASSWORD,
    username: MOCK_USERNAME,
    basePath,
    origin,
    nextEntryId: 46,
    addedAfter: null,
    failFeedIds: new Set(),
    markAllDelayMs: 0,
  };

  const feeds = [
    {
      id: 101,
      user_id: 42,
      title: "Nextflux Test Feed",
      site_url: "https://example.com/",
      feed_url: `${origin}/feed-101.xml`,
      crawler: false,
      hide_globally: false,
      category: { id: 1, title: "Tech", hide_globally: false },
      parsing_error_count: 0,
      scraper_rules: "",
      keeplist_rules: "",
      blocklist_rules: "",
      rewrite_rules: "",
    },
    {
      id: 102,
      user_id: 42,
      title: "Second Test Feed",
      site_url: "https://example.com/",
      feed_url: `${origin}/feed-102.xml`,
      crawler: false,
      hide_globally: false,
      category: { id: 2, title: "News", hide_globally: false },
      parsing_error_count: 0,
      scraper_rules: "",
      keeplist_rules: "",
      blocklist_rules: "",
      rewrite_rules: "",
    },
  ];
  const categories = [
    { id: 1, title: "Tech", hide_globally: false },
    { id: 2, title: "News", hide_globally: false },
  ];

  function authorized(req) {
    if (req.headers["x-auth-token"] === state.token) return true;
    const header = req.headers.authorization;
    if (typeof header === "string" && header.startsWith("Basic ")) {
      const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
      if (decoded === `${state.username}:${state.password}`) return true;
    }
    return false;
  }

  function pagesFor(params) {
    const statuses = params.getAll("status");
    const changedAfter = params.get("changed_after");
    const before = params.get("before_entry_id");
    const starred = params.get("starred");
    const feedId = params.get("feed_id");
    const categoryId = params.get("category_id");
    const query = (params.get("q") || "").toLowerCase();
    let list = [...state.entries];
    if (statuses.length && !statuses.includes("removed")) {
      list = list.filter((entry) => statuses.includes(entry.status));
    }
    if (changedAfter) {
      const threshold = Number(changedAfter) * 1000;
      list = list.filter(
        (entry) =>
          entry.updated_at >= threshold ||
          (state.addedAfter && entry.id > state.addedAfter),
      );
    }
    if (starred === "true" || starred === "1") {
      list = list.filter((entry) => entry.starred);
    }
    if (before) {
      const beforeId = Number(before);
      list = list.filter((entry) => entry.id < beforeId);
    }
    if (feedId) {
      list = list.filter((entry) => entry.feed_id === Number(feedId));
    }
    if (categoryId) {
      const ids = feeds
        .filter((feed) => feed.category.id === Number(categoryId))
        .map((feed) => feed.id);
      list = list.filter((entry) => ids.includes(entry.feed_id));
    }
    if (query) {
      list = list.filter((entry) =>
        entry.title.toLowerCase().includes(query),
      );
    }
    list.sort((a, b) => b.id - a.id);
    return list;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    const pathname = url.pathname;
    const record = {
      method: req.method,
      path: pathname,
      query: url.search,
      hasAuthHeader: Boolean(
        req.headers.authorization || req.headers["x-auth-token"],
      ),
      hasToken: req.headers["x-auth-token"] === state.token,
      ts: Date.now(),
    };
    if (!pathname.startsWith("/__test")) state.logs.push(record);

    try {
      if (pathname === "/__test/state") {
        json(res, 200, {
          entries: state.entries,
          logs: state.logs,
          addedAfter: state.addedAfter,
        });
        return;
      }
      if (pathname === "/__test/logs") {
        json(res, 200, state.logs);
        return;
      }
      if (pathname === "/__test/clear-logs") {
        state.logs.length = 0;
        noContent(res);
        return;
      }
      if (pathname === "/__test/control" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        if (Array.isArray(body.failFeedIds)) {
          state.failFeedIds = new Set(body.failFeedIds.map(Number));
        }
        if (typeof body.markAllDelayMs === "number") {
          state.markAllDelayMs = body.markAllDelayMs;
        }
        if (body.renameFeed) {
          const feed = feeds.find((f) => f.id === Number(body.renameFeed.id));
          if (feed) feed.title = String(body.renameFeed.title);
        }
        if (Array.isArray(body.markFeedsRead)) {
          const ids = new Set(body.markFeedsRead.map(Number));
          for (const entry of state.entries) {
            if (!ids.has(entry.feed_id)) continue;
            entry.status = "read";
            entry.updated_at = Date.now() + 1;
          }
        }
        if (Array.isArray(body.restoreUnread)) {
          const ids = new Set(body.restoreUnread.map(Number));
          for (const entry of state.entries) {
            if (!ids.has(entry.feed_id)) continue;
            entry.status = entry.id % 3 === 0 ? "read" : "unread";
            entry.updated_at = Date.now() + 1;
          }
        }
        json(res, 200, { ok: true });
        return;
      }
      if (pathname === "/__test/add-entry" && req.method === "POST") {
        const id = state.nextEntryId;
        state.nextEntryId += 1;
        state.entries.push({
          id,
          user_id: 42,
          feed_id: 101,
          feed: feeds[0],
          title: `New Entry ${id}`,
          author: "test-author",
          url: `https://example.com/article/${id}`,
          content: `<p>Newly synced entry ${id}</p>`,
          status: "unread",
          starred: false,
          published_at: new Date().toISOString(),
          created_at: new Date().toISOString(),
          updated_at: Date.now() + 60_000,
          reading_time: 1,
          enclosures: [],
        });
        if (state.addedAfter === null) state.addedAfter = id - 1;
        json(res, 200, { id });
        return;
      }

      if (pathname === "/embed") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<!doctype html><html><body><h1>Mock embed</h1></body></html>");
        return;
      }
      if (pathname === "/opened") {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end("<!doctype html><html><body><h1>Opened in system browser</h1></body></html>");
        return;
      }
      if (pathname === "/image.png") {
        const image = Buffer.from(PNG_1X1, "base64");
        res.writeHead(200, {
          "content-type": "image/png",
          "content-length": image.length,
        });
        res.end(image);
        return;
      }
      if (pathname === "/broken.png") {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("missing");
        return;
      }
      if (pathname === "/favicon.ico") {
        noContent(res);
        return;
      }

      const api = `${basePath}/v1`;
      if (!pathname.startsWith(api)) {
        json(res, 404, { error_message: "not found" });
        return;
      }
      if (!authorized(req)) {
        json(res, 401, { error_message: "invalid credentials" });
        return;
      }
      const rest = pathname.slice(api.length) || "/";

      if (rest === "/me" && req.method === "GET") {
        json(res, 200, USER);
        return;
      }
      if (rest === "/categories" && req.method === "GET") {
        json(res, 200, categories);
        return;
      }
      if (rest === "/categories" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const id = Math.max(...categories.map((c) => c.id)) + 1;
        const category = { id, title: body.title || "New category", hide_globally: false };
        categories.push(category);
        json(res, 201, category);
        return;
      }
      if (rest.startsWith("/categories/")) {
        if (req.method === "DELETE") {
          noContent(res);
          return;
        }
        if (req.method === "PUT") {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
          json(res, 200, { id: Number(rest.split("/")[2]), title: body.title || "", hide_globally: false });
          return;
        }
      }
      if (rest === "/feeds" && req.method === "GET") {
        json(res, 200, feeds);
        return;
      }
      if (rest === "/feeds" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        json(res, 201, { feed_id: 103, title: body.feed_url || "new feed" });
        return;
      }
      if (rest === "/feeds/refresh" && req.method === "PUT") {
        noContent(res);
        return;
      }
      const feedMatch = rest.match(/^\/feeds\/(\d+)(\/.*)?$/);
      if (feedMatch) {
        const feedId = Number(feedMatch[1]);
        const tail = feedMatch[2] || "";
        if (tail === "" && req.method === "PUT") {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
          const feed = feeds.find((f) => f.id === feedId);
          if (feed) Object.assign(feed, body);
          json(res, 200, feed || {});
          return;
        }
        if (tail === "" && req.method === "DELETE") {
          noContent(res);
          return;
        }
        if (tail === "/icon") {
          json(res, 404, { error_message: "icon not found" });
          return;
        }
        if (tail === "/refresh" || tail === "/mark-all-as-read") {
          if (tail === "/mark-all-as-read") {
            if (state.markAllDelayMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, state.markAllDelayMs));
            }
            if (state.failFeedIds.has(feedId)) {
              json(res, 500, { error_message: "mock feed failure" });
              return;
            }
            for (const entry of state.entries) {
              if (entry.feed_id === feedId) entry.status = "read";
            }
          }
          noContent(res);
          return;
        }
        if (tail === "/entries" && req.method === "GET") {
          const list = pagesFor(url.searchParams).filter((e) => e.feed_id === feedId);
          const limit = Number(url.searchParams.get("limit") || 50);
          json(res, 200, { total: list.length, entries: list.slice(0, limit) });
          return;
        }
      }
      if (rest === "/entries" && req.method === "GET") {
        const params = url.searchParams;
        const all = pagesFor(params);
        const limit = Math.max(1, Math.min(Number(params.get("limit") || 200), 200));
        json(res, 200, {
          total: all.length,
          entries: all.slice(0, limit),
        });
        return;
      }
      if (rest === "/entries" && req.method === "PUT") {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const ids = new Set((body.entry_ids || []).map(Number));
        for (const entry of state.entries) {
          if (!ids.has(entry.id)) continue;
          if (body.status) entry.status = body.status;
          if (body.starred !== undefined) entry.starred = Boolean(body.starred);
          entry.updated_at = Date.now() + 1;
        }
        noContent(res);
        return;
      }
      const entryMatch = rest.match(/^\/entries\/(\d+)(\/.*)?$/);
      if (entryMatch) {
        const entryId = Number(entryMatch[1]);
        const tail = entryMatch[2] || "";
        const entry = state.entries.find((e) => e.id === entryId);
        if (!entry) {
          json(res, 404, { error_message: "entry not found" });
          return;
        }
        if (tail === "" && req.method === "GET") {
          json(res, 200, entry);
          return;
        }
        if (tail === "" && req.method === "PUT") {
          const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
          if (body.status) entry.status = body.status;
          if (body.starred !== undefined) entry.starred = Boolean(body.starred);
          entry.updated_at = Date.now() + 1;
          json(res, 200, entry);
          return;
        }
        if (tail === "/bookmark" && req.method === "PUT") {
          entry.starred = !entry.starred;
          entry.updated_at = Date.now() + 1;
          noContent(res);
          return;
        }
        if (tail === "/save" && req.method === "POST") {
          noContent(res);
          return;
        }
        if (tail === "/fetch-content" && req.method === "GET") {
          json(res, 200, { content: entry.content });
          return;
        }
      }
      if (rest === "/integrations/status" && req.method === "GET") {
        json(res, 200, { has_integrations: false });
        return;
      }
      if (rest === "/export" && req.method === "GET") {
        const xml = `<?xml version="1.0"?><opml version="2.0"><head><title>Nextflux test</title></head><body><outline title="Tech"><outline type="rss" title="Nextflux Test Feed" xmlUrl="${origin}/feed-101.xml"/></outline></body></opml>`;
        res.writeHead(200, { "content-type": "application/xml; charset=utf-8" });
        res.end(xml);
        return;
      }
      if (rest === "/import" && req.method === "POST") {
        await readBody(req);
        noContent(res);
        return;
      }
      if (rest === "/discover" && req.method === "POST") {
        await readBody(req);
        json(res, 200, []);
        return;
      }
      if (rest.startsWith("/enclosures/")) {
        if (req.method === "GET") {
          json(res, 200, { id: Number(rest.split("/")[2]), media_progression: 12 });
          return;
        }
        if (req.method === "PUT") {
          await readBody(req);
          noContent(res);
          return;
        }
      }
      json(res, 404, { error_message: "unknown endpoint" });
    } catch (error) {
      json(res, 500, { error_message: String(error?.message || error) });
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });

  return {
    server,
    port,
    origin,
    baseUrl: `${origin}${basePath}`,
    state,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.MOCK_PORT || 18088);
  const basePath = process.env.MOCK_BASE || "/miniflux";
  const mock = await startMockMiniflux({ port, basePath });
  console.log(
    JSON.stringify({
      origin: mock.origin,
      baseUrl: mock.baseUrl,
      username: MOCK_USERNAME,
      password: MOCK_PASSWORD,
      token: MOCK_TOKEN,
    }),
  );
}
