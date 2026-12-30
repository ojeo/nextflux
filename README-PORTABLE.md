# Nextflux Desktop Portable v0.1.0

基于上游 Nextflux（React + Vite）增量改造的 Windows 10/11 x64 免安装 RSS 阅读器桌面版，使用 **Tauri 2 + Rust + Microsoft Edge WebView2**。保留 Nextflux 原有界面、Miniflux REST API 同步、账户管理、阅读交互、IndexedDB/Dexie 本地缓存与 Web 构建能力。

本任务编号 NF-DESKTOP-001，仅实施 Nextflux + Tauri 2 Windows 便携版。**未实施** Miniflux SQLite 兼容（NF-COMPAT-001）与未读列表交互修复（NF-READ-001）。

## 交付物（绝对路径）

- 标准便携目录：`F:\Workspace\miniflux_win\release\Nextflux-Portable-x64\`
- 完整便携目录：`F:\Workspace\miniflux_win\release\Nextflux-Portable-Full-x64\`
- 标准 EXE：`F:\Workspace\miniflux_win\release\Nextflux-Portable-x64\Nextflux.exe`（13,651,456 字节，SHA-256 `8bd7724603539dd69987c6c6d844fabc8f1ad876a7fee35da72cf7351de8e9e1`）
- 完整 EXE：`F:\Workspace\miniflux_win\release\Nextflux-Portable-Full-x64\Nextflux.exe`（13,651,456 字节，相同 SHA-256）
- 标准 ZIP：`F:\Workspace\miniflux_win\release\Nextflux-Portable_0.1.0_x64.zip`（5,927,998 字节，SHA-256 `39dcf36b7f4ee50b89227ea16a2e45a901e90240840895b6b1caae4df52a20aa`）
- 完整 ZIP：`F:\Workspace\miniflux_win\release\Nextflux-Portable-Full_0.1.0_x64.zip`（431,747,458 字节，SHA-256 `1d0fe145d6a9fa3eb01790f5ad07ef11f0aa89f482fe6a9b127ac8dc16939197`）
- 说明：标准发布目录 `release\Nextflux-Portable-x64\data` 是使用者本地运行数据（账户、缓存、设置），已保留；不包含在任何 ZIP 中。
- 哈希清单：`F:\Workspace\miniflux_win\release\SHA256SUMS.txt`
- 测试证据：`nextflux/docs/test-evidence/e2e-report-standard.json`

完整性校验：

```powershell
Get-FileHash 'F:\Workspace\miniflux_win\release\Nextflux-Portable_0.1.0_x64.zip' -Algorithm SHA256
Get-FileHash 'F:\Workspace\miniflux_win\release\Nextflux-Portable-Full_0.1.0_x64.zip' -Algorithm SHA256
```

## 快速启动

1. 将对应 ZIP 解压到一个当前用户可写的普通目录（不要放在 Program Files、只读介质或受 Enterprise 策略保护的目录）。
2. 双击 `Nextflux.exe` 启动。没有安装程序、没有管理员权限要求、没有 Node.js/Docker/Caddy/Nginx 常驻服务。
3. 在登录页填写 Miniflux 服务器地址（支持 HTTP/HTTPS、域名、端口、子路径），选择用户名/密码或 API Token 登录。
4. 首次启动在 EXE 同级创建 `data\webview`、`data\config`、`data\credentials`、`data\cache`、`data\logs`。数据路径始终由 `current_exe()` 解析，不受当前工作目录影响，不会静默回退到 AppData。
5. 配置 AI 总结：进入「设置 → AI」，填写 API Key、Base URL（例如本地网关 `http://127.0.0.1:8790/v1`）、模型与提示词后保存。桌面端的保存前连接测试与文章总结由 Rust 原生 HTTP 发送，不经过 WebView，因此不需要 AI 网关提供 CORS 响应头（即使网关拒绝 OPTIONS 预检也能正常使用）。

两个变体使用同一个 EXE，区别仅在于是否随包提供 `runtime\WebView2\`（见下）。

### 标准便携版

使用系统已安装的 Evergreen Microsoft Edge WebView2 Runtime。启动前检查系统 WebView2 注册信息；缺失时显示原生错误提示并引导使用完整便携版，不自动运行任何安装程序。

### 完整便携版

随 ZIP 附带微软官方 x64 **WebView2 Fixed Version Runtime 159.0.4402.78**，位于 `runtime\WebView2\`。启动时在创建主 WebView 之前设置进程级 `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER`（不修改全局环境变量或注册表）。已通过进程路径实测确认所有 WebView2 子进程均从该内置目录启动。

完整版 ZIP / CAB 来源与 SHA-256 见完整版 `VERSION.txt`。Windows 10 上按微软文档对 `runtime\WebView2` 应用限定目录内的 AppContainer SID RX 授权（Windows 11 不需要）；该 Windows 10 实际路径未能在 Windows 10 机器上复测（见测试报告）。

## 数据目录与便携性

```text
Nextflux-Portable/
├── Nextflux.exe
├── data/                 # 首次启动自动创建，不随 ZIP 发布
│   ├── webview/          # IndexedDB、LocalStorage、WebView2 profile
│   ├── config/           # window-state.json、instance.lock、runtime-acl.marker
│   ├── credentials/      # Windows DPAPI 加密的 Miniflux 凭据 / AI API Key
│   ├── cache/            # 预留缓存目录
│   └── logs/             # 脱敏 nextflux.log（>1MB 轮转为 nextflux.log.1）
├── README.txt
├── VERSION.txt
├── LICENSES/
└── runtime/WebView2/     # 仅完整便携版
```

- 同一便携目录使用独占文件锁 `data\config\instance.lock` 实现单实例互斥；已打开时重复启动会直接激活已打开的窗口（最小化则还原并置前）并静默退出，不再弹出错误提示。不同目录副本各自使用独立数据目录，可并行运行。
- 默认关闭窗口即退出；退出后 WebView2 进程释放 `data\webview` 文件，可整体复制/备份/移动。
- **移动**：先完全退出，再移动整个文件夹（支持中文、空格、不同盘符、不同工作目录）。同一 Windows 用户下缓存、设置和 DPAPI 凭据随 data 保留。
- **升级**：先退出并备份 data；用新版 `Nextflux.exe` 替换旧 EXE（完整版同时替换 `runtime\WebView2`），不要删除 data。
- **跨电脑/用户**：DPAPI 凭据绑定原 Windows 用户和电脑，复制后需要重新登录；文章缓存和配置仍保留，不会因解密失败被删除。
- **卸载**：删除整个便携目录。程序不写注册表、不创建服务/计划任务/文件关联、不注册开机启动。

## 凭据与安全

- Miniflux 密码/API Token 与可选的 AI API Key 通过 Windows DPAPI（当前用户范围）加密存入 `data\credentials\`，不写入 LocalStorage、IndexedDB、日志或构建产物。
- 前端不再持有或持久化 Miniflux Token。Rust 原生 HTTP 层按账户 ID 读取 DPAPI 凭据并自动添加认证头；外部图片/iframe/外链请求不携带 Miniflux 凭据。
- AI 配置测试与文章总结通过 `ai_chat_test` / `ai_chat_stream` 原生命令发送：总结请求的 API Key 只在 Rust 内从 DPAPI 读取；保存配置前的连接测试才使用表单里的候选 Key（仅经 IPC 传入，不落盘、不写日志）。AI 网关无需 CORS 头；网页版（Web 构建）仍沿用上游 `fetch`。
- 旧版 LocalStorage 明文凭据与 AI Key 在桌面启动、任何应用模块加载之前迁移：先写入 DPAPI 并回读校验，成功后才移除明文；解密失败时保留缓存并提示重新登录。
- 原生请求仅允许当前账户配置服务器的同源 `/v1` API、GET/POST/PUT/DELETE、限定请求头、同主机重定向（禁止跨主机）、TLS 校验开启、超时与取消生效、请求/响应体大小受限。
- 文章 HTML 经 DOMPurify 净化，去除 script、事件属性、危险协议、危险 iframe/srcdoc、object/embed/form 等；保留合法 HTTP(S) 图片、媒体与视频 iframe。
- CSP 严格限制 script-src（使用 Tauri 注入的资产哈希），禁止 object/base/form-action 等；仅保留 core:default capability；未引入 shell/fs/http 插件。
- 外部 HTTP(S) 链接由系统默认浏览器打开；禁用 WebView2 通用自动填充（避免从用户 Edge 配置带入服务器地址/Token）与登录表单自动填充。
- 桌面模式禁用 PWA/Service Worker 注册与 Web 更新提示；Web 模式 PWA 行为保持不变。
- 文章缓存默认不加密；日志仅记录版本/路径/API 路径与状态码，不记录凭据、请求体或完整查询串。

## 开发与构建（本机）

所有构建脚本先读取 `D:\BuildTools\工具清单_最小版.md`，仅使用清单指定的绝对路径/版本，并在当前会话初始化 MSVC x64 与 Rust 1.100.0 环境。

```powershell
Set-Location 'F:\Workspace\miniflux_win\nextflux'

# 原 Web 能力
npm ci
npm test
npm run build
npm run dev

# GitHub Pages 子路径构建（示例仓库名 nextflux；详见 docs/GITHUB_PAGES.md）
npm run build:pages -- /nextflux/

# 桌面开发（独立数据目录 .desktop-dev-data，debug 构建）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\dev-windows.ps1

# 标准便携版构建/打包
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-portable.ps1

# 完整便携版构建/打包（默认从 .cache\webview2\ 读取官方 CAB）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-portable-full.ps1
```

实测环境：Windows 11 IoT 企业版 LTSC 10.0.26100 x64；Node 24.15.0；npm 11.12.1；rustc/cargo 1.100.0；MSVC 14.44.35207；Windows SDK 10.0.26100.0；系统 WebView2 159.0.4402.78；Tauri 2.13.1；Vite 6.4.6；7-Zip 25.01。

## 测试状态摘要

- 上游/新增前端单元测试：`npm test` 142/142 通过（含新增 `test/lib/aiStream.test.js` 8 项）。
- Rust 单元测试：`cargo test` 12/12 通过（含新增 AI URL/请求体/错误解析/UTF-8 分块 5 项）。
- Web 生产构建：`npm run build` 通过（Vite 6.4.6 + PWA，105 个 precache 条目）；`npm run build:desktop` 通过；ESLint 通过。
- 桌面自动化 E2E（`desktop-tests/e2e.mjs`，真实 Release EXE + 本地 Mock Miniflux + 无 CORS 的 Mock AI 网关）：18/18 通过，覆盖首次启动、登录、分页同步、缓存、HTML 安全、已读/收藏、外链、AI 配置与文章总结原生通道（D20）、离线、移动、窗口恢复、升级、单实例、不可写目录等。
- 未读列表阅读会话回归 E2E（`desktop-tests/e2e-unread-session.mjs`）：13/13 通过。
- AI CORS 修复实测：对真实本地网关 `http://127.0.0.1:8790/v1` 使用发布 EXE 验证，原生 `ai_chat_test` 到达网关并返回其 401 业务错误（无 CORS 错误）；同一页面内 WebView `fetch` 仍复现 `TypeError: Failed to fetch`。证据：`docs/test-evidence/real-ai-gateway-check.json`。
- 完整便携版：从最终完整 ZIP 解压启动，确认 WebView2 子进程从内置 `runtime\WebView2` 启动、`desktop_info` 返回 `fixed / 159.0.4402.78`；ACL 强制测试通过。
- DPAPI 凭据损坏恢复与旧版 LocalStorage 明文自动迁移：定向 CDP 测试通过。
- 真实 AI 模型流式回答（有效 API Key）未验证：本机网关缺少有效 Key，验证覆盖了原生请求到达网关、401 业务错误透传与 Mock 网关的完整流式总结；桌面端播客搜索仍由 WebView 直接 fetch，可能受 CORS 限制。
- 真实 Miniflux 服务端、HTTPS 真机、Windows 10 物理机、无系统 WebView2 的干净 VM/机器、可移动介质、高 DPI 缩放与真实跨电脑迁移：**未验证**，详见 `docs/TEST_REPORT.md`。

## 文档

- [架构](docs/ARCHITECTURE.md)
- [便携化设计](docs/PORTABLE_DESIGN.md)
- [开发与构建](docs/DEVELOPMENT.md)
- [安全设计](docs/SECURITY.md)
- [测试报告](docs/TEST_REPORT.md)
- [桌面版变更记录](docs/CHANGELOG_DESKTOP.md)
- [GitHub Pages 部署](docs/GITHUB_PAGES.md)

## 许可与分发注意

上游 `electh/nextflux` 仓库没有 LICENSE 文件，README 仅有非正式许可声明，原文见 `LICENSES/Nextflux-UPSTREAM.md`。公开分发前请确认上游授权。第三方 npm/Rust 依赖清单见 `LICENSES/THIRD-PARTY-NOTICES.md`。WebView2 Runtime 归 Microsoft 及其许可方所有，详见 `LICENSES/WebView2-NOTICE.txt`。

本次交付未配置代码签名、便携版 CI 自动构建、ARM64、安装程序或自动更新；这些不在 P0 范围。Web 版已提供 GitHub Pages 自动发布流程（仅构建静态站点，不产出桌面 EXE）。
