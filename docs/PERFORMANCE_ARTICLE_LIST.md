# Nextflux 本地文章列表查询与切换性能优化（NF-PERF-001）

## 1. 执行范围与基线

- 需求：`requirements/04_Nextflux_Local_List_Performance.md`（NF-PERF-001）。
- 源码目录：`F:\Workspace\miniflux_win\nextflux`；分支 `feature/windows-portable`，HEAD `7b9156bab98c9f4de1e2a3bfc479728ef8fe37b9`。
- 执行前本地已有未提交的 NF-READ-001（未读阅读会话与已读保留）和桌面便携改造，本次全部保留，没有回退 `src/domain/articles/readingSession.js`、`src/stores/readingSessionStore.js`、`test/articles/readingSession.test.js`、`docs/UNREAD_READING_SESSION.md`、`src-tauri/`、`src/desktop/` 等已有实现。
- 本次没有进行 Tauri/Rust 封装、Miniflux SQLite 兼容、P1 体验优化或 P2 全文搜索改造。
- 工具链按 `D:\BuildTools\工具清单_最小版.md` 的绝对路径使用：Node `24.15.0`、npm `11.12.1`、Chrome `159.0.8154.113`（headless）。

## 2. 根因证据（基线实测，而非仅源码推断）

1. **全局索引扫描**：`getArticlesByCursor()` 原实现对所有范围/过滤使用 `db.articles.orderBy(sortField)` 后 `.filter()`。100,000 篇时，单个稀疏源未读首屏查询 p50 **3,795ms / p95 4,360ms**，游标扫描 **99,892** 条记录；空订阅源仍扫描 99,892 条（p50 2,237ms）。`created_at`/降序也同样走全局扫描。
2. **live query 无范围约束**：`ArticleList` 单一 `useLiveQuery` 在每次文章表变化时重跑 `loadArticlePage(cursor:null)` + `loadArticlePage(next)`，且原查询观察的是整个全局排序索引。实测向无关订阅源写入 1 篇文章时，单源未读 live query 重跑 **1 次**；同时每次还重复 `bulkGet(session.entryIds)`。
3. **同样代价的两次查询**：旧 `ArticleList` 在 scope 重置后 `pagesLoaded=0`、`cursor=null`，`needsNextPage` 为真，首屏会以 `cursor:null` 查询两次（top 与 next 完全相同），UI 100k 收藏筛选切换因此约需 6 秒。
4. **正文/记录读取**：旧查询在过滤前已通过游标读取游标值（完整文章记录）再在 JS 判断 feedId/status/starred；列表返回完整正文，导致大量无关记录反序列化。
5. **基线 UI 结果（生产构建）**：100k 单源切换（全部未读/稀疏）p50 **2,823–2,865ms**、p95 **6,185–8,174ms**；分类切换 p95 310ms；全局未读 p95 255ms；筛选切换 p95 7,182ms。
6. **迁移风险**：`database.js` 旧逻辑遇到 `VersionError/UpgradeError` 会 `db.delete()` 后 reload，会无声清除用户缓存。

## 3. 优化方案

### 3.1 最小有益索引集合（v13，4 个新增复合索引）

在保留 v11/v12 全部旧表、旧索引的基础上，`src/db/database.js` 新增 `version(13)`（新增 `meta` 表，不删数据、不动同步水位）：

```text
articles 新增：
  [feedId+status+published_at+id]   单源/小分类 全部/未读，默认排序
  [feedId+status+created_at+id]     单源/小分类 全部/未读，created_at 排序
  [status+published_at+id+feedId]   全局/大分类 全部/未读，默认排序（尾部 feedId 供键过滤）
  [starred+published_at+id+feedId]  全局/大分类 收藏，默认排序（尾部 feedId 供键过滤）
meta: "key"                        迁移元数据（开始/完成时间、耗时、总数、异常数、规范化数）
```

先实测了 8 个新增索引版本（额外包含 feed 级 starred 与 global created_at 复合索引）：查询同样快，但 100k 批量插入 p95 由 43.8ms 升至 325ms（约 6.4 倍）、迁移约 45 秒，写放大不可接受。因此收敛为上述 4 个索引：

- 小范围收藏（≤24 个源）复用现有 `[starred+feedId]` 索引取该范围收藏候选，再按请求排序字段与 `id` 决胜排序；
- 大范围 `created_at`（全局或 >24 源分类）使用与原实现等价、已通过参考校验的 `orderBy(created_at)+filter` 回退路径，保证结果正确且不新增索引；
- “全部”由 `unread` + `read` 两个状态流按 `id` 稳定归并（`removed` 不进入流），不再需要额外 all 索引；
- 所有索引键末尾/倒数第二包含 `id`，稳定支持 `(date ASC, id ASC)` / `(date DESC, id DESC)`，相同时间戳有稳定次级排序。

### 3.2 查询访问路径（`src/db/repositories/articleRepository.js`）

- 单源 / ≤24 源分类：按 feed 读取复合索引**键游标**（不反序列化正文），多路归并取前 `limit` 个键，最后仅 `bulkGet` 目标页完整记录；空源直接结束，不再扫描全库。
- 全局 / >24 源分类（默认 `published_at`）：读取全局状态/收藏复合索引键流，利用尾部 `feedId` 在键阶段过滤范围（包含隐藏源排除），只 bulkGet 目标页。
- 收藏小范围：现有 `[starred+feedId]` 索引 + 内存排序，适用于 `published_at`/`created_at` 两种字段。
- 分页继续使用稳定 keyset 游标（`sortField,value,id`），`pageSize+1` 哨兵判断 `isMore`；保留 `getArticlesByPage` 兼容接口。
- `getArticlesCount` / `markUnreadArticlesAsRead` 改为索引范围/键操作；`getFeedCounts` 维持原有键计数。
- 范围计算继续复用 `getArticleFeedIds()`（隐藏源、分类、当前账户、删除源语义不变）。

### 3.3 日期兼容与规范化

- 新增 `src/domain/articles/articleDates.js`：将 RFC3339/带时区偏移/数字时间统一规范为固定宽度 UTC ISO（`YYYY-MM-DDTHH:mm:ss.sssZ`），使字符串索引顺序等于真实时间顺序；缺失/非法日期依次回退另一日期字段，最终回退 `1970-01-01T00:00:00.000Z`，不静默丢失文章。
- `mapEntryToArticle` 在写入前规范化 `published_at`/`created_at` 并规范数值 `feedId`；`mergeArticles`/`addArticles` 在仓库边界再次保证规范化。
- v13 升级对旧数据库做**定向回填**：只重写日期异常记录（缺失/非法/非规范格式），保留 `content`、`status`、`starred` 原文；规范化记录不改写、保持对象身份。测试库 100k 有 3,638 条异常，100k 迁移只写 3,638 条。
- 日期规则：缺失值视为最早（升序在前、降序在后）；同时间按 `id` 升/降稳定排序。

### 3.4 无损迁移与错误处理

- v13 升级仅新增索引与 `meta` 表，保留 v11/v12 的 `articles/categories/feeds/feedIcons` 及原有索引；不删除数据库、不清空账户/文章/图标/同步水位，不触发全量重同步。
- 迁移元数据 `migration:v13` 记录 `startedAt/finishedAt/durationMs/scanMs/writeMs/total/anomalies/normalized/articles`。
- 升级使用原生 IndexedDB 键游标扫描（只读键、不读正文），避免 Dexie 逐项包装开销；异常记录分块 1000 条 `bulkGet` + `bulkPut`，在大库（100k）下避免一次性全量正文驻留。
- 移除旧的 `VersionError/UpgradeError → db.delete()` 自动删库逻辑：打开/升级失败只 `reportError` 并设置非破坏性通知，缓存保留。
- 新增 `database.migrating` 持久 loading 提示（大库升级等待提示）；`blocked` / `versionchange` 事件提示关闭/刷新其他标签页；Toast 使用固定 id 管理生命周期。
- 升级异常时整个 versionchange 事务回滚到旧 schema，数据保留；错误提示后用户可重试。
- **备份/恢复说明**：升级前可关闭应用并备份便携数据目录 `data/webview`（Web 为对应浏览器 profile 的 IndexedDB）；v13 数据库不会被旧版本程序直接打开（旧版本打开会报 VersionError 且不会删库），回退旧程序前请先备份并恢复升级前的 `data/webview` 目录，或清空本地缓存后重新同步（本实现默认不自动清除）。

### 3.5 live query 与阅读会话兼容（NF-READ-001）

- `ArticleList.jsx` 将原单一 live query 拆为两个：
  1. **已加载条目观察**：仅 `bulkGet(session.entryIds)`，Dexie 只观察这些主键；其他订阅源/未加载文章写入不触发读取；失败时保留现有条目（不清空）。
  2. **范围查询**：按需执行 `top`（新范围/刷新/空列表采纳）、`next`（翻页）、或 `head`（轻量键窗口）。head 窗口只读复合索引键并限定在「范围顶部 → 当前会话头部」区间；新文章插入该区间才触发，用于更新“N 篇新文章”提示，不移动已加载会话。旧范围/旧 generation 结果通过 `scopeKey/generation/refreshToken` 校验丢弃。
- `readingSession.js` 新增拆分式纯 reducer：`applyReadingSessionRetained / Top / Next / Head`；`readingSessionStore.js` 新增 `applyReadingSessionUpdate` 与 `readingSessionError`。保留原 `applyReadingSessionResult` 与 `applyReadingSessionPage` 兼容接口。
- NF-READ-001 行为保持：已加载未读文章点击标读后原位保留（默认 onRefresh；immediate/onLeave 模式不变）；真实删除记录从会话移除；显式刷新/清理丢弃已读；后台新增只产生提示；收藏视图取消收藏仍即时离开；同一 ID 不重复；未读计数仍来自真实数据库状态。
- 查询失败不再伪装为空列表：`readingSessionError` 驱动错误提示，旧列表保留；加载中/确实为空/失败可区分。
- `ArticleListContent` 保留 Virtuoso 虚拟列表、`article.id` key 与滚动自动已读；新增错误态展示，不改变现有界面风格。

## 4. 基准环境、数据集与统计口径

- 机器：13th Gen Intel(R) Core(TM) i7-1360P，32 GB RAM，Windows 10.0.26100 x64；Node 24.15.0；Chrome 159.0.8154.113 headless（`--enable-precise-memory-info`）。
- 生产构建：基准脚本先用 Vite 生产构建打包真实 `src/db`/`src/services` 模块（`.benchmark-dist`），在独立 Chrome 临时 profile 的真实 IndexedDB 中运行；UI 基准使用 `npm run build` 后的真实 `dist/` 应用（API 请求被阻断，等价离线缓存切换；并用 `Network.emulateNetworkConditions offline` 验证本地读写）。
- 数据集由 `scripts/benchmark-article-list/dataset.js` 固定种子 `20260401` 生成，1,000 / 10,000 / 100,000 篇：120 个订阅源、8 个分类（含空分类）、长尾分配、稀疏源 0/1/30/50/150 篇、隐藏源 6/7、大源 8/9/10 占比 25%/12%/6%；约 15% 重复时间戳、中文+英文正文、1% 长正文（>2KB）、约 2–3.6% 日期格式/缺失异常（仅迁移与查询基准；UI 基准用规范数据）。
- 每个关键场景 30 次重复（先 3 次预热）；p50/p95 使用线性插值；冷查询 = 重新打开数据库连接后的首次查询；热查询 = 同一连接重复查询。原始样本保存在 `docs/perf/raw/*.json`。
- IndexedDB 仪表（基准页内 monkey-patch 原生 IDB 原型）统计 `cursorSteps`（值游标位置）、`keyCursorSteps`（键游标位置）、`getRecords`（`get/getAll` 返回记录数）。这是可观察代理指标，不等同于浏览器内部精确计数；键游标不反序列化正文。
- UI 基准测量：点击元素 → `MutationObserver` 检测首卡 `data-article-id` 等于参考实现计算出的目标首篇且无 loading → 两次 `requestAnimationFrame` 后记为可见；`commitMs`≈点击到 DOM 更新（含本地查询+React 渲染提交），`paintMs`=DOM 更新到双帧绘制。每个场景先记录冷切换，再2次预热、30次采样。

## 5. 性能对比结果

完整表格见 `docs/perf/comparison.md`（由 `scripts/benchmark-compare.mjs` 从原始 JSON 生成）。以下为关键摘录。

### 5.1 100,000 篇纯查询（loadArticlePage，服务层真实路径）

| 场景 | 基线 p50/p95 (ms) | 优化后 p50/p95 (ms) | p95 变化 | 基线扫描/读取 | 优化后键步/记录读取 |
|---|---:|---:|---:|---|---|
| 单源稀疏未读降序（30 篇源） | 3795.4 / 4360.4 | 3.1 / 4.36 | **-99.9%** | 99,892 / 0 | 0 / 30 |
| 单源 1 篇全部降序 | 4501.1 / 5808.35 | 1.7 / 3.38 | **-99.94%** | 99,892 / 0 | 0 / 1 |
| 单源 30 篇全部升序 | 2242.7 / 2894.28 | 3.0 / 4.15 | **-99.86%** | 99,892 / 0 | 0 / 30 |
| 单源 50 篇未读升序 | 1726.65 / 2277.93 | 2.1 / 3.01 | **-99.87%** | 76,267 / 0 | 0 / 31 |
| 大源未读降序 | 53.5 / 64.96 | 2.4 / 3.35 | -94.84% | 2,518 / 0 | 0 / 31 |
| 大源全部 created_at 升序 | 3.5 / 4.0 | 2.45 / 3.37 | -15.75% | 108 / 0 | 0 / 31 |
| 小分类（15 源）未读降序 | 12.2 / 16.75 | 7.85 / 8.95 | -46.57% | 622 / 0 | 0 / 31 |
| 小分类收藏降序 | 161.5 / 224.1 | 12.3 / 23.65 | **-89.45%** | 7,262 / 0 | 501 / 0（现有 starred+feedId 索引） |
| 大分类（40 源）全部降序 | 6.0 / 8.45 | 12.0 / 16.51 | +95.38%（绝对 +8.06ms） | 177 / 0 | 0 / 31 |
| 大分类未读 created_at 降序 | 28.3 / 39.35 | 27.4 / 52.95 | +34.56%（绝对 +13.6ms） | 1,297 / 0 | 1,243 / 0（回退路径） |
| 全局全部降序 | 3.35 / 4.57 | 3.3 / 4.27 | -6.56% | 31 / 0 | 0 / 31 |
| 全局未读降序 | 6.3 / 7.61 | 2.3 / 3.21 | -57.82% | 234 / 0 | 0 / 31 |
| 全局收藏降序 | 32.05 / 48.17 | 3.25 / 4.61 | **-90.43%** | 1,610 / 0 | 0 / 31 |
| 空订阅源 | 2237.1 / 3141.1 | 1.35 / 1.97 | **-99.94%** | 99,892 / 0 | 0 / 0 |
| 全局未读连续翻页 10 页（约 300 条） | 369.4 / 550.95 | 26.85 / 44.64 | **-91.9%** | 14,718 / 0 | 0 / 310（10 页合计） |

1k/10k 同样显著：10,000 篇单源稀疏未读 p95 从 235.13ms 降至 6.17ms（-97.4%），1,000 篇从 20.62ms 降至 3.15ms（-84.7%）；完整表见 `docs/perf/comparison.md`。

需明确报告的非改善/回退项（绝对值均很小，低于 300ms 冷切换目标）：

- 大分类（40/120 源）全部视图为 +8.06ms（6.0→12.0ms p50）；因为该类目命中率高，原全局时间索引单游标只扫 177 条就够，而优化路径合并 unread+read 两个全局状态流并做键阶段过滤，键步骤更多。仍远低于目标且 UI 分类切换实测由 217ms 降到 141ms p50。
- 大分类未读 `created_at` 属非默认排序回退路径（保持原算法正确性），p95 39.35→52.95ms，绝对 +13.6ms；未超过目标。
- 1,000 篇极小库全局全部 p95 2.66→3.91ms（+1.25ms）、10k 大源 created_at 4.11→6.93ms（+2.8ms），属于多流归并固定开销，仍远低于目标。

### 5.2 真实 UI 点击到首屏可见（生产 dist，隔离 profile，离线缓存）

| 场景 | 数据量 | 基线 cold / p50 / p95 (ms) | 优化后 cold / p50 / p95 (ms) | p95 变化 |
|---|---:|---|---|---:|
| 单源切换（全部） | 1000 | 381.8 / 116.5 / 174.09 | 133.7 / 98.45 / 100.36 | -42.4% |
| 单源切换（未读） | 1000 | 115.1 / 115.75 / 147.71 | 82.8 / 82.3 / 98.96 | -33.0% |
| 分类切换（未读） | 1000 | 99.4 / 99.2 / 116.46 | 83.0 / 82.85 / 98.7 | -15.3% |
| 全局与单源切换（未读） | 1000 | 82.4 / 91.25 / 141.45 | 99.1 / 82.65 / 107.57 | -24.0% |
| 订阅源筛选切换（未读↔收藏） | 1000 | 115.8 / 149.2 / 182.21 | 82.7 / 96.95 / 132.28 | -27.4% |
| 单源切换（全部） | 10000 | 227.8 / 390.7 / 1016.73 | 187.6 / 98.9 / 109.06 | **-89.3%** |
| 单源切换（未读） | 10000 | 498.2 / 474.7 / 875.32 | 98.8 / 83.1 / 100.06 | **-88.6%** |
| 单源切换（全部） | 100000 | 357 / 2865.35 / 8174.43 | 427 / 133.45 / 152.38 | **-98.1%** |
| 单源切换（未读） | 100000 | 5660.1 / 2822.85 / 6185.13 | 131.5 / 129.7 / 146.98 | **-97.6%** |
| 分类切换（未读） | 100000 | 165.9 / 217.25 / 310.47 | 149.5 / 140.8 / 173.26 | -44.2% |
| 全局与单源切换（未读） | 100000 | 148.8 / 159.55 / 254.98 | 120.2 / 132.5 / 152.52 | -40.2% |
| 筛选切换（未读↔收藏） | 100000 | 5881.2 / 5981.6 / 7182.01 | 145.9 / 99.35 / 131.83 | **-98.2%** |

100k UI 优化后 commit p50 约 98–102ms、paint p50 约 31–34ms（双 rAF 自身约 33ms）。热缓存单源未读切换 p95 146.98ms 达到建议 ≤150ms；单源全部视图 p95 152.38ms、分类 p95 173.26ms 略高于 150ms（分类属于建议 ≤300ms 的冷/分类目标，已满足），原因是本地查询已降至约 3–12ms，主导成本转为 React 渲染 30 张文章卡片与绘制；此项偏差属于后续 P1（列表渲染/加载动画）范围，未通过改变测试口径掩盖。

### 5.3 写入、迁移、live query 与资源

| 指标（100,000 篇） | 基线 | 优化后 | 变化 | 说明 |
|---|---:|---:|---:|---|
| 批量插入 mergeArticles ×200 p50 / p95 | 33.15 / 43.84ms | 52.45 / 67.06ms | +58.2% / +53.0% | 4 个新索引带来的写放大；p95 绝对 +23.2ms/批（约 0.12ms/篇）。**未达到建议 ≤20%**，见下说明；10,000 篇时 insert p95 68.07→64.5ms（-5.2%） |
| 批量状态更新 ×200 p50 / p95 | 58.45 / 83.46ms | 63.55 / 97.47ms | +8.7% / +16.8% | 在 ≤20% 目标内 |
| 升级/打开 v13 耗时（含建索引+回填） | 0.6ms（v12 无升级） | 31.26s | 一次性 | 100k：scanMs 29.8s（含索引构建；同算法在已建索引库 rescan 6.5s）、writeMs 1.44s；10k 2.75s；1k 0.15s。升级前显示“正在升级本地文章索引，请稍候”提示 |
| 无关订阅源写入触发单源 liveQuery 重跑 | 1 次 | 0 次 | -100% | 浏览器 Dexie liveQuery 范围观察验证（8 项检查通过） |
| 同范围写入触发单源 liveQuery 重跑 | 1 次 | 1 次 | 保持 | 实时性未丢失 |
| 索引/缓存占用（读取后，IndexedDB usage） | 61.71MB | 75.72MB | +22.7% | 4 个复合索引带来约 14MB（100k）；afterWrites 70.37→85.79MB（+22%） |
| JS 堆 used（基准结束） | 100.19MB | 94.04MB | -6.1% | 流式读键，不整表加载 |
| 长任务数量 / 最大时长 | 50 / 602ms | 19 / 357ms | -62% / -40.7% | `PerformanceObserver('longtask')`，基准全过程 |

写入目标偏差说明：需求建议写入 p95 增幅 ≤20%；最终 4 索引版本 insert p95 +53%（更新 +16.8%）。曾测试 8 索引版本，insert p95 达 325ms（+642%），已回退到最小集合；继续减少到 3 索引将使单源 `created_at` 排序退回全库扫描（100k 约 2–4s），违背查询优化目标。实际同步每批 200 篇增加约 23ms（后台批量、分批 yield 到 UI），同时换取稀疏列表查询 4.3 秒 → 4.4 毫秒（约 1000 倍）。该权衡已记录为未达标项，不通过减少历史/禁用同步规避。

### 5.4 功能与回归验证

- `npm test`：**151 pass / 0 fail**（原 142 项 + NF-READ-001 相关补充/本次新增日期、迁移、拆分会话 reducer 测试共 9 项文件；`test/articles/articleDates.test.js`、`test/db/articleDateBackfill.test.js`、`test/articles/readingSessionSplit.test.js`，`mapEntryToArticle.test.js` 补充规范用例）。
- `npm run lint`：通过。
- `npm run build`：通过（Web/PWA，dist 含 sw.js，105 precache entries）。
- `npm run build:desktop`：通过（dist-desktop，PWA 关闭）。
- 浏览器真实 IndexedDB 验证（`node scripts/benchmark-article-list.mjs --verify`，Chrome 159 headless）：
  - `repository-reference`：1,160 项检查 0 失败——12 个 scope（单源 0/1/29/30/31/60 篇、隐藏源、分类小/大/空、全局）× 3 filter × 2 排序字段 × 升/降序 × 4 limit 与逐页游标遍历，全部与朴素参考实现逐 ID 一致；含状态变化后游标稳定、`getArticlesByPage` 兼容、计数一致性。
  - `migration`：3,504 项检查 0 失败——真实 v12 旧库升级 v13，记录数/ID/正文/状态/收藏/日期合法性与 `migration:v13` 元数据一致；异常日期被规范化，正文不变；新索引查询正常。
  - `liveQuery-scoping`：8 项检查 0 失败——无关文章/无关订阅源写入不触发已加载 `bulkGet` 与范围查询；已加载 ID 与范围内写入会触发；head 键窗口在 Dexie 新文章插入后重跑且 pending 计数为 1。
- UI 真实应用功能校验（优化后 dist，1,000 篇，离线/CDP）：**12 / 12 通过**——未读列表首卡正确；点击标读后原位保留并显示已读样式；离线打开正文从本地缓存渲染；返回列表保持位置；显式刷新移除已读；插入新文章并刷新后出现在头部；删除记录刷新后移除且下一条正确；无重复 ID；收藏筛选正常。

## 6. 验收矩阵对照

| 编号 | 场景 | 结果 | 证据/说明 |
|---|---|---|---|
| T01 | 首次同步与缓存启动 | 通过（单测） | 同步引擎/游标/水位代码未改；151 项测试含同步测试；日期规范化使写入前后比较稳定 |
| T02 | 断网切换已缓存源 | 通过（浏览器 UI 离线） | UI 基准全程阻断 `/v1/*`；功能校验离线打开正文/列表 12/12 |
| T03 | 稀疏源/大库索引命中 | 通过 | 100k 单源稀疏 99,892→30 键/记录，p95 -99.9%；参考查询全量对比 |
| T04 | 全局/分类/单源 × 全部/未读/收藏 | 通过 | repository-reference 1,160 项全通过（含 hasMore 哨兵语义由分页长度推断） |
| T05 | 两种时间字段、升降序、重复/缺失时间 | 通过 | 规范化单测 + 迁移校验 + 参考对比覆盖 created_at/published_at、升/降、同时间戳、缺失/非法/带偏移日期 |
| T06 | 空源、29/30/31/60 条、深分页 | 通过 | 验证数据集按 0/1/29/30/31/60 构造；逐页游标无重复无漏项；300 条分页基准与 UI |
| T07 | 分类少/多源及隐藏源 | 通过 | 分类 1/2/3 与隐藏源 6/7 纳入参考对比；键阶段按 feedId 过滤 |
| T08 | A→B→A 快速切换、延迟旧响应 | 基本通过（无人工延迟 E2E） | scopeKey/generation/refreshToken 校验在单测与反复切换 UI 中覆盖；未注入人工延迟响应做浏览器级 E2E |
| T09 | 后台同步、批量写入、新文章 | 通过（数据层/单测），桌面同步 E2E 未重跑 | liveQuery 验证含新文章 head pending=1；head reducer 单测；UI 刷新显示新文章；真实 Tauri EXE 后台同步 E2E 未重跑 |
| T10 | 未读会话阅读、标读、收藏 | 通过（单测+浏览器 UI 功能） | 原 14 项 readingSession 测试 + 新拆分 reducer 测试 + UI 离线功能 12/12；桌面 E2E 未重跑 |
| T11 | J/K、上一篇/下一篇、自动/批量已读、回滚 | 通过（既有单测/代码未改） | 导航/快捷键/乐观 mutation 未改；原测试全通过；未重新执行桌面交互 E2E |
| T12 | 删除文章/订阅源、分类变更 | 通过（单测/数据层） | 删除记录裁剪测试、UI 删除+刷新测试、syncRepository 测试 |
| T13 | 多账户、退出、重新登录 | 通过（既有单测） | 账户 DB 名/隔离/清理逻辑未改；新增 meta 随账户库隔离；既有账户测试通过；未新增多账户浏览器 E2E |
| T14 | 数据库新建与旧版本迁移 | 通过 | verifyMigration 3,504 项检查；新库通过基准首次创建/查询 |
| T15 | 迁移失败/中断/多标签页 | 代码已实现，部分未实测 | 不再自动删库；升级事务回滚保留旧 schema；blocked/versionchange 通知已实现；未实际模拟事务中断/多标签页挂起的浏览器 E2E |
| T16 | 长正文、100,000 篇 | 通过 | 基准含长正文；查询/写入/磁盘/内存/长任务均有 1k/10k/100k 数据 |
| T17 | Web 生产构建（桌面可选） | 通过（Web+桌面前端构建） | `npm run build`、`npm run build:desktop` 通过；按本次范围未重做 Tauri 打包/EXE E2E；复用前端的 Tauri 2 版本可使用同一 dist-desktop 构建 |

## 7. P1 / P2 决策

- P1（最近访问列表缓存、滚动位置恢复、封面缓存、加载动画）**本次未实施**：P0 后 100k 查询耗时 1–12ms，UI 主要剩余成本为 React/Virtuoso 渲染（commit p50 约 98–102ms）与双帧绘制（约 32ms）；继续优化应针对卡片渲染/图片/动画，属于独立 P1 任务，避免在 P0 混入界面改动。
- P2 全文搜索：搜索仍使用原 `searchArticles()` 实现，未引入全文索引或新数据库引擎。

## 8. 修改文件清单与回退

### 新增

- `src/domain/articles/articleDates.js`（日期规范化）
- `src/db/migrations/articleDateBackfill.js`（v13 定向回填，原生 IDB 键扫描 + 分块写入）
- `scripts/benchmark-article-list/dataset.js`、`scripts/benchmark-article-list/bench.js`、`scripts/benchmark-article-list/index.html`、`vite.bench.config.js`、`scripts/benchmark-article-list.mjs`（纯查询/迁移/liveQuery 基准）
- `scripts/benchmark-article-list-ui.mjs`（真实应用 UI 点击到首屏 + 离线功能校验）
- `scripts/benchmark-compare.mjs`、`scripts/benchmark-merge.mjs`（对比表/聚合工具）
- `test/articles/articleDates.test.js`、`test/db/articleDateBackfill.test.js`、`test/articles/readingSessionSplit.test.js`
- `docs/perf/raw/*.json`、`docs/perf/comparison.md`、`docs/PERFORMANCE_ARTICLE_LIST.md`

### 修改

- `src/db/database.js`：v13 schema（4 索引 + meta）、迁移元数据、升级等待/阻断通知、移除自动删库、迁移调用原生 IDB 扫描。
- `src/db/repositories/articleRepository.js`：作用域复合索引查询引擎、收藏/created_at 策略与回退、head 键窗口、计数/批量已读索引化。
- `src/db/repositories/syncRepository.js`：`mergeArticles` 边界日期规范化（同步协议与游标逻辑未改）。
- `src/domain/articles/mapEntryToArticle.js`：写入日期规范化 + feedId 数值化。
- `src/services/articleService.js`：新增 `loadArticleHeadRows`（保留 `loadArticlePage` 游标接口）。
- `src/domain/articles/readingSession.js`：新增拆分 reducer（保留原 reducer/全部 NF-READ-001 行为）。
- `src/stores/readingSessionStore.js`：新增 `applyReadingSessionUpdate`、`readingSessionError`，保留原 `applyReadingSessionPage`。
- `src/components/ArticleList/ArticleList.jsx`：拆分 live query（已加载条目 / 范围+head+翻页），保持阅读会话与提示。
- `src/components/ArticleList/components/ArticleListContent.jsx`：错误态展示（保留 Virtuoso/卡片/滚动逻辑）。
- `src/components/SessionNotices.jsx`：数据库升级/失败/版本变化 Toast 提示。
- `src/i18n/locales/{en-US,zh-CN,fr-FR,tr-TR}.js`：数据库迁移提示与列表加载失败文案。
- `test/articles/mapEntryToArticle.test.js`：规范日期期望 + 新增用例。
- `package.json`、`package-lock.json`（仅新增 bench 脚本，无依赖升级）、`.gitignore`、`eslint.config.js`（忽略基准产物/临时目录）。

### 回退

1. 停止应用并备份数据目录（便携版 `data/`，Web 为浏览器 profile 的 IndexedDB 存储）。
2. 回退代码：`git checkout -- src/db/database.js src/db/repositories/articleRepository.js src/db/repositories/syncRepository.js src/domain/articles/mapEntryToArticle.js src/services/articleService.js src/domain/articles/readingSession.js src/stores/readingSessionStore.js src/components/ArticleList/ArticleList.jsx src/components/ArticleList/components/ArticleListContent.jsx src/components/SessionNotices.jsx src/i18n/locales test/articles/mapEntryToArticle.test.js package.json package-lock.json .gitignore eslint.config.js`，并删除本次新增的 articleDates/migration/scripts/tests/docs/perf 等文件（注意：不要回退 NF-READ-001 原有未提交实现文件；如只回退本次修改请按上述清单精确恢复）。
3. 旧版代码无法直接打开 v13 数据库；需恢复步骤 1 的备份（`data/webview`）或在确认缓存可重建后移除本地数据库再重新同步。不要用旧代码的自动删库路径作为常规恢复手段（本次已移除该路径；旧代码本身仍保留该逻辑，恢复时请先备份）。

## 9. 复现命令

```powershell
cd F:\Workspace\miniflux_win\nextflux
# 单元测试 / lint / 构建（按工具清单使用绝对路径 npm.cmd/node.exe）
npm test
npm run lint
npm run build
npm run build:desktop
# 构建并运行基准
node node_modules/vite/bin/vite.js build --config vite.bench.config.js
node scripts/benchmark-article-list.mjs --label optimized --reps 30 --out docs/perf/raw
node scripts/benchmark-article-list.mjs --verify --out .benchmark-verify
node scripts/benchmark-article-list-ui.mjs --label optimized-ui --sizes 1000,10000,100000 --reps 30 --functional
# 对比报告
node scripts/benchmark-compare.mjs --baseline docs/perf/raw/baseline-aggregate.json --optimized docs/perf/raw/optimized-aggregate.json --baseline-ui docs/perf/raw/baseline-ui-aggregate.json --optimized-ui docs/perf/raw/optimized-ui-aggregate.json --out docs/perf/comparison.md
```

## 10. 原始结果与未验证项

- 原始 JSON：`docs/perf/raw/baseline-{1000,10000,100000}-*.json`、`baseline-aggregate.json`、`baseline-ui-aggregate.json`、`optimized-{1000,10000,100000}-*.json`、`optimized-aggregate.json`、`optimized-ui-aggregate.json`；验证报告在 `.benchmark-verify/verify-*.json`（临时目录，可复现生成）。
- 未验证/限制：未连接真实 Miniflux 生产账户；后台同步与网络请求使用隔离数据/阻断 API 模拟，桌面 Tauri EXE 未重新打包和运行既有桌面 E2E；多标签页真实挂起/中断迁移仅代码路径与单测覆盖，未做真实多标签页 E2E；P1/P2 未实施。
- 备注：UI 性能基准中 100k 尺寸的页面功能校验使用刷新按钮触发本地重查，因为测试通过原始 IDB 连接写入、绕过 Dexie 事务通知；真实同步写入经过 Dexie，已由 `liveQuery-scoping` 的 Dexie 写入验证覆盖。
