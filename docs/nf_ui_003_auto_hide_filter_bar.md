# NF-UI-003：文章列表底部筛选工具栏自动隐藏与智能唤醒

> 实施日期：2026-12-31｜需求文档：`requirements/09_Nextflux_Auto_Hide_Article_Filter_Bar.md`
> 本次仅改造文章列表底部「收藏 / 未读 / 全部」筛选工具栏的显示策略，未改动 Miniflux API、数据库结构、同步机制、阅读会话核心逻辑、三栏布局与 Tauri/WebView2 架构。

## 1. 改动摘要

- 桌面端（鼠标 / 触摸板）：工具栏默认显示；鼠标离开工具栏及底部中央隐形唤醒区域 1 秒后自动隐藏；移入唤醒区域立即显示；悬停在区域内保持显示。
- 手机 / 平板触屏：监听文章列表实际滚动容器（ScrollArea viewport），向下滚动超过 24px 隐藏、向上滚动超过 16px 显示；显示后 1 秒无相关操作自动隐藏；持续向上滚动或操作工具栏时保持显示。
- 列表位于顶部时，向下滑动手势（无 scrollTop 变化）也可唤醒工具栏，且不阻止原生滚动/下拉刷新。
- 唤醒区域通过监听文章列表容器的指针坐标计算，不创建透明覆盖层；宽度 = 工具栏实际宽度 + 左右各 24px，高度 68px（工具栏因安全区被抬高时自动向上扩展），水平中心与工具栏一致。
- 仅隐藏筛选工具栏：`audioDock` 音频挂载节点与 `article-list-footer` 父容器保持原样、独立显示。
- 外观设置新增「自动隐藏文章筛选工具栏」开关（`autoHideArticleFilterBar`，默认 `true`），支持持久化、旧配置兼容、备份恢复与四语言文案。
- 新增独立 Hook `useAutoHideArticleFilterBar` 与可单测纯逻辑模块 `articleFilterBarAutoHide.js`；可见性状态只存在于筛选工具栏组件内部，不触发文章列表重新渲染。

## 2. 修改文件清单

| 文件 | 说明 |
|---|---|
| `src/domain/preferences/articleFilterBarAutoHide.js`（新增） | 纯逻辑控制器：输入模式识别、唤醒区域几何、scrollTop 边界钳制、滚动方向/阈值累计、单一隐藏计时器与状态保护 |
| `src/hooks/useAutoHideArticleFilterBar.js`（新增） | React Hook：绑定面板指针、真实滚动容器 scroll/touch、键盘焦点、媒体查询与窗口输入，负责事件监听与清理 |
| `src/components/ArticleList/components/ArticleListFooter.jsx` | 仅给筛选工具栏包裹 `article-filter-bar` 动画容器并接入 Hook；`audioDock` 与父容器不变 |
| `src/components/ArticleList/ArticleList.jsx` | 提升 `scrollViewport` 元素引用到列表层并传给 Footer；面板增加 `ref` |
| `src/components/ArticleList/components/ArticleListContent.jsx` | `scrollViewport` 状态改为由父组件传入，其余虚拟列表逻辑不变 |
| `src/domain/preferences/settingsDefaults.js` | 新增 `autoHideArticleFilterBar: true` |
| `src/components/Settings/Appearance.jsx` | 外观 → 文章列表新增开关与说明 |
| `src/i18n/locales/{zh-CN,en-US,fr-FR,tr-TR}.js` | 新增设置项标签与说明文案 |
| `src/index.css` | `.article-filter-bar` 的 opacity/translateY 过渡、隐藏态 `pointer-events: none` 与 Reduced Motion 兼容 |
| `test/ui/articleFilterBarAutoHide.test.js`（新增） | 控制器单元测试（18 项） |
| `test/lib/articleFilterBarSettings.test.js`（新增） | 设置默认值/持久化/备份恢复/多语言文案测试（4 项） |
| `desktop-tests/e2e-auto-hide-filter-bar.mjs`（新增） | 真实便携版 EXE + Mock Miniflux 的桌面/移动端交互回归（18 项） |
| `docs/test-evidence/nf-ui-003/*`（新增） | 回归截图与 `results.json` |

## 3. 交互实现说明

### 3.1 输入设备识别

- 通过 `(hover: hover)`、`(pointer: fine)`、`(any-hover: hover)`、`(any-pointer: fine)` 四个媒体查询组合判断：主输入为精细悬停指针（或存在可用的精细悬停指针，如平板外接鼠标）时采用鼠标策略，否则采用触摸策略。
- PointerEvent.pointerType 切换策略：`mouse` → 鼠标；`touch` / `pen` → 触摸；滚轮事件视为鼠标输入。混合设备切换时由控制器统一取消计时器、重置滚动方向状态、立即显示并按新策略重新计时，避免两套策略并行。
- 横竖屏切换（`(orientation: portrait)` 变化）与输入媒体查询变化时主动显示。

### 3.2 桌面端

- `pointermove` 以 requestAnimationFrame 合并后，基于 `toolbar.getBoundingClientRect()` 与面板 `getBoundingClientRect()` 计算唤醒区域并调用 `setPointerInside`。
- 进入区域：立即显示并取消计时器；离开区域（状态从 inside → outside 或 pointerleave）：启动 1000ms 计时器；在区域外持续移动不会重复重置计时器。
- 隐藏前再次校验 `enabled / visible / interacting / keyboardFocused / pointerInside`；计时器使用令牌 + 唯一引用，新操作会取消旧计时器，旧回调无法隐藏已重新唤醒的工具栏。
- 切换收藏/未读/全部筛选、切换分类、从文章正文返回同一列表（`articleId` 由有到无且订阅源/分类未变）时主动显示；**切换订阅源不触发显示**（即使从文章正文直接切到另一个订阅源、`articleId` 同时变空也不显示）。打开文章不会主动显示；列表重载导致滚动容器重新挂载时 `reset()` 保持原有可见性，隐藏态不会被唤醒。判断规则集中在纯函数 `shouldRevealArticleFilterBar` 中。

### 3.3 手机端与触屏

- 监听 `ScrollArea` 的真实 viewport：`scroll`（passive）+ `touchstart/touchmove/touchend/touchcancel`（passive）。
- 只有用户主动输入（触摸、滚轮、滚动条拖动、列表内滚动按键）或紧邻的惯性滚动才计为用户滚动；程序化 scrollTo、虚拟列表高度重算、图片加载、同步插入、滚动位置恢复产生的 scroll 事件仅更新基线，不改变可见性。
- 每次 scroll 事件经 rAF 合并；scrollTop 经 `clampScrollTop` 钳制到 `[0, scrollHeight - clientHeight]`，忽略 iOS 弹性滚动与触底回弹。
- 滚动方向变化时清零累计距离；单次变化小于 2px 忽略；向下累计 ≥ 24px 立即隐藏；向上累计 ≥ 16px 显示并重新开始 1 秒计时；持续向上滚动/顶部手势每次都会重置计时器。
- 顶部边界：viewport 的 touchmove 累计向下手指位移 ≥ 16px 即唤醒（不 preventDefault）。
- 触摸工具栏（pointerdown）或点击筛选后保持显示，释放/完成筛选后重新开始完整 1 秒计时。

### 3.4 键盘与无障碍

- `focusin` 且输入来自键盘或 `:focus-visible` 时进入键盘焦点保护，保持显示并取消计时器；`focusout` 且焦点离开工具栏后按当前设备策略重新计时。
- 触摸/鼠标产生的普通焦点不设置键盘保护，不会永久阻止移动端自动隐藏。
- 保留原有 `Tabs` 结构、`aria-label="filter"`、按钮语义与选中样式；隐藏态仅使用 opacity/translateY/pointer-events，不设置 `visibility: hidden` 或 `inert`，Tab 键仍可进入并立即显示。

### 3.5 设置项

- 字段 `autoHideArticleFilterBar` 默认 `true`；`settingsState` 持久化白名单编码自动包含该字段，旧配置缺少该键时回退默认值。
- 备份导出/恢复按 `settingsDefaults` 类型校验布尔值，旧备份不含该键时恢复后使用默认值；非法类型会被拒绝。
- 关闭时：`setEnabled(false)` 取消所有计时器、显示工具栏并移除监听，桌面与移动端始终显示。

### 3.6 动画与音频保护

- 过渡仅作用于 `opacity` 与 `transform: translateY(6px)`，时长 180ms，不改变布局高度与滚动位置；隐藏态 `pointer-events: none`，不会拦截文章点击或滚轮。
- 应用 Reduced Motion 设置或系统 `prefers-reduced-motion: reduce` 时过渡为 `none`，自动隐藏逻辑不受影响。
- 仅筛选工具栏包裹在 `.article-filter-bar` 内；`audioDock` 挂载节点位于其外，`article-list-footer` 父容器不隐藏，音频播放器定位与生命周期不变。

## 4. 实际测试结果（2026-12-31）

| 项目 | 命令 | 结果 |
|---|---|---|
| ESLint | `node node_modules/eslint/bin/eslint.js .` | 通过（退出码 0） |
| 单元测试 | `node --test` | 227/227 通过（新增 26 项） |
| Web Production Build | `node node_modules/vite/bin/vite.js build` | 通过（PWA precache 106 条） |
| Desktop Production Build | `node node_modules/vite/bin/vite.js build --mode desktop` | 通过（存在既有大 chunk 提示） |
| 便携版重建 | `scripts/build-portable.ps1 -SkipTests` | 通过（Tauri Release 编译、ZIP 与 SHA256 已更新） |
| 桌面/移动端交互回归 | `node desktop-tests/e2e-auto-hide-filter-bar.mjs` | 19/19 通过（真实便携 EXE + Mock Miniflux） |

交互回归覆盖（19 项）：

- D01 首次进入默认显示、仅筛选工具栏被包裹、音频挂载节点在包装外；
- D02 鼠标离开 1 秒后隐藏、隐藏后不拦截底部点击、不改变面板/视口布局与滚动位置；
- D03 隐藏后在列表其他区域移动不触发显示；
- D04 进入底部中央隐形唤醒区域（含左右 24px 余量）立即显示；
- D05 悬停工具栏内超过 2.5 秒保持显示；
- D06 离开后 0.5 秒仍显示、满 1 秒隐藏；
- D07 倒计时期间重新进入唤醒区域取消隐藏；
- D08 键盘 Tab 进入自动显示并保持，焦点离开后重新隐藏；
- D09 自动隐藏/显示不改变列表滚动位置与路由，点击筛选正常更新选中态并保持显示；
- D10 应用设置与系统 Reduced Motion 均禁用过渡，自动隐藏逻辑正常；
- D11 外观设置开关可关闭/重新开启自动隐藏，关闭后始终显示；
- D12 切换订阅源（101/102）不触发工具栏显示，切换筛选仍会显示；打开文章不显示；从文章正文切换到另一订阅源不显示；从正文返回同一订阅源列表会显示并在离开后 1 秒隐藏；
- M01 移动端模拟识别为触摸设备，首次进入默认显示并在 1 秒无操作后隐藏；
- M02 触摸向下浏览隐藏，程序化滚动不触发显示；
- M03 触摸向上浏览显示，停止约 1 秒后隐藏；
- M04 持续向上浏览保持显示，停止后重新开始完整 1 秒倒计时；
- M05 列表顶部向下滑动手势可唤醒，scrollTop 保持 0；
- M06 触摸点击筛选更新选中态并保持显示，完成后重新开始完整 1 秒计时；
- M07 关闭自动隐藏后移动端始终显示，向下滚动也不隐藏。

## 5. 证据截图

- `docs/test-evidence/nf-ui-003/01-desktop-hidden.png`：桌面端工具栏隐藏（底部无遮挡、无空白异常）
- `docs/test-evidence/nf-ui-003/02-desktop-wake-zone.png`：鼠标进入底部中央唤醒区域后工具栏显示
- `docs/test-evidence/nf-ui-003/03-desktop-keyboard-focus.png`：键盘 Tab 聚焦工具栏时保持显示
- `docs/test-evidence/nf-ui-003/04-desktop-filter-selected.png`：点击「未读」筛选后选中态与工具栏显示
- `docs/test-evidence/nf-ui-003/05-settings-switch.png`：外观设置中的「自动隐藏文章筛选工具栏」开关
- `docs/test-evidence/nf-ui-003/06-mobile-initial.png`：移动端首次进入默认显示
- `docs/test-evidence/nf-ui-003/07-mobile-hidden.png`：移动端向下浏览后隐藏
- `docs/test-evidence/nf-ui-003/08-mobile-shown.png`：移动端向上浏览后显示
- `docs/test-evidence/nf-ui-003/09-mobile-top-gesture.png`：列表顶部向下滑动手势唤醒
- `docs/test-evidence/nf-ui-003/results.json`：19 项交互回归结果
- `docs/test-evidence/nf-ui-003/10-desktop-feed-switch-hidden.png`：切换订阅源后工具栏保持隐藏
