# NF-UI-002：批量标记已读二次确认交互优化

> 实施日期：2026-12-31｜需求文档：`requirements/08_Nextflux_Mark_All_Read_Confirmation.md`
> 本次仅改造文章列表顶部的“全部标记已读”确认交互，未改动 Miniflux API、数据库结构、同步机制、阅读会话机制与三栏布局。

## 1. 改动摘要

- 文章列表顶部“全部标记已读”图标按钮不再弹出单项菜单，而是打开锚定在按钮上的圆角卡片确认弹窗（Confirmation Popover）。
- 弹窗展示真实未读计数与操作范围说明（订阅源 / 分类 / 全局），用户必须主动点击底部独立的危险色确认按钮才会执行。
- 新增通用组件 `src/components/ui/ConfirmPopover.jsx`，不依赖任何业务 Store / API。
- 同时保留此前已隐藏文章列表底部“全部标记已读”按钮的改动。

## 2. 修改文件清单

| 文件 | 说明 |
|---|---|
| `src/components/ui/ConfirmPopover.jsx`（新增） | 通用锚定式确认弹窗（Portal、碰撞翻转/偏移、箭头、标题/说明/关闭、取消/确认、Loading、焦点管理） |
| `src/components/ArticleList/components/MarkAllReadButton.jsx` | 改用 ConfirmPopover；打开时记录账户/范围/筛选快照；真实未读计数；加载防重复；切换范围关闭旧弹窗；失败保留弹窗并提示 |
| `src/domain/articles/articleScope.js` | 新增 `resolveMarkAllReadScope`、`getScopeUnreadCount`，按实际操作范围对应的真实未读计数求和 |
| `src/handlers/articleHandlers.js` | `handleMarkAllRead` 返回 `{ ok: true }` / `{ ok: false, error }`（仍保持原有捕获与 reportError 行为，其他调用方兼容） |
| `src/i18n/locales/{zh-CN,en-US,fr-FR,tr-TR}.js` | 新增标题、三种范围说明、失败提示与“正在处理…”等文案 |
| `src/components/ArticleList/components/ArticleListContent.jsx` | （前序改动）移除文章列表底部宽幅“全部标记已读”按钮，仅保留底部留白 |
| `test/articles/articleScope.test.js` | 新增范围解析、真实未读计数与边界单元测试 |
| `test/ui/markAllReadConfirm.test.js`（新增） | 新增四语言文案键、占位符与中文描述单元测试 |
| `desktop-tests/e2e-mark-all-read.mjs`（新增） | 真实便携 EXE + Mock Miniflux 的交互回归测试与截图输出 |
| `desktop-tests/mock-miniflux.mjs` | 新增仅测试用的控制接口：失败注入、延迟、重命名、服务端改状态（默认行为不变） |
| `desktop-tests/capture-before-mark-all-read.mjs`（新增） | 用基线版本 EXE 捕获修改前截图 |

## 3. 弹窗组件实现说明

`ConfirmPopover` 基于项目已安装的 `@base-ui/react/popover`（1.8.0）实现，建议参数均已支持：

- `open` / `onOpenChange`：受控开关；`loading` 时忽略关闭请求。
- `trigger`：触发元素（由调用方提供 Button，并通过 `render` 合并触发属性）。
- `icon` / `title` / `description`：标题行（28×28 浅色强调图标容器 + 15px 半粗标题 + 关闭按钮）与 13.5px 说明文字（自动换行、`break-words`）。
- `confirmText` / `cancelText`：按钮文案（默认取消取 `common.cancel`，关闭取 `common.close`）。
- `onConfirm` / `onCancel`：确认与取消回调；取消、关闭、点击外部、Esc、再次点击触发按钮均通过 `onOpenChange(false)` 关闭。
- `loading`：确认按钮显示 Spinner 与“正在处理…”；确认/取消/关闭按钮禁用，`aria-busy` 标记。
- `disabled`：零未读或全局正在标记时禁用确认按钮。
- `variant`：`destructive`（默认）使用主题变量 `bg-destructive text-destructive-foreground` 的实心警示按钮；非 destructive 使用默认主按钮。
- `side` / `align` / `sideOffset`：默认 `bottom` / `end` / `8`，弹窗右边缘与触发按钮对齐、顶部箭头指向触发按钮中心。
- 定位：`Popover.Positioner` + `Portal` 挂到 `body`，`collisionPadding={8}`、`collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "none" }}`，避免被文章列表 `overflow` 裁切，下方空间不足自动翻转上方，水平不足自动偏移；弹窗宽度 `min(340px, 100vw - 16px)`，窄窗口自动收窄。
- 焦点：`initialFocus` 指向取消按钮；关闭后由 Base UI 默认将焦点归还触发按钮（触发按钮仍存在且可聚焦时）。
- 主题：背景 `bg-popover`、文字 `text-popover-foreground`、边框 `border-border`、图标 `bg-primary/10 text-primary`、阴影 `shadow-custom-md`，无硬编码浅色颜色。

`MarkAllReadButton` 调用方负责全部业务逻辑：

- 打开弹窗时记录 `{ scope, accountKey, filter, showHiddenFeeds }` 快照；说明文字使用实时 `unreadCounts` 与快照范围计算，未读数变化时自动更新；确认时只使用快照范围，不读取可能已变化的当前路由。
- 监听路由范围（订阅源/分类）、筛选、账户、`showHiddenFeeds` 变化，任一变化立即关闭旧弹窗。
- 确认成功后关闭弹窗；失败保留弹窗、恢复按钮可操作状态，并通过 toast 显示错误信息（部分成功沿用现有回滚逻辑并提示失败订阅源数量）。
- 触发按钮在零未读、正在同步、正在标记、收藏筛选下禁用。

## 4. 防误触机制说明

1. 第一次点击触发按钮只打开弹窗，不发送任何标记请求。
2. 弹窗锚定在触发按钮下方并保持 8px 间距、右边缘对齐；确认按钮位于弹窗底部，点击区域与触发按钮不重叠、不落在打开时的鼠标位置下。
3. 打开弹窗的鼠标事件不会传递给确认按钮；双击触发按钮只是打开后再关闭，不执行操作。
4. 初始键盘焦点在“取消”按钮，不在确认按钮；支持 Tab 正常导航、Esc 关闭，关闭后焦点回到触发按钮。
5. 同一事件循环内的连续点击由同步 `useRef` 守卫拦截，且 Store 的 `markingAllAsRead` 原子守卫兜底，保证只发出一次请求；执行中确认按钮禁用并显示 Loading。
6. 切换范围/账户后旧弹窗立即关闭，确认只能使用打开时记录的范围快照。
7. 未使用“给确认按钮加点击延迟”的方式，全部通过布局间距、事件隔离与焦点管理实现。

## 5. 真实未读计数与零未读

- `getScopeUnreadCount(feeds, unreadCounts, options)` 先经 `getAffectedFeedIds` 得到与实际批量操作一致的订阅源集合，再对真实 `unreadCounts` 求和；不使用当前分页文章数或阅读会话保留文章数。
- 订阅源范围使用该源真实未读；分类范围仅统计可见订阅源（与现有操作范围一致）；全局范围按 `showHiddenFeeds` 设置统计可见订阅源。
- 当前范围未读为 0 时触发按钮禁用、不打开弹窗、不发送请求；弹窗打开期间同步导致未读变 0 时说明更新为 0 且确认按钮禁用。

## 6. 实际测试结果（2026-12-31）

| 项目 | 命令 | 结果 |
|---|---|---|
| ESLint | `node node_modules/eslint/bin/eslint.js .` | 通过（退出码 0，无报错） |
| 单元测试 | `node --test` | 201/201 通过 |
| Web Production Build | `node node_modules/vite/bin/vite.js build` | 通过（PWA precache 106 条） |
| Desktop Production Build | `node node_modules/vite/bin/vite.js build --mode desktop` | 通过（存在既有大 chunk 提示） |
| 便携版重建 | `scripts/build-portable.ps1 -SkipTests` | 通过（Tauri Release 编译约 28s，ZIP 与 SHA256 已更新） |
| 桌面交互回归 | `node desktop-tests/e2e-mark-all-read.mjs` | 15/15 通过（真实便携 EXE + Mock Miniflux） |

交互回归覆盖（15 项）：

1. C01/C03/C27 打开弹窗：仅打开、焦点在取消、确认按钮不覆盖触发点、真实未读 30、弹窗宽度 340、间距 8.25px、右边缘对齐。
2. C02 双击触发按钮不执行批量标记已读。
3. C04 点击取消关闭且状态不变。
4. C05 点击关闭按钮关闭且状态不变。
5. C06 点击弹窗外部关闭。
6. C07 按 Esc 关闭。
7. C12 与“不阻挡界面”：弹窗打开时可直接点击侧栏切换订阅源，旧弹窗关闭。
8. C20 长订阅源名称：说明自动换行（描述高度 87.75px），无水平溢出。
9. 分类范围说明：显示分类名与真实未读 20。
10. C18/C19 深色主题：弹窗背景色随主题变量变化（`oklch(0.205 0 0)`）。
11. C16/C17 窄窗口（330×640）：弹窗宽度收窄至 314px，四边均在窗口安全边距内，且 Portal 在文章列表面板之外。
12. C10/C11 部分订阅源失败：失败源回滚（服务端未读 20）、成功源保持已读（0）、标题计数 20、错误提示出现、弹窗保持打开且确认按钮恢复可操作。
13. C21 零未读：触发按钮禁用，点击不打开弹窗、不发送请求。
14. C08/C09/C23-C26：确认期间按钮 Loading/禁用，连续双击确认仅产生 1 次请求；成功后弹窗关闭、服务端全部已读、计数归零；当前文章正文/路由保持、列表滚动位置 140→140 不变、已读文章仍在未读会话列表、当前零未读订阅源继续保留。
15. C22 弹窗打开期间后台同步将未读变为 0：说明文字更新为 0，确认按钮禁用；关闭后触发按钮禁用。

说明：C25 遵循 NF-READ-002 既有策略——当前选中的零未读订阅源保留，而此前从零未读源切换到有未读源时已被隐藏的旧零未读源保持隐藏。

## 7. 截图

- 修改前（旧单项菜单，使用基线 EXE 捕获）：`docs/test-evidence/nf-ui-002/00-before-old-menu.png`
- 修改后打开确认弹窗（全局）：`docs/test-evidence/nf-ui-002/01-open-global.png`
- 长订阅源名称换行：`docs/test-evidence/nf-ui-002/02-open-long-feed-name.png`
- 深色主题：`docs/test-evidence/nf-ui-002/03-open-dark.png`
- 窄窗口（330×640）：`docs/test-evidence/nf-ui-002/04-open-narrow.png`
- 确认成功后零未读、文章与会话保留：`docs/test-evidence/nf-ui-002/05-after-success-session-retained.png`
- 弹窗期间同步归零：`docs/test-evidence/nf-ui-002/06-open-zero-after-sync.png`
- 交互回归结果：`docs/test-evidence/nf-ui-002/results.json`

## 8. 剩余风险及未验证事项

- C14 账户切换未做真实双账户 E2E：由 `authState` 变化触发会话重载/关闭及快照 `accountKey` 校验覆盖，但未在双账户实测。
- C15 窗口最大化、C17 拖动三栏分隔线未单独自动化：已测 1440×960 默认窗口与 330×640 窄窗口；弹窗位于 `body` Portal，不随文章列表 overflow 裁切，锚点变化由 Floating UI 自动更新。
- C28 不同界面字号与高 DPI 未逐一验证：弹窗使用 px 尺寸与自动换行，建议在 14/18px 界面字号及 125%/150% DPI 下人工检查。
- 其他主题（stone、nord-dark）未逐一截图：颜色全部复用主题变量，已实测 light/dark。
- 失败提示可能同时出现 API 拦截器的 error_message toast 与组件的失败 toast（真实服务端错误时），两者内容一致、不显示虚假成功。
- 提交期间弹窗不可关闭（避免状态歧义）；若网络请求长时间挂起，用户需等待 axios 超时后重试。
- Web 构建已通过，但真实桌面 E2E 仅覆盖 Windows 便携 EXE + WebView2；浏览器 Web 模式未做交互 E2E。
