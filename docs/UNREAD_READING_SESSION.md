# 未读列表阅读会话与已读保留（NF-READ-001）

## 1. 背景与根因

本地源码核对：分支 `feature/windows-portable`，HEAD `7b9156b`（fix(deps): upgrade Vite to 6.4.6），工作区包含未提交的桌面便携改动（Tauri、打包脚本、凭据适配等），本次全部保留。需求文档未引用具体 commit，文件/函数名以本地源码为准。

原行为复现：未读视图（过滤器 `unread`）下点击未读文章 → `ArticleCard.handleArticleClick` 调用 `handleMarkStatus` → `persistArticleStatus` 写入 IndexedDB → `ArticleList` 中的 `useLiveQuery` 观察到 `articles` 表变化后重新执行 `loadArticlePage({ filter: "unread" })`（实时 `status === "unread"` 过滤）→ `reconcileRecords(previous, incoming)` 用过滤后的结果覆盖 `filteredArticles`，刚标记已读的文章立即从列表消失。

分页原实现为 `getArticlesByPage(feedIds, filter, 1, page * pageSize + 1)` 取前缀再切片（offset 语义）。unread 过滤在已读后收缩结果集，继续使用旧 offset 会跳过条目。

## 2. 设计：真实状态与可见会话分离

- 真实状态仍保存在 Dexie `articles` 表；未读计数仍由 `getFeedCounts` / `getUnreadCount` 按真实状态统计（`feedCountersStore` → 侧栏与列表头部）。
- 新增 `src/domain/articles/readingSession.js`（纯函数，可在 Node 中单测）与 `src/stores/readingSessionStore.js`（状态与动作）。
- `readingSession` 结构：

```js
{
  scopeKey,            // JSON: [accountId, feedId, categoryId, filter, sortField, sortDirection, showHiddenFeeds]
  generation,          // 每次范围切换 +1；旧 generation 的结果被丢弃
  refreshToken,        // 显式刷新令牌（用户主动刷新 / 手动同步按钮 / 快捷键 r）
  appliedRefreshToken, // 已应用到当前会话的令牌
  refreshing,          // 刷新进行中（刷新按钮旋转）
  entryIds: [],        // 会话内可见条目顺序（只存 ID，不重复存文章对象）
  cursor: null,        // { field, value, id } 稳定分页游标
  pagesLoaded,         // 已加载页数
  hasMore,             // 是否还有下一页
  selectedEntryId,     // 当前选中文章 ID（独立于列表成员关系）
  scrollAnchor,        // 当前列表顶部可见条目 ID
  pendingCount,        // 后台新增、等待用户刷新的文章数提示
  revision,            // entryIds 变化时 +1，驱动 live query 重新订阅
}
```

`filteredArticles` 仍为 `articlesStore` 中导出的可见文章对象数组，与 `entryIds` 顺序一致，由 `applyReadingSessionPage` 通过 `reconcileRecords` 保持对象引用稳定。`ArticleView` 继续通过 `getArticleById` 独立订阅当前文章，因此正文与选中状态不依赖列表成员关系。

### 2.1 数据流

`ArticleList` 的 `useLiveQuery` 返回：

- `retained`：`db.articles.bulkGet(session.entryIds)` 的结果（`[id, article]` 对，含已读条目，用于原位更新样式/计数/星标）；
- `top`：从列表开头取第一页（`pageSize + 1` 探测 `isMore`），用于重建会话、刷新、计算“新文章”提示；
- `next`：仅当 `requestedPage > pagesLoaded` 时按 `session.cursor` 取下一页（翻页）；
- `scopeKey / generation / refreshToken / requestedPage / sessionIds`：用于并发与过期判断。

纯 reducer `applyReadingSessionResult(session, result, context)` 的分支：

1. `!sameScope` 或 `refreshToken !== appliedRefreshToken`：按 `top` 重建 `entryIds`（新会话/显式刷新，已读条目被移除）；
2. 会话为空且 `top` 非空：采纳第一页（首次加载、空列表后出现新文章）；
3. `requestedPage > pagesLoaded`：按 `next` 追加，按 ID 去重，保留既有顺序，推进游标；
4. 其余（后台同步、点击、滚动已读、手动标记、收藏、其他设备变化）：保持 `entryIds` 顺序，按 `retained` 原位更新对象；仅移除数据库中已不存在的 ID（真正删除/失效）；`filter === "starred"` 时保持原有“取消收藏即离开收藏视图”的行为；P1 清理模式为 `immediate` 且过滤器为 `unread` 时移除已读条目。

过期结果：`result.scopeKey !== 当前 scopeKey` 或 `sameScope && result.generation !== session.generation` 时返回 `null`；`ArticleList` 也在应用前检查 `result.scopeKey === scopeKey`。`sessionIds` 记录查询实际读取的 ID，查询开始后才加入会话的条目不因 `retained` 缺失而被误删。

### 2.2 稳定游标分页

- `getArticlesByCursor(feedIds, filter, cursor, limit, sortDirection, sortField)`（`articleRepository.js`）：按 `sortField` 索引顺序（desc 时 `reverse()`，与 IndexedDB 对相同键按主键逆序一致），过滤 feed、`removed`、unread/starred 以及 `isArticleAfterCursor(article, cursor, ...)`。
- 游标 = `{ field, value: article[sortField], id }`；比较规则：先比较排序值，相同则比较 id，desc 时均反向。已读导致 unread 结果集收缩不会移动游标，下一页不会跳过条目；追加时再按 ID 去重。
- `loadArticlePage` 改为游标接口（`cursor` + `pageSize`），读取 `pageSize + 1` 条探测 `isMore`，并返回 `cursor`。旧的 `getArticlesByPage` 保留未删除。

### 2.3 刷新与同步语义（UI 语义记录）

| 入口 | 是否重建会话/清理已读 | 说明 |
|---|---|---|
| 列表头部“刷新列表”按钮（新增，`aria-label` = 刷新列表 / Refresh list） | 是 | 仅基于本地数据库当前真实状态重建，不发起网络请求 |
| 侧栏手动同步按钮 `SyncButton` / 快捷键 `r` / 刷新订阅 `handleRefresh` / 添加订阅等调用 `forceSync()` | 是（同步完成后） | `forceSync = sync().finally(refreshReadingSession)`；均为用户主动操作 |
| 自动同步（定时器、`visibilitychange`、`online` → `performSync` → `sync()`） | 否 | 只更新真实状态；新文章只增加“N 篇新文章”提示，不插入当前会话 |
| 顶部“N 篇新文章”提示按钮 | 是 | 调用 `refreshReadingSession()` 并滚动到顶部 |
| 切换账户/订阅源/分类/过滤/排序/隐藏订阅 | 是（新建会话） | `scopeKey` 变化 → `resetReadingSession` |

### 2.4 删除与失效

`mergeArticles` 删除 `removed` 条目、`deleteArticlesByFeedId`、源删除等都会写 Dexie `articles` 表，live query 重跑后 `retained` 中缺少该 ID → reducer 从 `entryIds` 移除。已读但未删除的文章即使被其他设备改为已读也保留在会话中。

### 2.5 P1 设置：已读文章清理时机

- `settingsDefaults.readSessionCleanup = "onRefresh"`（默认：主动刷新或切换视图时移除），可选 `immediate`（立即移除）、`onLeave`（离开当前文章后移除）。
- 旧配置兼容：`settingsStore` 的 `decode` 以默认值补齐缺失键；`settingsBackup` 的 `choices` 增加合法值校验。
- UI：设置 → 通用 → 文章列表 → “已读文章清理时机”（`SelItem`）。
- `onLeave` 由 `setSessionSelection(articleId)` 在选中文章变化时调用 `leaveReadingSessionEntry`：仅当被离开的文章已读且当前为 unread 视图时移除。

## 3. 修改文件清单

### 3.1 新增

| 文件 | 说明 |
|---|---|
| `src/domain/articles/readingSession.js` | 会话 scopeKey、游标比较、纯 reducer、待刷新计数、onLeave 清理 |
| `src/stores/readingSessionStore.js` | `readingSession` atom 与派生 atom、`resetReadingSession` / `refreshReadingSession` / `applyReadingSessionPage` / `setSessionSelection` / `setSessionScrollAnchor` |
| `src/components/ArticleList/components/RefreshListButton.jsx` | 列表头部“刷新列表”按钮 |
| `test/articles/readingSession.test.js` | 14 项会话/分页/清理/并发单测 |
| `desktop-tests/e2e-unread-session.mjs` | 基于真实 EXE + Mock Miniflux + CDP 的 13 项交互验收 |
| `docs/UNREAD_READING_SESSION.md` | 本文档（设计、修改清单、测试报告、已知限制） |

### 3.2 必须修改

| 文件 | 修改 |
|---|---|
| `src/components/ArticleList/ArticleList.jsx` | 用阅读会话驱动列表：scope 变化重置会话、live query 返回 retained/top/next、应用 reducer、提示按钮刷新并回到顶部、选区同步 |
| `src/stores/syncStore.js` | `forceSync` 完成后调用 `refreshReadingSession()`；自动同步路径不变 |
| `src/db/repositories/articleRepository.js` | 新增 `getArticlesByCursor`（稳定游标 + 过滤 + 去重前移） |
| `src/services/articleService.js` | `loadArticlePage` 改为游标分页（cursor + pageSize + 返回 cursor） |
| `src/components/ArticleList/components/ArticleListHeader.jsx` | 加入 `RefreshListButton` |
| `src/domain/preferences/settingsDefaults.js` | 新增 `readSessionCleanup: "onRefresh"` |
| `src/domain/preferences/settingsBackup.js` | `choices` 增加 `readSessionCleanup` 合法值 |
| `src/components/Settings/General.jsx` | 文章列表分组新增清理时机 `SelItem` |
| `src/i18n/locales/{en-US,zh-CN,fr-FR,tr-TR}.js` | 新增 `articleList.refreshList` 与清理时机文案 |

### 3.3 需要检查（已核对，逻辑未改或仅附带）

| 文件 | 结论 |
|---|---|
| `src/stores/articlesStore.js` | `filteredArticles` / `patchArticle` / `markAllAsRead` / `markArticleRangeAsRead` 仍原位更新对象，会话顺序由 store 维护；`markAllAsRead` 后条目保留为已读样式（符合需求） |
| `src/components/ArticleList/components/ArticleListContent.jsx` | `computeItemKey` 已使用 `article.id`；`endReached` 通过 `currentPage` 触发下一页；未改 |
| `src/components/ArticleList/components/ArticleCard.jsx` | 点击/滚动自动已读/右键标记均走 `handleMarkStatus`；未改 |
| `src/components/ArticleView/ArticleView.jsx`、`ActionButtons.jsx`、`hooks/useHotkeys.js` | 正文与上一/下一篇基于 `activeArticle` / `filteredArticles`（会话顺序）；未改 |
| `src/components/FeedList/components/SyncButton.jsx`、`src/handlers/feedHandlers.jsx`、`AddFeedModal.jsx`、`AddFeedButton.jsx`、`EditFeedModal.jsx` | 均调用 `forceSync()`，属于用户主动操作，现同时刷新会话 |
| `src/db/repositories/syncRepository.js`、`src/services/syncServiceFactory.js`、`src/stores/syncStore.js` 的自动同步 | 未重写同步引擎；同步后 live query 原位更新 |
| `src/stores/feedCountersStore.js`、`feedsStore.js` | 未读计数仍按真实状态统计 |
| `eslint.config.js` | 仅新增构建产物忽略目录（`dist-desktop/`、`src-tauri/target/`、`src-tauri/gen/`、`.test-runtime/`），否则 Rust 构建后 `npm run lint` 会扫描 `target` 下生成的资产 |

### 3.4 应当保留（未修改）

- Miniflux API 资源（`src/api/resources/entries.js` 等）与同步引擎、IndexedDB schema（`src/db/database.js`）。
- 桌面便携/Tauri 相关全部未提交改动（`src-tauri/`、`src/desktop/`、`scripts/build-portable*.ps1`、`packaging/` 等）与已有 `docs/`、`README-PORTABLE.md`。
- 现有 UI 组件、样式、路由、快捷键、滚动自动已读设置。

## 4. 已知限制

- 搜索弹窗是独立结果列表，不属于阅读会话；选择搜索结果会切换到 `all` 过滤并重建会话。
- 后台新增且位于已加载游标之后（更旧）的未读文章，会在继续分页时按游标出现；位于顶部的后台新增文章仅通过提示/刷新进入。
- “离开当前文章后移除”只移除被离开的那篇已读文章；滚动已读但未被选中的文章保留至刷新。
- 真实 Miniflux 服务端多客户端一致性由 Mock 验证请求与状态（R15 的 Mock 部分）；未使用生产账户做真实服务端联调。
- 单测覆盖纯 reducer 与游标逻辑；组件交互由桌面 E2E 覆盖，未引入 jsdom 组件单测框架。

## 5. 测试报告

### 5.1 单元测试（node --test，全部使用 mock 数据，不接触真实账户）

- 命令：`npm test`（Node 24.15.0 / npm 11.12.1，按 `D:\BuildTools\工具清单_最小版.md` 的绝对路径调用）。
- 结果：**134 pass / 0 fail**（上游原有 120 项 + 新增 14 项）。
- 新增 `test/articles/readingSession.test.js` 覆盖：
  - `scopeKey` 区分账户、订阅源、分类、过滤、排序、隐藏订阅；
  - 游标排序（desc/asc、相同时间按 id 决胜）；
  - R01–R04：点击/手动标记已读未读保持位置与真实状态；
  - R06：显式刷新重建并移除已读；
  - R07/R14：范围切换产生新 generation，过期 scope/generation 结果被丢弃；
  - R08/R09：后台已读变化保留条目；后台新增只产生提示，且不计入更旧的未加载条目；
  - R10：多页游标分页在已读收缩结果集后无漏项、无重复，追加按 ID 去重；
  - R12：数据库中已删除的记录从会话清理；
  - R13：未读计数为 0 时仍可回看，刷新后清空；
  - P1：`immediate` / `onLeave` / `onRefresh` 三种清理模式；
  - 收藏视图取消收藏的原有即时移除行为。

### 5.2 Web 构建与静态检查

- `npm run build`：通过，输出 `dist/`（含 `sw.js`，PWA precache 104 entries）。
- `npm run lint`：通过（`eslint.config.js` 补充忽略构建产物目录后；此前 `src-tauri/target` 下生成资产会导致误报）。
- `npm run build:desktop`：由便携构建脚本 `beforeBuildCommand` 执行通过（`dist-desktop/`，PWA 禁用）。

### 5.3 桌面端 E2E（真实 Release EXE + 本地 Mock Miniflux + CDP）

- 脚本：`desktop-tests/e2e-unread-session.mjs`；运行：`node desktop-tests/e2e-unread-session.mjs [--exe <path>]`。
- 环境：`release/Nextflux-Portable-x64/Nextflux.exe`（本次构建），Mock 端口 18092，CDP 端口 9332，临时便携目录 `.test-runtime/unread-session-<ts>/`。
- 结果：**13 / 13 pass**；报告副本 `docs/test-evidence/unread-session-report.json`。
- 通过项与关键结果：

| 检查项 | 结果要点 |
|---|---|
| R18 设置项默认值与界面呈现 | 设置页出现“已读文章清理时机”，默认选中“主动刷新或切换视图时移除”，下拉含 3 个选项 |
| R01/R02/R15 点击未读文章 | 首篇 44 保留在第 1 位并显示已读样式，计数 30→29，正文显示，Mock 服务端 44 = read |
| R03 连续点击 B/C 并重新打开 | 44/43/41 均留在列表且为已读样式，计数 27，重新打开 44 正常 |
| R04 手动标记未读/已读 | 计数 27→28→27，条目位置不变，样式随真实状态切换 |
| R05 滚动自动已读 | 27→25，滚动离开视口的文章仍在会话内并显示已读样式 |
| R06 主动刷新 | 已读项被移除，计数 25→24，当前正文保持打开 |
| R08 后台同步/其他设备已读 | 同步后目标文章保留在原位置并变为已读样式，计数 24→23 |
| R09 后台新增文章 | 滚动位置 400 保持不变，出现“1 篇新文章”提示，新文章未插入会话；点击提示后置顶加入并回到顶部 |
| R10 分页 | 34 条未读跨两页，已读 3 条后继续翻页，收集顺序与服务器未读列表完全一致，无漏项、无重复 |
| R12 真实删除 | 删除的记录从会话移除，计数 31→30，其余顺序不变 |
| R16 全部/收藏视图 | 全部视图点击文章不移除；收藏视图取消收藏后立即离开列表（原有行为） |
| R07/R14 快速切换 | 连续切换分类/过滤后列表仅含当前范围（分类 2 的 3 篇未读），无旧会话数据混入；切换回全部后重建 |
| R18 清理时机 immediate | 重启后设置保持 `immediate`，点击后条目立即移除，计数 29→28，正文保持 |

### 5.4 桌面回归 E2E（原有）

- 命令：`node desktop-tests/e2e.mjs`；结果：**17 / 17 pass**（首次启动/登录、同步分页与缓存、HTML 净化、已读收藏写入、外链、DPAPI、窗口状态、日志脱敏、中文空格路径移动、离线缓存、恢复联网同步新文章、替换 EXE 升级、单实例、不可写目录）。
- 报告副本：`docs/test-evidence/e2e-report-standard.json`。

### 5.5 构建与打包

- 标准版：`pwsh -NoProfile -File scripts/build-portable.ps1`（内部执行 `npm test` → `npm run tauri -- build --no-bundle` → 许可清单 → 组装 → 7-Zip → SHA256）。
  - `release/Nextflux-Portable-x64/Nextflux.exe`：13,471,232 字节，FileVersion 0.1.0，SHA-256 `c11238bcce54a95beadc58ee2c8f2947152229413088cfa50c3a657f75c4b2cc`。
  - `release/Nextflux-Portable_0.1.0_x64.zip`：5,876,832 字节，SHA-256 `aae24075a3ce1452c575fe11d9f1de2708c97a633aaad91744b5c0fd9568ca2f`。
- 完整版：`pwsh -NoProfile -File scripts/build-portable-full.ps1 -SkipBuild`（复用刚构建的 EXE + `.cache/webview2` 中的 WebView2 Fixed Runtime 159.0.4402.78 x64）。
  - `release/Nextflux-Portable-Full-x64/`（EXE 与标准版同一 SHA-256，含 `runtime/WebView2`）。
  - `release/Nextflux-Portable-Full_0.1.0_x64.zip`：431,696,291 字节，SHA-256 `f4e860eaa4681e3d8578cfc60b563c57d9172bf3e941b8725b85a56aa2f1cb3c`。
- `release/SHA256SUMS.txt` 已更新。
- 构建环境说明：`scripts/*.ps1` 为 UTF-8 无 BOM，本机 `powershell.exe` 为 Windows PowerShell 5.1，会按 ANSI 解码导致解析失败；本次使用 PowerShell 7（`pwsh` 7.7.1）运行脚本成功。

### 5.6 验收标准对照

| ID | 验证方式 | 结果 |
|---|---|---|
| R01 | 单测 + E2E R01/R02/R15 | 通过 |
| R02 | 单测 + E2E（计数、正文、选中） | 通过 |
| R03 | 单测 + E2E R03 | 通过 |
| R04 | 单测 + E2E R04 | 通过 |
| R05 | 单测（同一 handleMarkStatus 路径）+ E2E R05 | 通过 |
| R06 | 单测 + E2E R06 | 通过 |
| R07 | 单测（scopeKey/generation）+ E2E R07/R14 | 通过 |
| R08 | 单测 + E2E R08（真实后台同步路径） | 通过 |
| R09 | 单测 + E2E R09 | 通过 |
| R10 | 单测 + E2E R10（34 条跨页，已读后继续翻页） | 通过 |
| R11 | E2E（虚拟列表、上一篇/下一篇、选中样式） | 通过 |
| R12 | 单测 + E2E R12 | 通过 |
| R13 | 单测 + E2E R06/R08 中计数为 0 前仍可回看 | 通过 |
| R14 | 单测（generation/scope/refreshToken）+ E2E R07/R14 | 通过 |
| R15 | E2E：Mock 服务端条目 44/43/41 等状态为 read（真实 Miniflux 服务端未联调，见 5.7） | Mock 通过 / 真实服务器未验证 |
| R16 | E2E R16 + 原有回归 E2E 17/17 | 通过 |
| R17 | `npm test`、`npm run lint`、`npm run build`、桌面 E2E | 通过 |
| R18 | 单测 + E2E（默认值、选项、切换 immediate、重启持久化） | 通过 |

### 5.7 未验证项与限制

- 真实 Miniflux 服务端多客户端一致性（R15 的真实服务器部分）：本环境无测试账户凭据，未执行；已通过 Mock 服务端验证点击/标记后 `PUT /v1/entries` 写入状态（`X-Auth-Token` 请求）。
- 完整版 ZIP 解压后启动未单独执行：完整版 EXE 与标准版 EXE 的 SHA-256 相同（标准版已由 E2E 实际运行），完整版仅额外携带 WebView2 Fixed Runtime。
- 组件级 jsdom 单测未引入；组件交互由真实 EXE 的 E2E 覆盖。


## 6. 与 NF-READ-002 的关系

左侧订阅源阅读会话与本文文章阅读会话完全独立：前者按显示模式保留零未读源并支持手动清理，后者按 scope 保留已读文章。详见 [UNREAD_FEED_SESSION.md](UNREAD_FEED_SESSION.md)。
