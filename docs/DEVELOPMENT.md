# 开发与构建指南

## 1. 工具链约束

本仓库所有编译/构建/打包脚本先读取 `D:\BuildTools\工具清单_最小版.md`，只使用清单里的绝对路径与版本，不依赖 PATH 猜测。`scripts/windows-toolchain.ps1` 会：

- 解析清单表格，取出 node/npm/rustc/cargo/link/dumpbin/git/7z/python；
- 从 §9 读取 vcvars64.bat、期望 MSVC 14.44.35207 与 Windows SDK 10.0.26100.0，并在当前进程执行 vcvars 初始化；
- 从 §6 读取 RUSTUP_HOME/CARGO_HOME/RUSTUP_TOOLCHAIN 并设置 `RUSTC`、`CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER`；
- 将清单中工具目录前置到当前进程 PATH（供 Tauri CLI/Node 子进程查找）；
- 逐个执行 `--version` 校验 Node/npm/rustc/cargo 版本，校验失败立即停止。

脚本不会修改用户环境变量或系统注册表；所有设置仅对当前 PowerShell 进程及其子进程生效。

## 2. 首次准备

```powershell
Set-Location 'F:\Workspace\miniflux_win\nextflux'
# 使用清单中的 npm 绝对路径；下面示例为清单当前路径
& 'C:\Users\Je\scoop\apps\nvm\current\nodejs\nodejs\npm.cmd' ci
```

项目使用 `package-lock.json`（npm 11.12.1）。不要用 pnpm/yarn 重写锁文件。`npm ci` 会报告上游依赖的 20 个漏洞（1 low / 10 moderate / 8 high / 1 critical），本次未执行 `npm audit fix --force`，避免无理由大范围升级依赖。

## 3. 常用命令

```powershell
# 原有 Web 脚本（保持可用）
npm run dev             # Vite 开发服务器（默认 5173）
npm run build           # 输出 dist/，保留 PWA/sw.js
npm test                # 上游 120 项单元测试（node --test）
npm run lint            # ESLint（上游配置）

# 新增桌面脚本
npm run dev:desktop     # vite --mode desktop --port 5173 --strictPort
npm run build:desktop   # 输出 dist-desktop/（PWA 插件禁用）
npm run tauri -- build --no-bundle

# 推荐：通过脚本自动初始化清单工具链 + MSVC + Rust
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\dev-windows.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-portable.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-portable-full.ps1
```

### Tauri 开发模式

`scripts/dev-windows.ps1`：
- 初始化工具链；
- 设置 `NEXTFLUX_DEV_DATA_DIR=<repo>\.desktop-dev-data`（debug 构建专用，release 忽略）；
- 执行 `npm run tauri -- dev`。
该模式启动 Vite `http://localhost:5173` 与 `src-tauri/target/debug/Nextflux.exe`，数据/日志/凭据写入 `.desktop-dev-data`，不污染 release 便携目录。`.desktop-dev-data` 已加入 `.gitignore`。

### Web 开发/构建

- `npm run build` 输出 `dist/`，PWA 仍使用 `vite-plugin-pwa` injectManifest，生成 `dist/sw.js`；Web 模式仍渲染 `PwaUpdates`。
- `npm run build:desktop` 使用 `--mode desktop`：`vite.config.js` 判断 mode，PWA `disable: true`、`injectRegister: null`，输出 `dist-desktop/`，不生成 Service Worker。
- `tauri.conf.json` 的 `beforeDevCommand`/`beforeBuildCommand` 分别调用上述桌面脚本；`frontendDist: ../dist-desktop`，`devUrl: http://localhost:5173`。
- `bundle.active: false`，不生成 NSIS/MSI；图标来自 `public/icon-512x512.png` 经 `tauri icon` 生成（保留 32/128/256/ico 等）。

## 4. 便携版构建脚本

### 标准版

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-portable.ps1 [-SkipTests]
```

流程：初始化工具链 → `npm test`（除非 -SkipTests）→ `npm run tauri -- build --no-bundle` → 生成第三方许可清单 → 组装 `release\Nextflux-Portable-x64`（EXE/README/VERSION/LICENSES）→ 检查无 data/运行数据 → 7-Zip 生成 `release\Nextflux-Portable_<version>_x64.zip` → 更新 `release\SHA256SUMS.txt`。

### 完整版

默认读取 workspace 缓存：`F:\Workspace\miniflux_win\.cache\webview2\Microsoft.WebView2.FixedVersionRuntime.159.0.4402.78.x64.cab`。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-portable-full.ps1 [-SkipTests] [-SkipBuild] [-RuntimeArchive <cab>] [-RuntimeVersion 159.0.4402.78] [-RuntimeSourceUrl <url>]
```

流程：初始化工具链 → 构建（除非 -SkipBuild）→ 生成许可清单 → 校验 CAB 文件名/CAB 文件版本（msedgewebview2.exe FileVersion）/dumpbin x64 → 解压 CAB 到 `.cache\webview2\extract-<guid>` → 组装 `release\Nextflux-Portable-Full-x64`（EXE/README/VERSION/LICENSE + runtime\WebView2）→ 检查干净 → 7-Zip 生成 `release\Nextflux-Portable-Full_<version>_x64.zip` → 更新 `SHA256SUMS.txt` → 删除解压临时目录。

官方 CAB 获取位置：https://developer.microsoft.com/en-us/microsoft-edge/webview2/ 的 Fixed Version 下拉框（版本 159.0.4402.78，架构 x64）。CAB 下载 URL、SHA-256 与许可证说明记录在完整版 `VERSION.txt` 和 `LICENSES`。下载的 CAB 不进入源码 Git，只放在 workspace `.cache/webview2/`。

## 5. 测试

### 前端单元测试

```powershell
npm test
```

当前 142 项通过（含新增 `test/lib/aiStream.test.js` 的 8 项 AI 流解析测试）。`desktop-tests/` 不在 `test/` 下，因此 Node 默认测试发现不会运行 Mock 服务/E2E；这是有意设计。

### 桌面自动化 E2E

`desktop-tests/mock-miniflux.mjs` 是零依赖本地 Mock Miniflux REST API 服务，默认 `http://127.0.0.1:18088/miniflux`（可用 `MOCK_PORT`/`MOCK_BASE` 覆盖），支持：/v1/me、categories、feeds、entries 分页（before_entry_id / changed_after / total）、entries 写入（status/starred）、bookmark、integrations/status、export、import、discover、enclosures 等；还提供恶意 HTML 测试文章、/image.png、/embed、/opened 与 `/__test/*` 控制端点。

```powershell
# 自动创建临时便携目录、启动真实 Release EXE、CDP 驱动 UI，运行全部检查
node desktop-tests\e2e.mjs
# 或指定 EXE
node desktop-tests\e2e.mjs --exe 'F:\Workspace\miniflux_win\release\Nextflux-Portable-x64\Nextflux.exe'
```

E2E 用例：首次启动/数据目录/空 profile 与空自动填充、无效 Token、Token 登录、分页/增量同步缓存、HTML 净化与 iframe、已读/收藏、系统浏览器外链、AI Key DPAPI、AI 配置与文章总结原生通道（Mock 网关无 CORS 头且 OPTIONS 返回 403；校验配置保存、流式总结、思考内容过滤、401 错误透传、Key 不写入 LocalStorage/日志）、窗口状态保存/恢复、日志脱敏、中文空格路径跨盘移动、离线缓存、恢复联网同步、替换 EXE 升级、单实例互斥/多副本隔离、data 目录不可写原生提示。测试报告写入 `.test-runtime/e2e-suite-<ts>/e2e-report.json`；`docs/test-evidence/e2e-report-standard.json` 是最终一次通过的证据副本。

注意：
- E2E 会在登录 UI 中注入测试 Token，并校验 profile 初始无账户、输入框为空；如检测到自动填充/已有账户会直接失败，避免使用真实数据。
- E2E 的外链测试会实际调用系统默认浏览器打开 Mock `/opened` URL（一次），无 Miniflux 凭据。
- E2E 使用临时目录 `.test-runtime/` 与 `%TEMP%\Nextflux 便携 测试 ...`；运行后可整体删除。不要在包含真实 Miniflux 账户/文章的便携目录上运行会修改数据的测试。

### 定向测试

- DPAPI 恢复：复制已有 Mock 账户/缓存目录，篡改 `data/credentials/account-*.bin` 的密文载荷（保留魔数），重启应显示重新认证提示、`hasCredentials=false`、IndexedDB 文章数不变；重新登录后缓存继续可用（已在测试报告记录结果）。
- 旧版明文迁移：在全新 profile 的 LocalStorage 写入 `accounts:v1`（token 明文、hasCredentials 未设置）与 `settings`（aiApiKey 明文），Page.reload 后应自动导入 DPAPI、清除明文、进入已登录状态并同步。
- 完整版 Runtime：从最终完整 ZIP 解压后启动，检查所有 WebView2 子进程 `ExecutablePath` 位于解压目录 `runtime\WebView2`，`desktop_info.runtimeMode=fixed`、版本 159.0.4402.78；`NEXTFLUX_FORCE_RUNTIME_ACL=1` 可验证 ACL 代码路径。

## 6. 常见问题

- **配置本地 AI 网关（如 `http://127.0.0.1:8790/v1`）报 CORS**：用本次修复后的 EXE 重新启动后，桌面端的 AI 配置测试与文章总结走 Rust 原生传输，不依赖网关 CORS 响应头。若仍失败，请查看设置页提示（例如网关返回的 401 密钥错误）与 `data/logs/nextflux.log`；网页版构建仍沿用上游 `fetch`，需要 AI 服务自行允许 CORS。
- **Tauri build 报 WebView2/窗口错误**：确认标准版系统已装 WebView2，或改用完整版；不要删除 data 或关闭 TLS/沙箱。
- **端口 18088/18090/选择端口被占用**：Mock/E2E 端口固定；可用 `MOCK_PORT` 或修改 `desktop-tests/e2e.mjs` 的 `MOCK_PORT`/`CDP_PORT`。不要同时运行两个 `mock-miniflux.mjs` 默认实例。
- **npm test 误跑 Mock/E2E**：桌面测试必须保留在 `desktop-tests/`，不要移动到 `test/` 下。
- **WebView2 自动填充带入真实账户**：已通过 `general_autofill_enabled(false)` + 表单 autocomplete 关闭；如果新增登录输入框，请继续设置 `autocomplete=off`/`new-password`。
- **完整版 ACL**：Windows 10 默认自动按官方文档授予 runtime 目录权限；如被企业策略阻止，应用会给出 icacls 失败信息。不要绕过企业策略。
- **许可**：`LICENSES/THIRD-PARTY-NOTICES.md` 由 `scripts/generate-licenses.mjs` 在每次打包时重新生成；它是元数据清单，不替代完整许可证文本。

