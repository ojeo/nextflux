# NF-UI-001：Nextflux 文章阅读区域自适应宽度与字体排版解耦

> 实施日期：2026-12-30｜分支：`feature/windows-portable`（起始 HEAD `36edc0d56148a72ddc302b191e66a08e46acf36c`）
> 本次仅修改前端阅读排版、设置与备份逻辑；未改动数据库结构、Miniflux API、同步机制、未读阅读会话、已读保留或文章列表查询/性能逻辑。

## 1. 目标与结论

- 默认阅读宽度改为 **fluid（自适应）**：正文、标题、来源信息、AI 摘要、正文附件共享同一阅读内容宽度，填满阅读面板实际可用空间。
- 新增 **percent（百分比 50–100%，步长 5%）** 与 **fixed（固定像素 400–2400px，步长 50px）** 两种宽度模式；模式切换会记住之前的百分比和固定像素值。
- 正文字号、标题字号、行高、界面字号与阅读宽度分别控制；22px 字号准确生效，不再映射为 24px。
- 旧配置与旧备份（只有 `maxWidth: 65` 这类 ch 数值）自动迁移为 `fluid / 100% / 900px`，不会把旧 ch 数值误当作 px 或百分比。
- 已验证窗口尺寸变化、三栏分隔线拖动、展开阅读模式、阅读导航栏、宽表格/代码/图片、小窗口与移动端断点。

## 2. 根因与基线诊断

修改前在本地构建版本（`dist/`，Chrome headless + CDP，1280×720 / 1920×1080 / 2560×1440 viewport 仿真）上实测：

| 视口 | 阅读区可用宽度 W | 正文容器 border-box B | 容器利用率 | 段落 computed font-size | 标题 computed font-size |
|---|---:|---:|---:|---:|---:|
| 1280×720 | 678.00px | 609.88px | 90.0% | 16px | 25.6px |
| 1920×1080 | 1318.00px | 609.88px | 46.3% | 16px | 25.6px |
| 2560×1440 | 1958.00px | 609.88px | 31.1% | 16px | 25.6px |

确认的根因：

1. **P0：正文容器固定 ch 上限**。`ArticleView.jsx` 的 `.article-view-content` 使用 `maxWidth: `${maxWidth}ch``。65ch 在当前字体度量下为 609.88px，因此窗口变宽时容器不跟随；展开阅读模式（`.article-reader-panel` 铺满 1920px）下正文仍为 609.88px。
2. **P0：22px 字号映射错误**。`getFontSizeClass()` 只有 14/16/18/20 分支，22 和 24 都落到 `prose-2xl`；实测 22px 设置的计算字号为 24px，标题却按 22×1.6=35.2px 计算，正文与标题倍率不一致。
3. **P0：界面字号耦合正文**。`html, body { font-size: var(--interface-font-size) }` 配合 Typography 的 `rem` 变体，使界面字号 14/18 时正文段落计算字号变为 14px/18px。
4. **宽度滑块与字号**：仅把 `maxWidth` 从 50 调到 65/80 时，实测段落 computed font-size 始终为 16px，**没有发现实际计算字号变化**；观察到的字号视觉变化来自行宽、换行与重排，而不是字号程序缺陷。真正导致字号变化的是上述 22px 映射与界面字号 `rem` 耦合。
5. **阅读导航栏**：旧 CSS 在宽面板下把 `.article-view-content` 宽度改为 `calc(100% - 112px)`；新方案需要在百分比/固定模式下同样保留 112px 安全空间且不遮挡正文。
6. **宽表格**：基线 `.article-content table` 没有独立横向滚动容器；强制 2400px 宽表格时阅读视口 `scrollWidth` 超过 `clientWidth`（整个阅读面板横向溢出）。

## 3. 实现说明

### 3.1 配置模型与纯函数（新增 `src/domain/preferences/readingLayout.js`）

- 新增设置字段与默认值：
  - `readingWidthMode: "fluid"`
  - `readingWidthPercent: 100`
  - `readingMaxWidthPx: 900`
- 旧 `maxWidth` 保留在默认值与备份校验中，仅用于兼容旧配置/备份，不再参与布局计算。
- 统一归一化：`normalizeReadingSettings()`、`normalizeReadingWidthMode()`、`normalizeReadingWidthPercent()`、`normalizeReadingMaxWidthPx()`、`normalizeReadingFontSize()` 等。
  - 非法模式回退 `fluid`；百分比限制在 50–100 并吸附 5% 步长；像素限制在 400–2400 并吸附 50px 步长；非有限值回退默认值。
  - 字号限制在 14–24 并吸附 2px 步长，22px 原样保留。
- `getReadingWidthStyle(settings)` 返回安全的 CSS 声明：
  - `fluid`: `{ width: "100%", maxWidth: "none" }`
  - `percent`: `{ width: "<p>%", maxWidth: "100%" }`
  - `fixed`: `{ width: "100%", maxWidth: "<px>px" }`
- `getReadingTypographyStyle(settings)` 返回 `fontSize: "<n>px"`、无单位 `lineHeight` 与 `textAlign`；`getTitleFontSize()` 返回 `titleFontSize * fontSize`。
- 宽度样式只依赖宽度模式与数值，不读取字号、字体或界面字号；纯函数有独立单元测试。

### 3.2 正文容器与宽度模式

- `src/components/ArticleView/ArticleView.jsx`：
  - 移除 `maxWidth: `${maxWidth}ch``；改为 `style={{ ...getReadingWidthStyle(readingSettings), fontFamily }}`。
  - 容器类保持 `article-view-content px-5 pt-5 pb-20 mx-auto`，补充 `min-w-0`（`w-full` 保留）；全局 `box-sizing: border-box` 使 B 含左右 padding。
  - 将归一化后的字号、标题倍率、行高、对齐等传给 `ArticleHeader` / `ArticleBody`。
  - 不新增 ResizeObserver 或窗口宽度 JS 计算，宽度由 CSS 百分比/max-width 自然响应。
- 三栏与展开阅读模式共用同一容器与同一宽度设置；展开时不修改用户设置。
- 阅读导航栏：`ArticleReadingRail.css` 在 `@container (min-width: 700px)` 下改为给 `.article-transition-content` 增加 `padding-inline: 56px`（左右共 112px），由滚动内容自然扣除安全空间；`.article-view-content` 的 100%/百分比/固定像素均相对于扣除后的实际可用宽度计算。

### 3.3 正文基准字号、标题倍率与行高

- `src/components/ArticleView/components/ArticleContent.jsx`：
  - 移除 `getFontSizeClass(fontSize)`；保留 `article-content prose max-w-none`、`prose-pre:*` 与 `prose-h1..h4` 修饰类。
  - 根元素内联 `fontSize: "<n>px"`、无单位 `lineHeight`、`textAlign`（`getReadingTypographyStyle`）。
  - 正文基准字号不再受 `rem` 或 `prose-sm/base/lg/xl/2xl` 影响；标题、列表、引用、代码等仍按 Typography 的相对 `em` 规则随基准字号缩放。
- `src/lib/utils.js`：移除不再被引用的 `getFontSizeClass()`（全仓检索无其他调用者）。
- `src/components/ArticleView/components/ArticleHeader.jsx`：保持 `titleFontSize * fontSize` 公式，使用归一化后的同一正文基准字号；22px 时标题为 35.2px，正文为 22px。
- 行高使用无单位倍率（例如 1.8），不再拼接 `em`；`lineHeight: 1.5` 在 16px 正文上计算为 24px。

### 3.4 设置界面与 i18n

- `src/components/Settings/Readability.jsx` 新增“阅读宽度 / READING WIDTH”分组：
  - `GroupItem` 三选一：自适应 / 百分比 / 固定像素（`fluid` / `percent` / `fixed`）。
  - 仅百分比模式显示“宽度比例”滑块（50–100，步长 5，输出带 `%`）；仅固定像素模式显示“最大宽度”滑块（400–2400，步长 50，输出带 `px`）。
  - 自适应模式隐藏不适用的滑块；字体大小滑块输出补充 `px` 单位。
- `src/components/ui/settingItem.jsx`：`SliderItem` 新增可选 `unit`，仅影响显示文本，不改变设置值。
- 四种语言字典（`zh-CN`、`en-US`、`tr-TR`、`fr-FR`）均补充 `readingWidth`、`widthMode*`、`widthPercent`、`maxWidthPx` 文案；保留旧 `maxWidth` 键以兼容。

### 3.5 内容溢出与表格

- `ArticleContent.jsx` 在解析阶段将每个 `<table>` 包入 `.article-table-scroll`（可聚焦、`overflow-x: auto`）；`ArticleView.css` 中该容器 `max-width: 100%`，内部 `table` 取消 100% 宽度上限（`max-width: none`）。宽表格在自身容器内横向滚动，不再撑宽阅读面板。
- 图片：继续使用现有 `max-width: 100%` 与 `height: auto` 语义，小图不放大，大图不突破阅读容器；`ArticleImage` 的 `-mx-5` 让图片可使用正文左右 padding 区域，但不超过 `.article-view-content` 的 border-box。
- 代码块保留原有 `overflow-x: auto` 局部横向滚动；iframe 保持原有 `calc(100% + 2.5rem)` 与 `-mx-5` 规则，实测不超出容器；未使用全局 `overflow-x: hidden` 掩盖溢出。
- 未修改 `ReadingLayout.jsx` 的三栏宽度、拖动与持久化逻辑。

### 3.6 迁移、持久化与备份

- `settingsStore.js`：
  - `decode` 对缺失的新字段填充默认值，并对阅读字段归一化；旧 `maxWidth` 保留但不参与布局。
  - `encode` 沿用默认字段白名单，新字段已加入 `settingsDefaults`，因此可持久化。
  - `updateSettings` 在写入前归一化阅读字段；修改宽度模式/数值不会修改字号、行高、标题倍率或界面字号。
  - `resetSettings` 纳入 `readingWidthMode`、`readingWidthPercent`、`readingMaxWidthPx`（以及旧 `maxWidth`），仅重置阅读设置，不影响其他设置。
- `settingsBackup.js`：
  - 新增 `readingWidthMode` 枚举校验、`readingWidthPercent`/`readingMaxWidthPx` 范围/整数/步长校验。
  - 旧备份缺少新字段时不报错；若存在旧 `maxWidth` 且没有 `readingWidthMode`，解析结果显式补入 `fluid / 100 / 900`，其余字段原样保留。
  - 新备份导出包含新字段；仍不导出认证凭据。

## 4. 修改文件清单

| 文件 | 修改内容 |
|---|---|
| `src/domain/preferences/readingLayout.js`（新增） | 宽度/字号/行高归一化与 `getReadingWidthStyle` / `getReadingTypographyStyle` / `getTitleFontSize` |
| `src/domain/preferences/settingsDefaults.js` | 新增宽度模式、百分比、固定像素默认值；标注旧 `maxWidth` 仅兼容 |
| `src/stores/settingsStore.js` | decode 迁移/归一化、encode 白名单持久化、updateSettings 归一化、resetSettings 纳入新字段 |
| `src/domain/preferences/settingsBackup.js` | 新字段校验、步长校验、旧备份迁移与导出兼容 |
| `src/components/ArticleView/ArticleView.jsx` | 移除 `ch` 上限，应用宽度样式与归一化排版设置 |
| `src/components/ArticleView/components/ArticleContent.jsx` | 移除 Typography 字号类；内联独立字号/行高/对齐；包裹宽表格 |
| `src/components/ArticleView/components/ArticleTransition.jsx` | 增加 `.article-transition-content` 类用于导航栏安全区 |
| `src/components/ArticleView/components/ArticleReadingRail.css` | 导航栏安全区由容器宽度规则改为 padding-inline 56px |
| `src/components/ArticleView/ArticleView.css` | 宽表格滚动容器样式 |
| `src/components/Settings/Readability.jsx` | 阅读宽度模式分组、条件滑块与单位 |
| `src/components/ui/settingItem.jsx` | `SliderItem` 支持 `unit` 显示 |
| `src/lib/utils.js` | 删除未再使用的 `getFontSizeClass` |
| `src/i18n/locales/{zh-CN,en-US,tr-TR,fr-FR}.js` | 新增阅读宽度文案 |
| `test/lib/readingLayout.test.js`（新增） | 宽度计算、归一化、字号/行高/标题倍率纯函数测试 |
| `test/lib/settingsStore.test.js`（新增） | 旧配置迁移、持久化、归一化、宽度修改不影响排版、重置测试 |
| `test/lib/settingsBackup.test.js` | 新字段往返、旧备份迁移、非法值拒绝测试 |
| `scripts/reading-width-regression.mjs`（新增） | 可复现的浏览器回归/截图/测量脚本 |
| `docs/test-evidence/reading-width/` | 修改前后截图与 JSON 实测报告 |

## 5. 测试与构建结果

以下命令均使用工具清单中的 Node 24.15.0 绝对路径执行：

| 检查 | 命令（在 `nextflux/` 下） | 结果 |
|---|---|---|
| 全量单元测试 | `node --test` | 167 通过 / 0 失败 |
| 新增/变更相关测试 | `node --test test/lib/readingLayout.test.js test/lib/settingsStore.test.js test/lib/settingsBackup.test.js` | 21 通过 / 0 失败 |
| 全量 Lint | `node node_modules/eslint/bin/eslint.js .` | 退出码 0，无错误 |
| 生产构建 | `node node_modules/vite/bin/vite.js build` | 成功；PWA 预缓存 105 项 |
| 文章列表性能校验 | `node scripts/benchmark-article-list.mjs --verify` | repository-reference 1160/0；migration 3504/0；liveQuery-scoping 8/0 |
| 浏览器回归（修改后） | `node scripts/reading-width-regression.mjs --phase after --label after` | 30 个场景；75 项断言全部通过 |
| 浏览器基线（修改前） | `node scripts/reading-width-regression.mjs --phase before --label before` | 16 个场景，报告保存在 `before-report.json` |

浏览器回归脚本使用本机 Chrome/Edge headless 与 CDP 实际渲染 `dist/`，通过 IndexedDB 写入本地测试文章（不连接真实 Miniflux 服务、不暴露真实 Token）。报告与截图输出到 `docs/test-evidence/reading-width/`。

## 6. 修改前后测量对比

### 6.1 默认阅读宽度（修改前 65ch → 修改后 fluid）

| 视口 | 阅读区可用宽度 W | 修改前 B | 修改前利用率 | 修改后 B | 修改后利用率 | 段落字号（前→后） | 标题字号（前→后） |
|---|---:|---:|---:|---:|---:|---|---|
| 1280×720 | 678.00px | 609.88px | 90.0% | 678.00px | 100.0% | 16px → 16px | 25.6px → 25.6px |
| 1920×1080 | 1318.00px | 609.88px | 46.3% | 1318.02px | 100.0% | 16px → 16px | 25.6px → 25.6px |
| 2560×1440 | 1958.00px | 609.88px | 31.1% | 1958.00px | 100.0% | 16px → 16px | 25.6px → 25.6px |

说明：B 为 `.article-view-content` 的 border-box 宽度（含左右 padding），与阅读区实际可用宽度 W 比较；容差 ≤2px，0.02px 差异来自子像素舍入。

### 6.2 1920×1080 下宽度设置对比

| 阶段 | 设置 | 阅读区 W | 正文容器 B | max-width 计算值 | 段落字号 | 标题字号 |
|---|---|---:|---:|---|---:|---:|
| 修改前 | maxWidth 50ch | 1318.00px | 469.14px | 469.141px | 16px | 25.6px |
| 修改前 | maxWidth 65ch（默认） | 1318.00px | 609.88px | 609.883px | 16px | 25.6px |
| 修改前 | maxWidth 80ch | 1318.00px | 750.63px | 750.625px | 16px | 25.6px |
| 修改后 | fluid（默认） | 1318.00px | 1318.02px | none | 16px | 25.6px |
| 修改后 | percent 50% | 1318.00px | 659.00px | 100% | 16px | 25.6px |
| 修改后 | percent 75% | 1318.00px | 988.50px | 100% | 16px | 25.6px |
| 修改后 | percent 100% | 1318.00px | 1318.02px | 100% | 16px | 25.6px |
| 修改后 | fixed 400px | 1318.00px | 400.00px | 400px | 16px | 25.6px |
| 修改后 | fixed 900px | 1318.00px | 900.00px | 900px | 16px | 25.6px |
| 修改后 | fixed 1600px | 1318.00px | 1318.02px（自动缩小） | 1600px | 16px | 25.6px |

### 6.3 字号设置与界面字号解耦（1920×1080）

| 正文字号设置 | 修改前段落 computed | 修改后段落 computed | 标题 computed（前→后） |
|---:|---:|---:|---|
| 14px | 14px | 14px | 22.4px → 22.4px |
| 16px | 16px | 16px | 25.6px → 25.6px |
| 18px | 18px | 18px | 28.8px → 28.8px |
| 20px | 20px | 20px | 32px → 32px |
| 22px | **24px** | **22px** | 35.2px → 35.2px |
| 24px | 24px | 24px | 38.4px → 38.4px |

| 界面字号 | 修改前 root font-size | 修改前段落 | 修改后 root font-size | 修改后段落 |
|---|---:|---:|---:|---:|
| 14px | 14px | 14px | 14px | 16px |
| 16px（默认） | 16px | 16px | 16px | 16px |
| 18px | 18px | 18px | 18px | 16px |

其他排版设置（1920×1080，正文 16px）：`titleFontSize: 2` → 标题 32px；`lineHeight: 1.5` → 段落行高 24px；`alignJustify: true` → `text-align: justify`；`fontFamily: serif` → 宽度仍为 1318.02px（宽度不随字体/字号改变）。

### 6.4 展开模式、阅读导航栏、实时缩放与分隔线拖动

| 场景 | 修改前 | 修改后 |
|---|---|---|
| 展开阅读模式（1920 视口） | 阅读区 1920px，正文容器 609.88px，段落 16px | 阅读区 1920px，正文容器 1920.00px，段落 16px |
| 展开 + fixed 900px | — | 正文容器 900.00px |
| 展开 + percent 75% | — | 正文容器 1440.00px |
| 阅读导航栏开启（1920 视口） | 正文容器 609.88px（65ch 上限生效） | 阅读区扣除 112px 后 1206px，正文容器 1206.02px；导航栏右边界 657.98px，段落左边界 669.98px（净距 12px） |
| 实时调整视口 1280→1920→2560→1280 | 容器始终 609.88px | 678.00 → 1318.02 → 1957.77 → 678.00px |
| 拖动三栏分隔线（阅读区 1318→1390px） | 容器 609.88→609.88px | 容器 1318.02→1389.98px；文章路径与标题不变 |

### 6.5 溢出、媒体与小窗口

- 宽表格探针（强制 table `min-width: 2400px`）：表格宽度 2400px，阅读视口 `scrollWidth = clientWidth = 1390px`，无阅读区横向溢出，无文档横向溢出；表格在自身 `.article-table-scroll` 内滚动。
- 大图（1600×900）缩放到 1318×741.375px，未超过正文容器 1318.02px；小图保持 120×60px 不放大；iframe 宽度 1318.02px，与正文容器一致。
- 长代码行 `pre` 保持 `overflow-x: auto`（实测 `scrollWidth 1833 > clientWidth 1278`，局部滚动）。
- 800×600 小窗口：正文容器 455px，无阅读区/文档横向溢出。
- 390×844 移动端断点：正文容器 390px，无阅读区/文档横向溢出。

## 7. 截图证据

以下截图均位于 `docs/test-evidence/reading-width/`：

- 修改前默认（1920×1080）：`before-default-1920.png`
- 修改后默认 fluid（1920×1080）：`after-fluid-default-1920.png`
- 修改前默认（1280×720）：`before-default-1280.png`；修改后：`after-fluid-default-1280.png`
- 修改前展开模式：`before-expanded-1920.png`；修改后展开：`after-expanded-fluid-1920.png`
- 修改前阅读导航栏：`before-rail-on-1920.png`；修改后：`after-rail-on-fluid-1920.png`
- 修改后 percent 75%：`after-percent-75-1920.png`；fixed 900px：`after-fixed-900-1920.png`
- 修改后 22px 字号：`after-fontsize-22-1920.png`；修改前 22px：`before-fontsize-22-1920.png`
- 修改前设置页：`before-settings-readability.png`；修改后自适应设置页：`after-settings-readability.png`；percent 75% 设置页：`after-settings-percent-75.png`；fixed 900px 设置页：`after-settings-fixed-900.png`
- 小窗口：`after-small-800x600.png`；移动端断点：`after-mobile-390x844.png`
- 原始测量数据：`before-report.json`、`after-report.json`

![修改前 1920×1080](test-evidence/reading-width/before-default-1920.png)

![修改后 1920×1080](test-evidence/reading-width/after-fluid-default-1920.png)

## 8. 用户操作与恢复默认

- 打开 **设置 → 阅读（Reading）→ 阅读宽度（READING WIDTH）**：
  - 选择“自适应”：正文填满可用阅读区域（默认）。
  - 选择“百分比”：显示“宽度比例”滑块（50%–100%），按阅读面板实际可用宽度计算并居中。
  - 选择“固定像素”：显示“最大宽度”滑块（400–2400px），面板更窄时自动收缩并居中。
- 修改立即生效，无需刷新或重新打开文章；模式切换会记住之前的百分比和固定像素值。
- 恢复默认：在设置页“阅读”分组底部点击“重置 / Reset”。该操作会把阅读宽度模式恢复为 fluid、百分比 100、固定像素 900，并把字号/行高等阅读设置恢复默认；不会重置其他设置、账户或缓存。
- 旧配置无需手动处理：首次读取旧 `settings` 或导入仅含旧 `maxWidth` 的备份时，自动迁移到 fluid，旧 `maxWidth` 保留但不再影响布局。

## 9. 未执行项、环境限制与风险

- 浏览器回归使用 **Chrome/Edge headless（CDP）** 与 viewport 仿真；未在真实物理显示器上人工验证窗口最大化、系统 DPI 缩放、浏览器页面缩放和 4K 实机显示。视口 1280×720、1920×1080、2560×1440、800×600、390×844 均为仿真结果。
- 本次未重新打包/启动 Tauri 便携桌面版进行 WebView2 实机验证；Web/PWA 构建已通过，阅读排版逻辑位于共享 React 源码，无桌面专属分支。
- 未连接真实 Miniflux 服务进行同步回归（浏览器回归阻断 `/v1/*` 网络请求，仅使用本地 IndexedDB 测试数据）；未读阅读会话、已读保留与列表查询相关单元测试和性能校验通过，相关源码未修改。
- 新增文案已覆盖 zh-CN / en-US / tr-TR / fr-FR，但仅对英文界面截图人工检查；其他语言仅保证键存在与 fallback 可用。
- 阅读导航栏在面板宽度 ≥700px 时预留左右各 56px；若后续调整导航栏尺寸/定位，需要同步更新该安全区常量。

## 10. 验收对照

| 验收点 | 结果 |
|---|---|
| 默认 fluid 填满可用阅读区域 | 通过（1280/1920/2560 及展开模式实测 100% 利用） |
| 百分比 50/75/100 基于阅读面板实际宽度 | 通过（659 / 988.5 / 1318.02px，W=1318px） |
| 固定 400/900/1600px，窄面板自动收缩 | 通过（400 / 900 / 1318.02px；1280 下 900px 收缩为 678px） |
| 宽度调整不改变计算字号、行高、标题倍率、界面字号 | 通过（浏览器回归 + 单元测试） |
| 22px 字号准确且与 24px 区分 | 通过（22px / 24px） |
| 窗口缩放、拖动分隔线、展开模式、导航栏 | 通过（实时 resize、drag、expanded、rail 实测） |
| 旧配置迁移、持久化、备份恢复 | 通过（单元测试 + 浏览器刷新持久化） |
| 宽表格/代码/图片/iframe 与移动端无全局横向溢出 | 通过（溢出探针 + 小窗口/移动端实测） |
| 不影响未读会话、已读保留、列表性能 | 相关源码未改动；全量 167 项测试与 bench verify 通过 |
