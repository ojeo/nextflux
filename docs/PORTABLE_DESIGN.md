# 便携化设计

## 1. 路径解析

- 便携根目录 = `std::env::current_exe()` 的父目录，不使用当前工作目录；快捷方式、不同工作目录不会改变数据位置。
- 数据目录 = `<EXE目录>/data`。每次启动动态解析，不把 EXE 绝对路径写入持久化配置。
- 首次启动创建：`data/webview`、`data/config`、`data/credentials`、`data/cache`、`data/logs`。
- 启动时写探测文件 `data/.write-test-<pid>`；失败立即显示原生错误并退出，不回退 AppData。`data` 若被同名文件占用也会明确提示。
- debug 构建允许用环境变量 `NEXTFLUX_DEV_DATA_DIR` 重定向数据目录；release 构建忽略该变量，从而保证复制/移动便携目录时数据始终跟随 EXE。
- 中文、空格、不同盘符/工作目录：已用 `F:\...\e2e-suite-...\便携 测试 目录` 复制/移动到 `C:\Users\...\Temp\Nextflux 便携 测试 ...` 并在 `C:\Windows` 工作目录下启动验证；文章缓存、设置、DPAPI 凭据随目录移动可用。

## 2. 单实例与数据解锁

- `data/config/instance.lock` 以 `share_mode(FILE_SHARE_READ)` 独占写入打开（其他进程只读）；文件句柄保存在 `PortableState` 生命周期内，文件内容为持有者 PID。
- 同一数据目录第二次启动：CreateFile 返回共享冲突（OS error 32/33），读取锁文件 PID，定位首实例主窗口（标题 Nextflux，排除原生消息框），最小化则 SW_RESTORE，并通过 AllowSetForegroundWindow/SetForegroundWindow/AttachThreadInput 置前，随后静默退出（exit 0）；不会启动第二个 WebView2 共享 profile。首实例尚在启动阶段时最多重试约 6 秒（60 × 100ms），期间若首实例退出则直接接管锁；仅当窗口始终无法激活时才回退到原生提示（exit 1）。
- 不同目录副本有各自 data 与锁，可并行运行（E2E 验证）。
- 正常关闭：窗口 `CloseRequested` 保存窗口状态并退出；Tauri 默认关闭最后窗口退出应用。退出后 WebView2 子进程退出，`data` 可复制。
- 强制结束/崩溃：系统释放文件锁，但可能残留 `Crashpad` 等 WebView2 临时数据；再次启动 WebView2 自行恢复。

## 3. WebView2 用户数据目录

- 在任何主 WebView 创建前，`WebviewWindowBuilder::data_directory(data/webview)` 指定 profile 目录。实测 WebView2 命令行 `--user-data-dir=<EXE目录>\data\webview\EBWebView`。
- profile 内包含 IndexedDB（文章/订阅源/分类/图标缓存）、LocalStorage（设置、主题、账户元数据）、WebView2 缓存/Crashpad。
- 生产 origin 为 Tauri 2 默认 `http://tauri.localhost`（资源由内置协议提供），标识符固定为 `com.nextflux.desktop`；生产不依赖 localhost 开发服务器。
- 启动时通过 `general_autofill_enabled(false)` 关闭 WebView2 通用自动填充，并在登录/添加账户输入框设置 `autocomplete=off` / `new-password`，避免 WebView2 从用户 Edge 配置自动带入服务器地址或 Token（此问题在自动化测试环境中实际遇到并修复，见测试报告）。
- 未启用 `useHttpsScheme`，避免改变 origin 导致 IndexedDB/LocalStorage 不可达。

## 4. 标准便携版

- 不附带 Runtime；启动时读取注册表 `EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}` 的 `pv`（HKLM WOW6432Node / HKLM / HKCU）判断系统 Evergreen WebView2。
- 启动时移除进程环境中的 `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER`，确保使用系统 Runtime。
- 未检测到系统 Runtime：原生 MessageBox 明确提示“标准便携版依赖系统 WebView2，请使用完整便携版或由管理员安装微软官方 Runtime”，不运行安装程序，随后退出。
- 若系统检测通过但窗口创建仍失败（Runtime 损坏等），捕获 Tauri 构建错误，同样显示原生错误与错误信息。
- 实测系统 WebView2 159.0.4402.78 下运行正常；**无法在保留本机系统的前提下卸载 WebView2 来验证缺失提示**，此场景列入未验证。

## 5. 完整便携版

- 判定：`<EXE目录>/runtime/WebView2` 目录存在即进入 Fixed 模式；要求 `msedgewebview2.exe` 存在，否则原生错误提示重新解压完整包。
- 创建任何 WebView 前设置进程级环境变量 `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER=<EXE目录>/runtime/WebView2`（仅当前进程，不写全局环境变量/注册表）。
- 在 `data/logs/nextflux.log` 记录 runtime=fixed 与 Runtime 路径/版本；`desktop_info` 返回 `runtimeMode=fixed`、`webview2Version=159.0.4402.78`、`runtimeDir`。
- 实测：从最终完整 ZIP 解压到新目录启动，所有 `msedgewebview2.exe` 子进程的 `ExecutablePath` 均位于 `<解压目录>/Nextflux-Portable-Full-x64/runtime/WebView2`，user-data-dir 指向解压目录 `data/webview/EBWebView`；没有系统 Runtime 进程混用。
- 版本与来源：`VERSION.txt`、`runtime/WebView2/VERSION.txt`、`SHA256SUMS.txt` 记录 Runtime 159.0.4402.78 x64、官方 CAB URL 与 SHA-256 `d54077f554cd2c9091184320396a4264dc21507c21c5985b487287ab9840682a`。
- 许可证/授权：`LICENSES/WebView2-NOTICE.txt`、`WebView2-FixedRuntime-LICENSE.txt`、Runtime 内 `159.0.4402.78.manifest` 与 `show_third_party_software_licenses.bat` 随包保留。

### Windows 10 ACL

微软 WebView2 Fixed Version 分发文档要求：Windows 10 上使用 Fixed Version 120+ 的未打包 Win32 应用，需要为 Runtime 目录授予两个 AppContainer SID 读取/执行权限：

```text
icacls <runtime dir> /grant *S-1-15-2-2:(OI)(CI)(RX)
icacls <runtime dir> /grant *S-1-15-2-1:(OI)(CI)(RX)
```

实现位于 `src-tauri/src/runtime_acl.rs`：
- 仅在 Windows 10（当前构建号 < 22000）或显式设置测试用环境变量 `NEXTFLUX_FORCE_RUNTIME_ACL=1` 时执行；
- 仅作用于 `<EXE目录>/runtime/WebView2`，不修改其它目录/全局安全策略；
- 成功后写 `data/config/runtime-acl.marker`（内容为 Runtime 版本），版本变化时重新应用；
- 通过 `SystemRoot\System32\icacls.exe` 的固定参数调用（std::process::Command，无 shell 展开、无用户输入）；
- Windows 11 默认跳过（官方文档说明 Windows 11 不受影响）。

测试机为 Windows 11，使用 `NEXTFLUX_FORCE_RUNTIME_ACL=1` 验证该代码路径：marker 生成，`icacls` 显示 ALL APPLICATION PACKAGES 与 ALL RESTRICTED APPLICATION PACKAGES 的 `(OI)(CI)(RX)` ACE。**Windows 10 真实系统上的 Runtime 启动仍需在 Windows 10 机器验证**。

## 6. 窗口状态与 DPI

- 默认 1440×960，最小 900×600，可调整大小，使用原生标题栏；Windows DPI 感知由 Tauri/WebView2 处理（WebView2 启动参数包含 `--embedded-browser-webview-dpi-awareness=2`）。
- 保存：`window-state.json` 字段 x/y/width/height/maximized（逻辑像素）。关闭时写入；最大化时使用 Win32 `GetWindowPlacement` 的普通位置，避免下次取消最大化得到全屏大小的普通窗口。
- 恢复：读取并校验有限数值/尺寸范围；仅当保存矩形与任一当前显示器可见交集 ≥100×100 时恢复原位置，否则居中到主显示器工作区；若保存 `maximized=true` 则在创建后最大化。
- 诊断：启动参数 `--remote-debugging-port` 仅测试时由环境变量设置；生产不开启。
- 实测窗口从 1120×760 移动到 (160,110) 后关闭，保存 `width=1104,height=721`（去边框/标题栏的内尺寸）与坐标；重启后 `innerWidth/innerHeight` 与保存值一致。
- 高 DPI（125%/150%）缩放视觉与多显示器混合 DPI 迁移未在本机 100% 单显示环境验证。

## 7. 移动、备份、升级

- 移动：先正常退出；整体移动目录即可。测试覆盖同盘中文+空格、F: → C: 临时目录移动、C:\Windows 工作目录启动、离线缓存可访问与重新联网同步。
- 备份：复制 `data/` 即可；退出后才能保证 WebView2 LevelDB 文件一致。`data/credentials` 是 DPAPI 密文，可随目录备份但只在原 Windows 用户/电脑可解密。
- 升级：替换 `Nextflux.exe`（完整版连同 runtime 目录替换）保留 data；测试通过替换 EXE 后重启，文章/新条目/会话保持。
- 跨电脑/用户：DPAPI 解密失败→原生/前端提示重新认证、保留缓存；测试通过篡改 DPAPI 密文模拟，46 篇缓存保留、重新登录后继续可用。
- 公开分发前建议使用发布工具对 data 做备份/校验；本任务未实现 P1 数据备份工具。

## 8. 发布包生成

`scripts/build-portable.ps1` 与 `scripts/build-portable-full.ps1`：
1. 读取工具清单，校验 Node/npm/Rust/MSVC/SDK/7z/dumpbin 版本；
2. 运行 `npm test`（可 -SkipTests）与 `tauri build --no-bundle`；
3. 生成 `LICENSES/THIRD-PARTY-NOTICES.md`（npm + cargo metadata）；
4. 白名单复制：EXE、README.txt、VERSION.txt、LICENSES；完整版另复制 `runtime/WebView2`；
5. 拒绝包含 `data/`、日志、锁、窗口状态、凭据文件的目录；
6. 7-Zip 生成 ZIP（顶层目录 Nextflux-Portable-x64 或 Nextflux-Portable-Full-x64），刷新 SHA256SUMS.txt。

完整版额外步骤：校验 CAB 文件名包含版本/x64、SHA-256、`msedgewebview2.exe` 文件版本与 dumpbin 机器类型 x64；解压到 `.cache/webview2/extract-*`，打包后删除解压临时目录。

