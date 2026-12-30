# 未读订阅源会话与零未读保留（NF-READ-002）

> 实施日期：2026-12-30｜分支：`feature/windows-portable`｜基线 HEAD：`36edc0d56148a72ddc302b191e66a08e46acf36c`
>
> 本次仅修改前端侧栏、设置、备份校验与测试；未改动 Miniflux 协议、SQLite/IndexedDB 结构、同步水位、文章阅读会话、文章列表查询性能或正文排版。工作区原有的 NF-UI-001 未提交修改全部保留。
>
> 2026-12-30 补充调整：零未读订阅源改为显示真实数字 `0`（不再显示勾选图标）；当前选中源已读完（未读为 0）并切换到另一个 RSS 源时，自动隐藏其他零未读源，仅保留新选中源与正计数源。

## 1. 问题与根因

未读视图下 `filteredFeeds` 直接用 `unreadCounts[feed.id] > 0` 过滤。最后一篇未读文章被标记已读、批量标记已读或后台同步把计数降为 0 后，该源立即从 `filteredFeeds` 消失；`feedsByCategory` 又由过滤结果分组，因此分类中最后一个可见源归零时，分类头也会消失。

本次将**真实未读计数**与**侧栏会话成员**解耦：

- `unreadCounts` / `starredCounts` 继续由真实文章状态计算，保持原有乐观更新、回滚与全局汇总语义。
- 新增内存中的 `feedReadingSession`，只保存当前账户的成员 feed ID、generation、激活/初始化状态与显示模式。
- `filteredFeeds` 根据显示模式、有效源、真实计数、会话成员与当前路由保护派生。
- 中间文章列表继续使用 NF-READ-001 的 `readingSession`，按 scope 管理；两个会话完全独立。

## 2. 实现结构

### 2.1 纯逻辑

- `src/domain/feeds/feedReadingSession.js`
  - 路由解析与 ID 归一化：`/feed/:id[/article/:id]`、`/category/:id[/article/:id]`、`uncategorized`。
  - `selectVisibleFeeds`：`session` / `strict` / `all` 三模式；`all` 仍遵守 `showHiddenFeeds`，收藏视图保持原有逻辑。
  - `getProtectedFeedIds` / `getProtectedCategoryKey`：只保护真实存在、账户匹配、符合隐藏规则的当前源或分类。
  - `reduceFeedReadingSession`：进入/离开未读、模式切换、账户切换、权威快照、乐观计数更新、路由保护，以及离开零未读选中源切换到另一 RSS 源时的自动隐藏。
  - `getCleanableFeedIds` / `cleanFeedReadingSession`：清理条件与 generation/账户校验。
  - `buildFeedGroups`：基于真实元数据分组；仅在未读 + session 模式下允许当前选中真实分类生成空组头。
  - `isFeedReadComplete`：零未读完成样式判定。
- `src/domain/feeds/feedScrollAnchor.js`
  - 清理前记录首个可见行及相对偏移；锚点被清理时选择最近仍存在的相邻行。

### 2.2 Store 与 App 级绑定

- `src/stores/feedReadingSessionStore.js`
  - `feedReadingSession`、`selectedFeedRoute`、`feedSnapshotReady`、`feedCountsReady` atom。
  - 会话只存在内存中，不写入 localStorage / IndexedDB / Miniflux，不保存完整源对象或凭据。
  - 维护自动定位的 `feed/category` 对，侧栏组件重挂载不会重复展开/滚动。
- `src/stores/feedsStore.js`
  - `filteredFeeds`、`feedsByCategory` 接入模式、会话成员、路由保护与分类空组头。
  - `readFeedCleanup` 派生清理候选与按钮可用状态。
  - `loadFeeds` 在成功快照边界调用 `kind: "snapshot"`；失败时禁用清理，不把未知计数当 0。
  - `startFeedReadingSession` 在 App 级监听计数、筛选、设置、路由、账户与登出事件；不依赖侧栏挂载。
  - 计数更新事件只增不减；只有权威快照可因真实删除/隐藏剔除成员。
  - `snapshotVersion` 拒绝旧快照；账户失效标记拒绝旧账户响应；清理支持 `expectedGeneration` 竞态校验。
- `src/App.jsx`
  - 在 `AppEffects` 启动会话监听，并用 `useLocation` 解析真实路由同步 `selectedFeedRoute`。

### 2.3 侧栏 UI

- `FeedItem.jsx`
  - 未读 + session 模式下，真实计数为 0 的源保留选中态、图标、键盘焦点与右键菜单。
  - 非选中行弱化文字，显示真实数字 `0`（不再显示勾选图标）；提供 `All caught up / 已读完` 的 `aria-label` 与 `title`。
- `FeedsGroup.jsx`
  - “订阅源”组标题增加“清理已读订阅源”图标按钮（仅未读 + session 显示）。
  - 无候选或计数未就绪时禁用；清理不改变路由/文章会话，并通过纯逻辑保存/恢复滚动锚点。
- `FeedsGroupContent.jsx`
  - 只在选中源实际变化、首次定位或真实移动分类时自动展开并滚动；计数变化、同步、窗口变化、侧栏重挂载不重复定位。
  - 滚动查询限定在当前可见侧栏 viewport 内，不再查询全局 `.active-feed`。
- `FeedListSidebar.jsx`
  - 将滚动 viewport ref 传给订阅源组。

### 2.4 设置、备份与 i18n

- `settingsDefaults.js` 新增 `unreadFeedVisibility: "session"`。
- `settingsStore.js` 对 decode / encode / updateSettings 归一化非法枚举为 `session`；`resetSettings` 仍只重置阅读排版设置，不重置该通用侧栏设置。
- `settingsBackup.js` 的 `choices` 增加 `session | strict | all` 校验；旧备份缺字段兼容，非法值整文件拒绝。
- `Settings/General.jsx` 在“订阅源”分组增加三选一设置。
- 四语言（zh-CN / en-US / fr-FR / tr-TR）新增设置、清理操作与已读完文案。

## 3. 会话生命周期

| 事件 | 左侧订阅源会话 | 中间文章会话 |
|---|---|---|
| 点击/阅读/标记已读 | 保留成员 | NF-READ-001 原位更新 |
| 切换源/分类/全局列表（当前源未读 > 0 或目标不是源） | 延续同一会话 | 按 scope 重建/切换 |
| 当前选中源未读为 0，切换到另一个 RSS 源 | 保留新选中源与正计数源，隐藏其他零未读源（含刚离开的源） | 按 scope 重建/切换 |
| 进入/退出文章详情 | 保留 | NF-READ-001 |
| 分类折叠、侧栏开关、窗口变化 | 保留；手动折叠不被强制展开 | 不额外重置 |
| 手动/自动同步、网络恢复、失败 | 保留；只更新真实数据 | 依现有协议 |
| 排序/阅读宽度变更 | 保留 | 保留既有行为 |
| 手动清理已读源 | 仅移除非受保护零未读成员 | 不改变 |
| 离开未读（全部/收藏） | 结束并清空 | 按 NF-READ-001 |
| 再次进入未读 | 按真实计数重建并保护当前路由 | 按 NF-READ-001 |
| 显示模式切换 | 清除旧成员后按新模式建立 | 不改变 |
| 隐藏规则变化 | 剔除不再允许显示的成员；新增允许且未读的源纳入 | 按原 scope |
| 登出/账户切换/刷新/重启 | 清除并重新初始化 | 原有行为 |
| 源删除/真实不可见 | 权威快照立即移除，不保留幽灵 ID | 原有行为 |

清理保护规则：

- 当前路由源真实存在且可见时受保护。
- 当前路由分类真实存在时，保留该分类中已纳入会话的成员；即使没有成员，也允许该真实分类显示空组头。
- 正计数成员一律保留；未知计数（计数未就绪/加载失败）不允许清理。
- 清理不修改真实计数、不写服务端、不触发同步、不改变路由/正文/文章会话。
- 清理后再次收到新文章会重新纳入；之后再次归零继续保留，直到下一次手动清理或会话结束。

切换零未读源规则（补充调整）：

- 仅在未读 + `session`、会话已初始化且计数就绪时生效。
- 当前选中源真实可见、未读为 0，用户切换到另一个 RSS 源时，从会话中移除其他零未读成员；新选中源即使也是 0 仍受路由保护，正计数源保留。
- 同一源内部路由、切换到分类/全局列表、后台同步、计数回滚或计数未就绪不触发该自动隐藏。
- 该自动隐藏只调整侧栏会话成员，不修改真实计数、服务端状态或中间文章会话。

## 4. 修改文件清单

### 新增

| 文件 | 说明 |
|---|---|
| `src/domain/feeds/feedReadingSession.js` | 会话纯逻辑、选择/分组/清理/路由保护、零未读源切换隐藏 |
| `src/domain/feeds/feedScrollAnchor.js` | 清理滚动锚点纯逻辑 |
| `src/stores/feedReadingSessionStore.js` | 内存会话 atom 与动作 |
| `test/feeds/feedReadingSession.test.js` | 15 项 F01–F32 纯逻辑测试 |
| `test/feeds/feedReadingSessionStore.test.js` | 2 项 store 集成测试 |
| `test/feeds/feedScrollAnchor.test.js` | 2 项滚动锚点测试 |
| `test/lib/settingsStoreUnreadVisibility.test.js` | 非法旧配置回退与持久化测试 |
| `scripts/feed-reading-session-regression.mjs` | 修改前/后浏览器验收与截图脚本 |
| `scripts/feed-reading-session-perf.mjs` | 100 / 1,000 订阅源浏览器批量更新测试 |
| `docs/UNREAD_FEED_SESSION.md` | 本文档 |
| `docs/test-evidence/feed-reading-session/` | 报告与修改前后截图 |

### 修改

| 文件 | 修改 |
|---|---|
| `src/App.jsx` | App 级启动订阅源会话监听、真实路由同步 |
| `src/stores/feedsStore.js` | 过滤/分组/清理候选/快照边界/路由 previousRoute 与 countsReady 会话事件接入 |
| `src/stores/settingsStore.js` | 新枚举默认、归一化与持久化 |
| `src/domain/preferences/settingsDefaults.js` | 新增 `unreadFeedVisibility: "session"` |
| `src/domain/preferences/settingsBackup.js` | 新枚举校验与旧备份兼容 |
| `src/components/FeedList/FeedListSidebar.jsx` | 传递侧栏滚动 viewport ref |
| `src/components/FeedList/components/FeedItem.jsx` | 零未读显示数字 0、可访问提示、数据属性 |
| `src/components/FeedList/components/FeedsGroup.jsx` | 清理操作、滚动锚点恢复 |
| `src/components/FeedList/components/FeedsGroupContent.jsx` | 选中分类/源定位防抖、当前 viewport 内滚动 |
| `src/components/Settings/General.jsx` | 三种显示模式设置 |
| `src/i18n/locales/{zh-CN,en-US,fr-FR,tr-TR}.js` | 新增文案 |
| `test/lib/settingsStore.test.js` | 新设置默认、非法值、持久化、重置语义测试 |
| `test/lib/settingsBackup.test.js` | 新枚举往返、非法拒绝、旧备份兼容测试 |

## 5. 测试结果

所有 Node 命令均使用 `D:\BuildTools\工具清单_最小版.md` 指定的 Node 24.15.0 绝对路径；便携构建使用清单中的 Node/npm/Rustc/MSVC/7z 与现有 PowerShell 7 脚本。

| 检查 | 命令（`nextflux/` 下） | 实际结果 |
|---|---|---|
| 全量单元测试 | `node --test` | **190 pass / 0 fail**（基线 167 + 新增 23） |
| 全量 Lint | `node node_modules/eslint/bin/eslint.js .` | 退出码 0，无错误 |
| Web 生产构建 | `node node_modules/vite/bin/vite.js build` | 成功；PWA 预缓存 105 项 |
| 浏览器修改前基线 | `node scripts/feed-reading-session-regression.mjs --phase before` | **6/6 pass**；复现源与分类消失，3 张 before 截图 |
| 浏览器修改后验收 | `node scripts/feed-reading-session-regression.mjs --phase after` | **57/57 pass**；14 张 after 截图 |
| 100/1,000 订阅源性能 | `node scripts/feed-reading-session-perf.mjs` | 两组均通过，见 5.2 |
| 文章列表性能校验 | `node scripts/benchmark-article-list.mjs --verify` | repository-reference 1160/0；migration 3504/0；liveQuery-scoping 8/0 |
| NF-UI-001 宽度回归 | `node scripts/reading-width-regression.mjs --phase after --label after` | 30 场景，**75/75 pass** |
| NF-READ-001 桌面 E2E | `node desktop-tests/e2e-unread-session.mjs --exe <新EXE>` | **13/13 pass** |
| 原有桌面回归 E2E | `node desktop-tests/e2e.mjs --exe <新EXE>` | **17/18 pass**；D10 单实例测试与当前静默激活实现不一致，见 5.4 |
| 标准便携构建 | `pwsh -NoProfile -File scripts/build-portable.ps1` | 通过（内部重新执行 190 项单测、Tauri Release、许可清单、ZIP、SHA256） |
| 完整便携构建 | `pwsh -NoProfile -File scripts/build-portable-full.ps1 -SkipBuild` | 通过（复用同一 EXE + WebView2 Fixed Runtime） |

### 5.1 浏览器验收覆盖（F01–F32 对照）

浏览器验收使用生产 `dist/`、真实 Chromium/Edge headless、同源代理的 Mock Miniflux；不连接真实账户、不暴露真实 Token。测试中真实未读状态写入 IndexedDB，并通过 Mock 服务端验证读状态。

| 编号 | 验证方式 | 结果 |
|---|---|---|
| F01 | 纯逻辑 + 浏览器初始视图 | 通过 |
| F02 | 纯逻辑 + 浏览器点击/全部已读、零未读显示数字 0 | 通过 |
| F03/F04 | 纯逻辑计数归零保留、范围计数回滚；桌面 NF-READ-001 回归 | 通过（侧栏部分为纯逻辑/store） |
| F05/F06 | 纯逻辑 + 浏览器单源/全部归零 | 通过 |
| F07 | 纯逻辑 + 浏览器跨源切换；离开零未读选中源时隐藏其他零未读源 | 通过 |
| F08 | 纯逻辑 + 浏览器分类保留；零未读源被隐藏时空分类同步隐藏 | 通过 |
| F09 | 纯逻辑 + 浏览器后台同步将源计数降为 0 后保留并显示 0 | 通过 |
| F10 | 纯逻辑 + 浏览器手动同步不清理、不重置 | 通过 |
| F11 | 纯逻辑 + 浏览器新未读重新加入/去重 | 通过 |
| F12 | 纯逻辑计数恢复/回滚 | 通过 |
| F13/F14 | 纯逻辑 + 浏览器清理后台归零的普通源/当前源保护 | 通过 |
| F15 | 纯逻辑当前分类成员与空组头保护 | 通过 |
| F16 | 纯逻辑 + 浏览器清理后新未读再次加入 | 通过 |
| F17 | 纯逻辑 + 浏览器离开/返回未读重建 | 通过 |
| F18 | 纯逻辑 + 浏览器设置界面三模式切换/持久化 | 通过 |
| F19 | 纯逻辑权威快照真实删除剔除 | 通过（无浏览器删除 UI 场景） |
| F20 | 纯逻辑隐藏规则剔除/恢复 | 通过（浏览器 Mock 无隐藏源） |
| F21 | 纯逻辑 + 浏览器折叠分类、同步、窗口缩放保持；侧栏关闭/重开由 App 级会话设计保证 | 通过（移动端 sheet 关闭/重开未单独自动化） |
| F22 | 纯逻辑计数回滚保留；桌面 NF-READ-001 回归 | 通过（侧栏部分为纯逻辑） |
| F23 | 纯逻辑/store 账户切换与 generation；应用账户切换走整页重载 | 通过（无浏览器双账户切换场景） |
| F24 | 设置/备份单测 + 浏览器 UI 持久化 | 通过 |
| F25 | 纯逻辑/store 计数未就绪禁用清理、逐步加入 | 通过 |
| F26 | 纯逻辑/store expectedGeneration 与新未读竞争 | 通过 |
| F27 | 纯逻辑移动分类/重命名使用最新元数据 | 通过 |
| F28 | 纯逻辑滚动锚点 + 浏览器折叠/同步不自动滚动；1,000 源性能无重挂载 | 通过（大列表实际滚动偏移恢复未单独 E2E） |
| F29 | 备份往返、非法枚举拒绝、旧备份兼容、无凭据泄漏 | 通过 |
| F30 | 纯逻辑 + 浏览器零未读路由直接进入保护并显示 0 | 通过 |
| F31 | 纯逻辑隐藏源 + 浏览器 all 模式展示真实计数/文章仍按未读 | 通过 |
| F32 | 纯逻辑 1,000 源 + 浏览器 100/1,000 源批量更新 | 通过 |

### 5.2 100 / 1,000 订阅源浏览器性能记录

环境：Node 24.15.0、headless Chrome/Edge、1440×900、20 个分类、每个源 1 篇未读文章；测试关闭自动同步并仅在批量更新阶段使用测试用离线本地路径，以隔离网络耗时。记录见 `docs/test-evidence/feed-reading-session/perf-report.json`。

| 订阅源数 | 初始渲染耗时 | 批量标记全部已读后 UI 完成耗时 | 侧栏 DOM mutation 数 | 保留原 DOM 节点的行数 | 更新后行数/唯一 ID | 清理按钮 |
|---:|---:|---:|---:|---:|---|---|
| 100 | 796 ms | 38 ms | 624 | 100 / 100 | 100 / 100 | 启用 |
| 1,000 | 2,311 ms | 307 ms | 6,584 | 1,000 / 1,000 | 1,000 / 1,000 | 启用 |

两组测试均验证：真实 IndexedDB 未读数归零、行数不变、ID 无重复、原 DOM 节点全部保留（无无关行整体卸载）、分类头保留。耗时为本机单次实测，不代表所有硬件或真实 Miniflux 网络环境。

### 5.4 桌面回归中的 D10 说明

- 本次重建后 `desktop-tests/e2e-unread-session.mjs` 仍为 **13/13 pass**。
- `desktop-tests/e2e.mjs` 为 **17/18 pass**；唯一失败为 D10“同目录单实例互斥、不同副本隔离”。
- 失败原因：当前 Rust 侧 `portable.rs` 的既有设计是在同目录重复启动时激活已有窗口并静默退出（`StartupError::AlreadyRunning`），而 D10 断言第二个进程仍存活并显示原生锁提示。两次连续运行均复现该差异；同次运行中不同副本隔离、D09 等其他 17 项均通过。
- 该失败与 NF-READ-002 前端会话逻辑无关，未修改 Rust 单实例实现。上一轮同脚本曾以 18/18 通过，历史报告保留为 `desktop-e2e-report-earlier-18of18.json`。

### 5.3 修改前后截图

目录：`docs/test-evidence/feed-reading-session/`。

- 最初基线：`before-initial.png`、`before-feed-zero.png`、`before-category-zero.png`
- 本次调整前（上一版勾选图标/双零保留行为）：`before-icon.png`、`before-both-zero.png`
- 修改后：`after-initial.png`、`after-background-zero.png`、`after-cleanup.png`、`after-new-unread.png`、`after-feed-zero.png`、`after-switch-from-read.png`、`after-category-zero.png`、`after-zero-route-protected.png`、`after-reenter-unread.png`、`after-new-unread-again.png`、`after-settings-modes.png`、`after-all.png`、`after-strict.png`、`after-session-rebuilt.png`
- 报告：`before-report.json`、`before-old-behavior-report.json`、`after-report.json`、`perf-report.json`、`desktop-unread-session-report.json`、`desktop-e2e-report.json`、`desktop-e2e-report-earlier-18of18.json`

![修改前：最后一个未读源归零后消失](test-evidence/feed-reading-session/before-feed-zero.png)

![修改后：零未读源与分类保留并显示数字 0](test-evidence/feed-reading-session/after-feed-zero.png)

![修改后：从已读完的选中源切换到其他源时隐藏其他零未读源](test-evidence/feed-reading-session/after-switch-from-read.png)

![修改后：全部归零后清理保护当前源](test-evidence/feed-reading-session/after-cleanup.png)

![修改后：三模式设置](test-evidence/feed-reading-session/after-settings-modes.png)

## 6. 构建产物

按工具清单与现有便携脚本生成（`release/SHA256SUMS.txt` 已更新）：

| 产物 | 大小 | SHA-256 |
|---|---:|---|
| `release/Nextflux-Portable-x64/Nextflux.exe` | 13,670,400 bytes | `9dd5964af4847b009e5a04ac9c98565d38dd018af516d7d9fedf4e8cb3cd102d` |
| `release/Nextflux-Portable-Full-x64/Nextflux.exe` | 13,670,400 bytes | 同上 |
| `release/Nextflux-Portable_0.1.0_x64.zip` | 5,941,240 bytes | `8937c24933d4d24c538240788385811fc7fcd0c015f185fbab2c29e918257edc` |
| `release/Nextflux-Portable-Full_0.1.0_x64.zip` | 431,760,700 bytes | `a6fc4bd40de5a09a57645fe7aa1ccf321b3c0b5fd7121dd1611432201161d8ae` |

- 标准版与完整版 EXE 哈希一致；完整版仅额外携带 WebView2 Fixed Runtime。
- 标准版与完整版便携目录均已生成；桌面 E2E 实际运行的是标准便携目录中的新 EXE。

## 7. 未验证事项与剩余风险

1. **真实 Miniflux 服务端**：本环境无测试账户凭据，未连接真实服务器。浏览器验收使用 Mock Miniflux 验证了本地 IndexedDB 状态、Mock 服务端读状态与请求；桌面 E2E 使用 Mock 验证了原有服务端写入链路。
2. **新功能在桌面 EXE 中的单独自动化**：新功能交互由 headless Chromium/Edge + 生产 Web 构建验证；真实 EXE 跑了 NF-READ-001 的 13/13 与原有桌面回归 17/18，D10 为上述既有单实例静默激活与测试断言的差异，未单独编写 NF-READ-002 桌面 E2E。Web 与桌面共享同一前端源码。
3. **大列表滚动偏移恢复**：滚动锚点纯逻辑已单测；100/1,000 源浏览器测试验证批量更新不重挂载、不丢行；未在 1,000 源列表中单独做真实滚动偏移恢复 E2E。
4. **移动端侧栏 sheet 关闭/重开**：会话位于 App 级 store，不依赖侧栏挂载；桌面/浏览器验证了折叠分类、同步、窗口缩放，未单独自动化移动端 sheet 关闭/重开。
5. **完整版 ZIP 解压后单独启动**：完整版与标准版 EXE 哈希一致，标准版已由桌面 E2E 实际运行；完整版 ZIP 未再解压启动一次。
6. **会话跨重启持久化**：按需求不持久化；页面刷新/重启后按真实未读计数重建，仅显示模式持久化。
7. **旧备份缺少字段**：保持兼容，恢复后由设置默认值补为 `session`；非法枚举按整文件拒绝，不会部分应用。
