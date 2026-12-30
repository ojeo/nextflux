# 测试报告

- 任务：NF-DESKTOP-001 Nextflux + Tauri 2 Windows 便携版
- 测试日期：2026-12-30（Asia/Shanghai）
- 测试机：Windows 11 IoT 企业版 LTSC 10.0.26100 x64（单显示器，100% DPI，当前用户可写目录）
- 构建环境：Node 24.15.0；npm 11.12.1；rustc/cargo 1.100.0；MSVC 14.44.35207；Windows SDK 10.0.26100.0；7-Zip 25.01；Python 3.10.11
- 实际依赖：Tauri CLI 2.13.1 / `@tauri-apps/api` 2.13.0 / tauri 2.13.1 / wry 0.58.2 / tauri-runtime-wry 2.14.0；Vite 6.4.6；React 19.3.0；Dexie 4.4.6；Axios 1.20.0；DOMPurify 3.5.2；reqwest 0.12.28；系统 WebView2 159.0.4402.78；完整版内置 WebView2 Fixed Version 159.0.4402.78 x64
- 基线提交：`7b9156bab98c9f4de1e2a3bfc479728ef8fe37b9`（feature/windows-portable 分支）

## 1. 基线结果

- `npm ci`：成功，安装 545+ 包；npm audit 报告 20 个漏洞（1 low / 10 moderate / 8 high / 1 critical），为上游基线，未执行 `npm audit fix --force`。
- `npm test`（基线/修改后）：120/120 通过。
- `npm run build`（基线/修改后）：通过，Vite 6.4.6，PWA injectManifest 生成 `dist/sw.js`（修改后 104 个 precache 条目）。
- `npm run build:desktop`：通过，输出 `dist-desktop/`，不生成/不注册 Service Worker。
- Rust 单元测试：`cargo test` 7/7 通过（DPAPI 凭据/AI Key 往返、URL 与账号 ID 校验、原生请求目标限制、UTC 日志时间、窗口几何边界）。

## 2. 自动化 E2E（最终标准便携版 Release EXE）

命令：`node desktop-tests\e2e.mjs`（针对 `F:\Workspace\miniflux_win\release\Nextflux-Portable-x64\Nextflux.exe`）

结果：**17/17 通过**，原始报告：`docs/test-evidence/e2e-report-standard.json`。

| 检查 | 结果 | 证据摘要 |
|---|---|---|
| D03/D06 首次启动登录页与便携数据目录 | 通过 | `data/webview`、`config`、`credentials`、`cache`、`logs` 首次创建；空 profile 无账户、无自动填充值、无凭据文件；Service Worker=0；日志写入 data/logs |
| D18 登录前 localStorage 无明文凭据 | 通过 | localStorage/sessionStorage 无测试 Token/密码 |
| D14 无效 Token 被拒绝且不创建工作区 | 通过 | 返回登录页并显示认证失败，未保存 hasCredentials 账户；Mock 收到 /v1/me |
| D13/D14 Token 登录、子路径与端口、账户元数据不存密文 | 通过 | `http://127.0.0.1:18090/miniflux` 登录成功；账户元数据 token/password 为空，hasCredentials=true，storage 无秘密 |
| D13/D15 同步分页、分类、订阅源与文章缓存 | 通过 | Mock 记录 limit=30 → before_entry_id=16 → limit=200 → changed_after；IndexedDB 缓存 45 篇文章、2 个订阅源、Tech/News 分类 |
| D18 文章 HTML 净化、iframe 与危险协议处理 | 通过 | `window.__nextfluxXss=undefined`；script=0、on* 属性=0、javascript: 链接=0；合法 iframe/图片/style 保留；tauri.localhost iframe 移除；/image.png 与 /embed 请求无认证头 |
| D15 已读/未读与收藏写入 | 通过 | 打开文章后状态 read → 点击切换 unread；收藏 false → true；Mock 收到 PUT /v1/entries |
| D17 外链使用系统浏览器且不离开主 WebView | 通过 | 主 WebView URL 不变；系统浏览器请求 Mock `/opened`，请求无 Miniflux 认证头 |
| D18 AI Key DPAPI 保存且不写入 LocalStorage | 通过 | ai_credential_save 后 ai_credential_load 返回测试 Key；localStorage 无该 Key |
| D19 窗口状态保存、数据解锁与凭据无明文 | 通过 | 移动到 (160,110)、1120×760 后正常关闭；window-state 保存 1104×721；data 可复制；data 目录无 Token/密码/AI Key 明文 |
| D18 日志脱敏 | 通过 | nextflux.log 不含 Token/密码/AI Key，也不含 Authorization/X-Auth-Token 字样 |
| D07/D08/D16 中文空格路径、不同盘符/工作目录、离线缓存可读 | 通过 | 从 F: 复制到 `%TEMP%\Nextflux 便携 测试 ...`，在 C:\Windows 工作目录离线启动；登录状态与 46 篇缓存保留 |
| D19 重启后窗口位置/大小恢复 | 通过 | 重开 innerWidth=1104、innerHeight=721，与保存值一致 |
| D16 恢复网络后原有同步机制同步新文章 | 通过 | 重启 Mock 并新增 Entry 46，点击同步后列表出现 New Entry 46，请求包含 changed_after |
| D11 替换 EXE 升级后缓存与设置保留 | 通过 | 替换为最新 EXE 后重启，Security Test Article 与 New Entry 46 仍存在 |
| D10 同目录单实例互斥、不同副本隔离 | 通过 | 同目录第二实例显示原生“Nextflux 启动失败”提示；另一目录副本正常启动并创建独立 data/webview |
| D09 不可写目录明确提示且不回退 AppData | 通过 | 对 data 目录 icacls 拒绝写后启动，显示原生“Nextflux 启动失败”提示，未创建 data/logs，未创建 `%LOCALAPPDATA%\com.nextflux.desktop` |

说明：E2E 使用 Mock Miniflux 服务（`desktop-tests/mock-miniflux.mjs`）验证 API/分页/写入/缓存/同步逻辑；它不是真实 Miniflux 服务。

## 3. 完整便携版与 WebView2 Fixed Runtime 验证

- 从最终 `Nextflux-Portable-Full_0.1.0_x64.zip` 用 7-Zip 解压到全新临时目录并启动。
- `desktop_info` 返回：`version=0.1.0`、`runtimeMode=fixed`、`webview2Version=159.0.4402.78`、`runtimeDir=<解压目录>\Nextflux-Portable-Full-x64\runtime\WebView2`。
- 7 个 WebView2/Nextflux 相关进程中，所有 `msedgewebview2.exe` 的 `ExecutablePath` 均位于 `<解压目录>\...\runtime\WebView2`，user-data-dir 指向该便携目录 `data/webview/EBWebView`。
- 全新 profile 为空：登录页/空账户/输入框为空/Service Worker=0。
- 运行时文件版本：`msedgewebview2.exe` FileVersion 159.0.4402.78；CAB 解压/7-Zip 校验成功（官方 CAB SHA-256 `d54077f554cd2c9091184320396a4264dc21507c21c5985b487287ab9840682a`）。
- ACL 代码路径用 `NEXTFLUX_FORCE_RUNTIME_ACL=1` 强制验证：生成 `data/config/runtime-acl.marker`（内容 159.0.4402.78）；icacls 显示 ALL APPLICATION PACKAGES 与 ALL RESTRICTED APPLICATION PACKAGES 的 `(OI)(CI)(RX)`。
- 正常关闭后内置 WebView2 进程全部退出，无残留。
- **未验证**：没有系统 WebView2 的干净 Windows 10/11 VM/机器上的启动；Windows 10 真实系统 ACL 生效性（本机 Windows 11 仅强制代码路径验证）；可移动介质/UNC 路径。

## 4. 定向恢复/迁移验证

### DPAPI 凭据损坏/跨用户模拟
- 在带 46 篇 Mock 缓存的便携目录中篡改 `data/credentials/account-*.bin` 的 DPAPI 密文载荷（保留 `NFCRED1\0` 魔数），保留 data/webview 与配置。
- 重启结果：跳转 `/login`；toast 显示“保存的 Miniflux 凭据无法读取（Windows DPAPI 凭据仅绑定原 Windows 用户和电脑）。请重新登录；已缓存的文章和设置会保留。”；账户 hasCredentials=false；IndexedDB 仍有 46 篇文章（含 Security Test Article 与 New Entry 46）。
- 使用 Mock 服务器重新 Token 登录后返回 `/`，列表显示缓存文章与新条目，hasCredentials=true。
- 结论：解密失败提示与缓存保留通过；真实另一台电脑/Windows 用户迁移未验证。

### 旧版 LocalStorage 明文迁移
- 全新 profile 中通过 CDP 注入旧格式 `accounts:v1`（token 明文、无 hasCredentials）与 `settings`（aiApiKey=`sk-legacy-secret`），Page.reload。
- 结果：自动进入 `/` 并同步；`accounts:v1` 中 token/password 消失、hasCredentials=true；LocalStorage 不再含 token/AI Key；`settings.aiApiKey=""`；`ai_credential_load` 返回 `sk-legacy-secret`；原生日志出现 legacy credential migrated。
- 结论：先 DPAPI 校验后移除明文的迁移路径通过（Mock 数据）。

### 打开数据目录
- 通过 CDP 调用 `open_data_directory` 返回 ok，日志记录 `open portable data directory`；随后关闭测试应用并清理。未对 Explorer 窗口做 UI 自动化断言。

## 5. 性能记录（Mock 45 篇文章，标准版，单次采样，非硬门槛）

| 指标 | 数值 | 说明 |
|---|---|---|
| 冷启动（spawn → 登录页可交互） | 1352 ms | 首次创建 data/WebView2 profile；从 Release 标准 EXE |
| 热启动（spawn → 文章列表缓存可交互） | 767 ms | 同目录重启，已登录/缓存存在，离线也可读 |
| 登录 + 首次同步到列表可见（45 篇 Mock） | 500 ms | 含 Token 登录、/v1/me、feeds/categories/entries 分页与渲染；Mock 本机 |
| 进程内存（空闲 10s 后） | 工作集 465 MB / 私有 234.5 MB（7 进程） | Nextflux.exe + 6 个 WebView2 子进程，含 GPU/网络/存储/渲染等 |
| 空闲 CPU（10s 窗口） | 0.16%（单核百分比） | 全部相关进程 TotalProcessorTime 增量 / 采样时长 |
| 标准 ZIP / 目录 | 5.87 MB / 13.5 MB | EXE 13.47 MB |
| 完整 ZIP / 目录 | 431.69 MB / 997.7 MB | 含 WebView2 Fixed Runtime 984.2 MB |
| 列表滚动基准 | 未测量 | 未建立滚动帧率/内存基准；E2E 仅验证列表渲染、打开文章、已读/收藏 |

## 6. 验收项状态

| ID | 状态 | 说明 |
|---|---|---|
| D01 | 通过 | Web 开发服务器（HTTP 200）与生产构建（Vite/PWA）均通过 |
| D02 | 通过 | Tauri dev（Vite 200 + debug EXE + 独立 .desktop-dev-data）与 Release EXE 构建通过 |
| D03 | 通过 | Release 便携目录/ZIP 解压启动，无安装/管理员/Nextflux Web 服务；页面由内置资源加载 |
| D04 | 部分通过 | 标准版确认使用系统 WebView2（系统 Runtime 进程）；**系统缺失 WebView2 的提示未实测**（不能在本机卸载系统 Runtime） |
| D05 | 部分通过 | 完整版确认全部 WebView2 子进程来自内置 runtime 目录；**无系统 WebView2 的干净环境未实测** |
| D06 | 通过 | 首次启动创建 data 各子目录；WebView2 profile/配置/日志/凭据均在便携目录；无 AppData 回退（不可写场景验证） |
| D07 | 通过（本机用户） | F: → C: 临时中文空格路径移动，离线缓存/会话可访问；真正另一台电脑未验证 |
| D08 | 部分通过 | 中文、空格、不同工作目录、不同盘符通过；**快捷方式启动、实际可移动存储介质未验证** |
| D09 | 通过 | data 目录 icacls 拒绝写 → 原生提示、无 AppData 回退；未创建 data/logs |
| D10 | 通过 | 同目录第二实例原生提示；不同目录副本独立运行并创建独立 profile |
| D11 | 通过 | 替换最终 EXE 后缓存/会话保留（模拟升级，版本号同为 0.1.0） |
| D12 | 部分通过 | 模拟 DPAPI 不可解密：提示重新认证、46 篇缓存保留、重新登录后可访问；真实跨电脑/跨 Windows 用户未验证 |
| D13 | 部分通过 | Mock Miniflux 登录、/v1/me、分类、订阅源、分页文章通过；**真实官方 Miniflux 服务未验证**（无独立测试账户/服务） |
| D14 | 部分通过 | HTTP、非默认端口、子路径、无效 Token 通过；明文 HTTP 警告显示；**HTTPS 真实服务器未验证** |
| D15 | 通过（Mock） | 已读/未读、收藏、分页同步、缓存与重载无桌面化回归；真实服务与全部阅读交互（AI、搜索、媒体播放等）未全面回归 |
| D16 | 通过（Mock） | 停止 Mock 后离线启动读取 46 篇缓存；重启 Mock 并点击同步新增 Entry 46；真实断网/公网 Miniflux 未验证 |
| D17 | 部分通过 | 外链交给系统浏览器且主 WebView 不跳转（Mock /opened 请求无认证）；**中文正文/快捷键未专项测试** |
| D18 | 通过 | 无明文持久化、日志脱敏、不可信 HTML 无脚本/事件/危险协议、原生请求不泄漏 Token；详见 E2E 与恢复测试 |
| D19 | 部分通过 | 原生标题栏/关闭退出/窗口状态保存恢复通过；**高 DPI（125%/150%）与多显示器混合 DPI 未验证** |
| D20 | 通过 | ZIP 可解压、SHA256SUMS 全部匹配、包内无 data/运行数据/真实用户数据；完整 ZIP 解压实跑，标准 ZIP 内容/哈希核对 |
| D21 | 未实施 | P1：托盘、后台常驻、原生通知、主题桌面集成未实现；默认关闭即退出 |

## 7. 测试环境事件与处置（必须披露）

在首次自动化测试运行中，测试副本的 WebView2 profile 出现了真实 Miniflux 账户（属于当前机器用户 Edge/WebView2 自动填充带入的数据）。由于测试脚本当时尚未加入隔离断言，测试期间曾向该真实服务发起同步读取，并在 2026-12-30T03:28:53Z、03:32:04Z、03:32:09Z 的日志中记录到 `PUT /v1/entries`（可能改变了少量文章的已读/收藏状态）。

处置：
- 立即停止测试进程，删除全部包含该真实账户 profile/缓存的 `.test-runtime` 与 `%TEMP%\Nextflux 便携 测试*` 目录；未读取或输出真实 Token。
- 在应用层关闭 WebView2 通用自动填充（`general_autofill_enabled(false)`），登录/添加账户表单设置 `autocomplete=off/new-password`。
- E2E 增加启动即断言：profile 无账户、凭据目录为空、登录输入框全部为空；若检测到自动填充/已有账户直接失败。
- 重跑 E2E（最终 17/17 通过）未再出现真实账户或真实服务请求（Mock 日志/凭据哈希核对）。

建议：请该真实 Miniflux 账户用户检查 2026-12-30 11:28–11:32（UTC+8）前后少量文章的已读/收藏状态；本次不继续访问真实服务去“自动修复”，避免二次误操作。

## 8. 未验证/未测试项

- 真实官方 Miniflux 服务/独立测试账户（D13-D16 的真实服务部分）、真实 HTTPS/自签名/证书错误场景（D14）。
- 无系统 WebView2 的干净 VM/机器上的标准版缺失提示与完整版启动（D04/D05）。
- Windows 10 真实 ACL/启动行为；Windows 10 物理机。
- 真实跨 Windows 用户/跨电脑 DPAPI 迁移（仅模拟密文损坏）；真实可移动存储介质、快捷方式启动。
- 高 DPI（125%/150%）、多显示器混合 DPI、显示配置变化。
- 中文正文文章、快捷键、媒体播放/播客搜索在桌面 Release 下的完整回归；AI 摘要已由 Mock 网关验证（见第 11 节），使用真实有效 API Key 的模型回答未验证。
- 列表滚动性能/帧率基准、长时间运行稳定性。
- P1/P2 功能（托盘、后台、通知、自动更新、签名、ARM64、自定义标题栏等）未实施。

## 9. 最终产物与哈希

- `F:\Workspace\miniflux_win\release\Nextflux-Portable-x64\Nextflux.exe`：SHA-256 `c242ae913009f01e0652513528eb6c4cdd570b6b91904d24f3e78c3c6ecbd5c9`
- `F:\Workspace\miniflux_win\release\Nextflux-Portable-Full-x64\Nextflux.exe`：SHA-256 `839f57c852e94052fd08d35e08eaf63416c0f9ffca7aeb03766bfd56a82f6eff`
- `F:\Workspace\miniflux_win\release\Nextflux-Portable_0.1.0_x64.zip`：5,874,030 字节，SHA-256 `6290352d9b1a98b2d19da7ac370a90d1d05a018ad8571d5bafcbc1dce1e5e63c`
- `F:\Workspace\miniflux_win\release\Nextflux-Portable-Full_0.1.0_x64.zip`：431,693,489 字节，SHA-256 `c898e75f34ff4e8d243f64ca933b6686e06ac47e57a3c12009d5a9475e78e926`
- `F:\Workspace\miniflux_win\release\SHA256SUMS.txt`：以上 ZIP 与两个 EXE 的清单，逐项 Get-FileHash 校验全部匹配。

最终状态：P0 范围内本机可验证项均已实际测试；未能实际测试的项目已明确标记为未验证/部分通过；无伪造通过项。

## 10. 未读列表阅读会话与已读保留（NF-READ-001，2026-12-30）

本次需求实现后重新执行了单测、Web 构建、桌面 E2E 与便携打包，完整设计、修改清单与测试报告见 `docs/UNREAD_READING_SESSION.md`。

- 单元测试：`npm test` 134 pass / 0 fail（新增 `test/articles/readingSession.test.js` 14 项）。
- Lint / Web 构建：`npm run lint`、`npm run build` 通过。
- 新增桌面 E2E：`node desktop-tests/e2e-unread-session.mjs` 13/13 pass（报告 `docs/test-evidence/unread-session-report.json`）。
- 原有桌面回归 E2E：`node desktop-tests/e2e.mjs` 17/17 pass（报告 `docs/test-evidence/e2e-report-standard.json`）。
- 本次最终产物（第 9 节哈希已被本次构建取代）：
  - `release/Nextflux-Portable-x64/Nextflux.exe`：13,471,232 字节，SHA-256 `c11238bcce54a95beadc58ee2c8f2947152229413088cfa50c3a657f75c4b2cc`
  - `release/Nextflux-Portable-Full-x64/Nextflux.exe`：同一 SHA-256 `c11238bcce54a95beadc58ee2c8f2947152229413088cfa50c3a657f75c4b2cc`
  - `release/Nextflux-Portable_0.1.0_x64.zip`：5,876,832 字节，SHA-256 `aae24075a3ce1452c575fe11d9f1de2708c97a633aaad91744b5c0fd9568ca2f`
  - `release/Nextflux-Portable-Full_0.1.0_x64.zip`：431,696,291 字节，SHA-256 `f4e860eaa4681e3d8578cfc60b563c57d9172bf3e941b8725b85a56aa2f1cb3c`
  - `release/SHA256SUMS.txt` 已由构建脚本更新并核对。
- 构建脚本需用 PowerShell 7（`pwsh`）执行：脚本为 UTF-8 无 BOM，本机 `powershell.exe`（5.1）会按 ANSI 解码导致解析失败。

## 11. AI 配置 CORS 修复（2026-12-30 下午）

### 问题与根因

- 配置 AI Base URL 为 `http://127.0.0.1:8790/v1`（本机 WorkBuddy 模型网关）时保存报 CORS 错误。
- 实测该网关：不返回任何 `Access-Control-Allow-*` 响应头，且 `OPTIONS /v1/chat/completions` 预检返回 403。旧版桌面端保存前测试（`src/components/Settings/AI.jsx`）与文章总结（`src/api/openai.js`）均由 WebView 直接 `fetch`，在预检阶段被 CORS 拦截（同一 EXE 内复测 WebView `fetch` 得到 `TypeError: Failed to fetch`）。

### 修复内容

- 新增 `src-tauri/src/ai.rs` 与命令 `ai_chat_test`（保存前最小非流式请求）、`ai_chat_stream`（`stream: true`，Tauri Channel 流式回传文本；Rust 增量 UTF-8 解码，避免多字节字符跨分块损坏）。流式总结的 API Key 仅在 Rust 内从 DPAPI 读取；配置测试的候选 Key 仅经 IPC 传入，不落盘、不写日志。
- 新增 `src/desktop/ai.js` 桥接与 `src/lib/aiStream.js`（SSE/完整 JSON 解析、思考标签过滤，保留原有过滤行为并修复跨分块的标签前缀与 JSON 回退）。
- `src/components/Settings/AI.jsx`、`src/api/openai.js` 仅在桌面端切换原生通道；Web 构建保留上游 `fetch`。
- 文档同步：`docs/ARCHITECTURE.md`、`docs/SECURITY.md`、`docs/DEVELOPMENT.md`、`docs/CHANGELOG_DESKTOP.md`、`README-PORTABLE.md`、`packaging/README.txt`。

### 验证结果

- Rust：`cargo check`、`cargo test` 12/12 通过（新增 AI URL/请求体/错误解析/UTF-8 分块 5 项）。
- 前端：`npm test` 142/142 通过（新增 `test/lib/aiStream.test.js` 8 项）；`npm run lint` 通过；`npm run build`（Web/PWA，105 个 precache 条目）通过；`npm run build:desktop` 通过。
- 桌面 E2E：`node desktop-tests/e2e.mjs` **18/18 通过**（新增 D20；报告 `docs/test-evidence/e2e-report-standard.json`，运行日志 `docs/test-evidence/e2e-run-cors-fix.log`）：
  - Mock AI 网关与真实网关同样无 CORS 头且 OPTIONS 返回 403；通过设置 UI 保存 AI 配置（原生测试请求），刷新后从 DPAPI 读取 Key 并完成文章总结流式渲染（思考标签跨块、UTF-8 多字节跨分块）。
  - 断言：网关未收到任何 OPTIONS 或带 WebView Origin 的请求；思考内容未显示；Key 未写入 LocalStorage/日志；错误 Key 的网关 401 消息原样透传。
- 未读会话回归 E2E：`node desktop-tests/e2e-unread-session.mjs` 13/13 通过（报告 `docs/test-evidence/unread-session-report.json`）。
- 真实网关验证（`docs/test-evidence/real-ai-gateway-check.json`）：使用发布 EXE 的隔离副本，`ai_chat_test` 指向 `http://127.0.0.1:8790/v1`（无效占位 Key），返回网关的 `invalid gateway api key ...` 401 业务错误（`reachedGateway=true, corsBlocked=false`）；同一页面内 WebView `fetch` 得到 `TypeError: Failed to fetch`（复现旧 CORS 问题）。
- 说明：重复运行 E2E 过程中，既有的原生提示检查 D10/D09 曾偶发“提示进程未存活”；用与 E2E 相同的 Node 启动方式单独复现 D10/D09 各 4 次全部正常，最终完整 E2E 18/18 通过。该现象与本次 AI 改动无关，疑似长时 E2E 会话的桌面窗口资源/时序环境因素。
- 构建备注：本机提交内存紧张，首次 Vite 桌面构建时 esbuild 因 `runtime: cannot allocate memory` 失败；在 `NODE_OPTIONS=--max-old-space-size=768`、`GOMEMLIMIT=300MiB` 下重试成功（构建脚本需用 PowerShell 7 `pwsh` 执行）。这不是源码问题。

### 本次最终产物（取代第 9、10 节哈希）

- `release/Nextflux-Portable-x64/Nextflux.exe` 与 `release/Nextflux-Portable-Full-x64/Nextflux.exe`：13,651,456 字节，SHA-256 `8bd7724603539dd69987c6c6d844fabc8f1ad876a7fee35da72cf7351de8e9e1`
- `release/Nextflux-Portable_0.1.0_x64.zip`：5,927,998 字节，SHA-256 `39dcf36b7f4ee50b89227ea16a2e45a901e90240840895b6b1caae4df52a20aa`
- `release/Nextflux-Portable-Full_0.1.0_x64.zip`：431,747,458 字节，SHA-256 `1d0fe145d6a9fa3eb01790f5ad07ef11f0aa89f482fe6a9b127ac8dc16939197`
- `release/SHA256SUMS.txt` 已由构建脚本更新，逐项 `Get-FileHash` 校验全部匹配；标准 ZIP 为干净发布包（不含 data）。
- 标准发布目录 `release/Nextflux-Portable-x64/data` 中原有用户运行数据（536 个文件，含账户凭据密文、WebView 缓存、设置）在重建前已备份并在打包后原样还原，未进入 ZIP。
- 用户需注意：修复前 AI 配置保存测试失败，因此旧运行数据中尚未保存 AI API Key；更新后首次使用请在「设置 → AI」重新填写并保存一次 Key。



