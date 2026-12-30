// Deterministic benchmark / correctness dataset shared by the browser harness
// and the Node drivers. It never touches a real user database: seeds are
// written into a throwaway profile by the benchmark scripts.

export const DATASET_SEED = 20260401;
export const SCHEMA_V12 = {
  articles:
    "id, feedId, status, starred, created_at, published_at, [status+feedId], [starred+feedId]",
  categories: "id, title",
  feeds: "id, url",
  feedIcons: "feedId",
};

export const DATASET_PARAMS = {
  feedCount: 120,
  categoryCount: 8,
  specialFeeds: { 1: 0, 2: 1, 3: 30, 4: 50, 5: 150, 6: 20, 7: 12 },
  hiddenFeeds: [6, 7],
  bigFeeds: [8, 9, 10],
  removedEvery: 997,
  publishedOffsetRate: 0.02,
  publishedMissingRate: 0.0015,
  createdOffsetRate: 0.015,
  createdMissingRate: 0.0013,
  longContentRate: 0.01,
  timestampPoolSize: 300,
  duplicateTimestampRate: 0.15,
  timeSpanDays: 3 * 365,
};

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function allocateFeedCounts(size, feedCount, specialFeeds, bigFeeds) {
  const counts = new Array(feedCount + 1).fill(0);
  let assigned = 0;
  for (const [feedId, count] of Object.entries(specialFeeds)) {
    counts[Number(feedId)] = count;
    assigned += count;
  }
  let rest = Math.max(0, size - assigned);
  const bigShares = [0.25, 0.12, 0.06];
  bigFeeds.forEach((feedId, index) => {
    const share = Math.floor(rest * bigShares[index]);
    counts[feedId] = (counts[feedId] || 0) + share;
    assigned += share;
  });
  rest = Math.max(0, size - assigned);
  const tailIds = [];
  for (let feedId = 11; feedId <= feedCount; feedId += 1) tailIds.push(feedId);
  const weights = tailIds.map((feedId) => 1 / Math.pow(feedId - 10, 1.05));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const remainders = [];
  let allocated = 0;
  tailIds.forEach((feedId, index) => {
    const exact = (weights[index] / totalWeight) * rest;
    const base = Math.floor(exact);
    counts[feedId] = base;
    allocated += base;
    remainders.push([exact - base, feedId]);
  });
  remainders.sort((left, right) => right[0] - left[0] || left[1] - right[1]);
  let leftover = rest - allocated;
  for (let i = 0; leftover > 0; i += 1, leftover -= 1) {
    counts[remainders[i % remainders.length][1]] += 1;
  }
  return counts;
}

function toOffsetIso(ms, offsetMinutes) {
  const shifted = new Date(ms + offsetMinutes * 60000);
  const iso = shifted.toISOString().replace(".000Z", "");
  const hours = String(Math.floor(Math.abs(offsetMinutes) / 60)).padStart(2, "0");
  const minutes = String(Math.abs(offsetMinutes) % 60).padStart(2, "0");
  const sign = offsetMinutes >= 0 ? "+" : "-";
  return iso + sign + hours + ":" + minutes;
}

const TITLE_PARTS = [
  "本地优先阅读器", "RSS 信息流", "数据库索引", "性能基准",
  "离线缓存", "订阅源切换", "文章列表", "同步一致性",
  "IndexedDB 扫描优化", "阅读会话", "长正文阅读", "分类浏览",
];
const SENTENCES = [
  "这是一段用于性能测试的中文正文内容，包含本地缓存与索引查询场景。",
  "The quick brown fox jumps over the lazy dog while the list stays responsive.",
  "订阅源切换应当只读取目标范围内的记录，避免扫描整个文章库。",
  "IndexedDB compound indexes keep feed, status and time ordering together.",
  "相同时间戳的文章依靠主键作为稳定的次级排序键，保证分页不重复不遗漏。",
  "离线阅读与后台增量同步需要保持既有的阅读会话和未读提示行为。",
];

function makeContent(random, id) {
  const params = DATASET_PARAMS;
  const long = random() < params.longContentRate;
  const sentenceCount = long ? 80 + Math.floor(random() * 80) : 2 + Math.floor(random() * 3);
  const parts = new Array(sentenceCount);
  for (let i = 0; i < sentenceCount; i += 1) {
    parts[i] = SENTENCES[Math.floor(random() * SENTENCES.length)];
  }
  return (
    "<article><h2>文章 " + id + "</h2><p>" +
    parts.join("</p><p>") +
    "</p></article>"
  );
}

export function generateDataset(size, options = {}) {
  const params = DATASET_PARAMS;
  const seed = options.seed ?? DATASET_SEED;
  const includeContent = options.includeContent !== false;
  const anomalies = options.anomalies !== false;
  const random = mulberry32(seed ^ (size * 2654435761));
  const feedCount = params.feedCount;
  const counts = allocateFeedCounts(size, feedCount, params.specialFeeds, params.bigFeeds);
  const categories = [];
  for (let id = 1; id <= params.categoryCount; id += 1) {
    categories.push({
      id,
      title: id === 1 ? "综合资讯" : id === 2 ? "技术精选" : "分类 " + id,
      hide_globally: false,
    });
  }
  const feedCategory = (feedId) => {
    if (feedId <= 5 || (feedId >= 11 && feedId <= 20)) return 1;
    if (feedId >= 6 && feedId <= 10) return 2;
    if (feedId >= 21 && feedId <= 60) return 3;
    if (feedId >= 61 && feedId <= 90) return 4;
    if (feedId >= 91 && feedId <= 110) return 5;
    if (feedId >= 111) return 6;
    return 1;
  };
  const feeds = [];
  for (let id = 1; id <= feedCount; id += 1) {
    feeds.push({
      id,
      title: "订阅源 " + id + " · " + TITLE_PARTS[id % TITLE_PARTS.length],
      url: "https://example.test/feed/" + id + ".xml",
      site_url: "https://example.test/site/" + id,
      crawler: false,
      hide_globally: params.hiddenFeeds.includes(id),
      categoryId: feedCategory(id),
      parsing_error_count: id === 12 ? 1 : 0,
      scraper_rules: "",
      keeplist_rules: "",
      blocklist_rules: "",
      rewrite_rules: "",
    });
  }
  const feedSequence = new Int32Array(size);
  let cursor = 0;
  for (let feedId = 1; feedId <= feedCount; feedId += 1) {
    const count = counts[feedId];
    feedSequence.fill(feedId, cursor, cursor + count);
    cursor += count;
  }
  const endMs = Date.UTC(2026, 9, 1, 12, 0, 0);
  const spanMs = params.timeSpanDays * 86400000;
  const timestampPool = new Float64Array(params.timestampPoolSize);
  for (let i = 0; i < params.timestampPoolSize; i += 1) {
    timestampPool[i] = endMs - Math.floor(random() * (spanMs / 1000)) * 1000;
  }
  const articles = new Array(size);
  let unreadTotal = 0;
  let starredTotal = 0;
  let removedTotal = 0;
  let longContentTotal = 0;
  let dateAnomalyTotal = 0;
  for (let index = 0; index < size; index += 1) {
    const id = index + 1;
    const feedId = feedSequence[index];
    const roll = random();
    let timestamp;
    if (roll < params.duplicateTimestampRate) {
      timestamp = timestampPool[Math.floor(random() * timestampPool.length)];
    } else {
      timestamp = endMs - Math.floor(random() * (spanMs / 1000)) * 1000;
    }
    const unreadProb =
      feedId === 2 || feedId === 3 ? 1
      : feedId === 4 ? 0.9
      : feedId === 5 ? 0.5
      : feedId === 6 || feedId === 7 ? 0.2
      : feedId === 8 ? 0.04
      : feedId === 9 ? 0.08
      : feedId === 10 ? 0.12
      : 0.16;
    let status = random() < unreadProb ? "unread" : "read";
    if (id % params.removedEvery === 0) status = "removed";
    const starredProb =
      feedId === 3 ? 0.2 : feedId === 4 ? 0.1 : feedId === 8 ? 0.01 : 0.015;
    let starred = random() < starredProb ? 1 : 0;
    if (feedId === 3 && index % counts[3] === 0) starred = 1;
    if (feedId === 4 && index < counts[2] + counts[3] + 3) starred = 1;
    let published_at;
    let created_at;
    if (anomalies) {
      const dateRoll = random();
      if (dateRoll < params.publishedMissingRate * 0.66) published_at = undefined;
      else if (dateRoll < params.publishedMissingRate) published_at = "invalid-date";
      else if (dateRoll < params.publishedOffsetRate) published_at = toOffsetIso(timestamp, 480);
      else published_at = new Date(timestamp).toISOString();
      const createdRoll = random();
      const createdMs = timestamp + Math.floor(random() * 6 * 3600000);
      if (createdRoll < params.createdMissingRate * 0.6) created_at = null;
      else if (createdRoll < params.createdMissingRate) created_at = "bad-date";
      else if (createdRoll < params.createdOffsetRate) created_at = toOffsetIso(createdMs, 330);
      else created_at = new Date(createdMs).toISOString();
      if (
        typeof published_at !== "string" ||
        published_at === "invalid-date" ||
        published_at.includes("+") ||
        typeof created_at !== "string" ||
        created_at === "bad-date" ||
        created_at.includes("+")
      ) dateAnomalyTotal += 1;
    } else {
      published_at = new Date(timestamp).toISOString();
      const createdMs = timestamp + Math.floor(random() * 6 * 3600000);
      created_at = new Date(createdMs).toISOString();
    }
    const content = includeContent ? makeContent(random, id) : "";
    if (includeContent && content.length > 2000) longContentTotal += 1;
    if (status === "unread") unreadTotal += 1;
    if (status !== "removed" && starred === 1) starredTotal += 1;
    if (status === "removed") removedTotal += 1;
    articles[index] = {
      id,
      feedId,
      title: "第 " + id + " 篇：" + TITLE_PARTS[(id + feedId) % TITLE_PARTS.length],
      author: feedId % 3 === 0 ? "编辑 " + (feedId % 17) : "",
      url: "https://example.test/articles/" + id,
      content,
      status,
      starred,
      published_at,
      created_at,
      reading_time: 1 + (id % 15),
      enclosures: [],
    };
  }
  return {
    size,
    seed,
    params,
    anomalies,
    feeds,
    categories,
    articles,
    stats: {
      feedCounts: Object.fromEntries(counts.map((count, feedId) => [feedId, count]).filter(([feedId]) => feedId > 0)),
      unreadTotal,
      starredTotal,
      removedTotal,
      longContentTotal,
      dateAnomalyTotal,
      hiddenFeeds: params.hiddenFeeds,
    },
  };
}
