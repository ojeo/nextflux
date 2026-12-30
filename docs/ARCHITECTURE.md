# 架构说明

## 1. 总体结构

Nextflux Desktop 是在上游 Nextflux 仓库内增量增加的 Tauri 2 桌面外壳，不创建第二个前端工程。

```text
┌──────────────────────────────────────────────────────────────┐
│ Nextflux.exe (Rust / Tauri 2.13.1 / wry 0.58.2)              │
│                                                              │
│  src-tauri/src/lib.rs        应用入口、窗口、导航守卫、命令  │
│  src-tauri/src/portable.rs   便携路径、独占锁、日志、运行时  │
│  src-tauri/src/credentials.rs DPAPI 凭据、AI Key、校验       │
│  src-tauri/src/http.rs       reqwest 受控传输/登录/取消      │
│  src-tauri/src/ai.rs         AI 原生请求/流式 SSE/连接测试   │
│  src-tauri/src/runtime_acl.rs  Windows 10 Runtime ACL        │
│  src-tauri/src/window_state.rs 窗口几何/最大化状态记忆       │
│                                                              │
│  自定义 IPC 命令（无 shell/fs/http 插件）：                  │
│    desktop_info, open_external_url, open_data_directory      │
│    miniflux_login, miniflux_request, miniflux_cancel         │
│    ai_chat_test, ai_chat_stream                              │
│    credentials_status, credential_import, credential_remove  │
│    ai_credential_save, ai_credential_load                    │
│                                                              │
│  WebView2 (Edge Runtime)                                     │
│    data/webview/EBWebView  ← 显式 data_directory             │
│    生产资源：dist-desktop/ → http://tauri.localhost/         │
└───────────────────────────┬──────────────────────────────────┘
                            │ invoke (tauri:// IPC)
┌───────────────────────────▼──────────────────────────────────┐
│ React 19 + Vite 6 + Nanostores + Dexie (原 Nextflux 业务)    │
│                                                              │
│  src/main.jsx      启动前桌面准备：旧明文凭据迁移 → bootstrap │
│  src/bootstrap.jsx 原 main 渲染；桌面/Web 分支与 PWA 控制     │
│  src/desktop/runtime.js        isDesktopRuntime / invoke       │
│  src/desktop/credentials.js    迁移/校验/会话通知              │
│  src/desktop/http.js           invoke 命令薄封装               │
│  src/desktop/ai.js             AI 连接测试/流式 Channel 桥接   │
│  src/desktop/transport.js      Axios 自定义 adapter            │
│  src/lib/aiStream.js           SSE/JSON 解析与思考内容过滤     │
│  src/desktop/externalLink.js   点击拦截 → 系统浏览器           │
│  src/domain/articles/sanitizeHtml.js  DOMPurify 文章净化       │
│  src/api/client.js             Web 保留 Axios；桌面走 adapter  │
│  src/stores/authStore.js       登录/切换/过期/退出             │
│                                                              │
│  IndexedDB / Dexie（文章、订阅源、分类、图标）               │
│  LocalStorage（设置、主题、账户元数据，无密码/Token）        │
└──────────────────────────────────────────────────────────────┘
```

## 2. 启动流程

1. Rust `run()` 注册 opener 插件（关闭 JS 点击注入）、自定义命令与 `setup`。
2. `setup` 调用 `portable::initialize()`：
   - `std::env::current_exe()` → EXE 所在目录 → `data/`；
   - 创建 `webview/config/credentials/cache/logs` 并执行写入探测；
   - `share_mode(FILE_SHARE_READ)` 打开 `data/config/instance.lock` 实现单目录单实例，并允许重复启动的实例只读锁文件中的 PID；
   - 完整版校验 `runtime/WebView2/msedgewebview2.exe`、读取版本、设置进程级 `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER`、按需应用 Windows 10 ACL；
   - 标准版移除外部同名环境变量并检查系统 WebView2 注册信息；
   - 初始化 `data/logs/nextflux.log`。
3. 读取 `data/config/window-state.json`，根据显示器可见区域决定恢复/居中，创建唯一主窗口并设置 `.data_directory(data/webview)`、`.general_autofill_enabled(false)`、导航与新窗口守卫。
4. 页面加载 `src/main.jsx`。桌面下先动态加载 `src/desktop/credentials.js` 执行 `prepareDesktop()`，再动态加载 `src/bootstrap.jsx` 启动 React。这样凭据/设置的清理发生在 authStore、settingsStore、database 等模块读取 LocalStorage 之前。
5. `bootstrap.jsx` 在桌面模式下安装外链点击拦截、把 DPAPI 读出的 AI Key 仅放入本次会话内存、渲染应用但不挂载 `PwaUpdates`；Web 模式行为保持上游。

## 3. 网络与同步

- 业务层继续调用 `minifluxApi` / `apiClient` 的原有路径、参数、模型、错误处理与分页/增量同步逻辑。
- Web 模式：`apiClient` 使用原 Axios + `getAuthHeaders()`（未改业务语义）。
- 桌面模式：`src/api/client.js` 为 `apiClient` 安装 `desktopAdapter`，请求拦截器只附加 `sessionAccount.id`，不读取/构建认证头。
- `desktopAdapter` 通过 `axios.getUri(config)` 生成完整 URL/查询串，仅向原生层传递 method/url/允许的 headers/body/超时；通过 `AbortSignal` 触发 `miniflux_cancel`。
- Rust `miniflux_request` 按 `accountId` 读取 DPAPI 凭据，校验：
  - 目标必须与凭据中 `server_url` 同源（scheme/host/port）；
  - 路径必须位于配置子路径下的 `/v1`；
  - 方法仅 GET/POST/PUT/DELETE；
  - 请求头仅接受白名单（accept、content-type、cache-control 等）；
  - 重定向仅允许同主机（及 HTTP→HTTPS 升级），最多 5 跳，跨主机停止；
  - 请求体 ≤5MB、响应 ≤50MB、默认超时 120s（上限 180s）；
  - HTTP 客户端默认校验 TLS，不提供关闭校验或自定义代理的接口。
- 登录 `miniflux_login` 先验证 `/v1/me`，成功后把凭据写入 DPAPI 并回读校验，再返回账户 ID；前端仅保存账户元数据。
- AI 配置测试与文章总结在桌面模式由原生命令完成，不再由 WebView `fetch` 直连 AI 服务：
  - `ai_chat_test`：保存配置前发送最小非流式请求（`max_tokens: 1`），验证 Base URL/模型/Key；表单中的候选 Key 仅作为本次测试参数传入，不落盘、不写日志。
  - `ai_chat_stream`：按 OpenAI 兼容格式请求 `{baseUrl}/chat/completions`（`stream: true`）；Key 只从 DPAPI 读取。响应通过 Tauri `Channel` 逐块回传文本（Rust 侧增量 UTF-8 解码，避免多字节字符跨网络分块损坏），前端 `src/lib/aiStream.js` 解析 SSE（兼容直接返回完整 JSON 的服务），并过滤 DeepSeek-R1/QwQ 等模型的思考标签内容。
  - 校验 Base URL（http/https、无内嵌凭据、无 query/fragment）、模型/消息角色/温度/`max_tokens`、请求体 ≤1MB、响应 ≤8MB、连接超时 15s、测试 60s/流式 300s；重定向仅允许同主机或同主机 HTTP→HTTPS 升级（最多 5 跳）；TLS 默认校验；日志不记录 Key、请求正文或完整 URL。
  - Web 构建仍保留上游 WebView `fetch` 实现；桌面端不向 AI 服务发起浏览器请求，因此不依赖服务端 CORS 响应头。
- `getFeedEntries/getEntriesPage` 等分页、`changed_after` 增量同步、同步锁、离线状态与缓存仓库代码未重写，仅在请求出口增加桌面 transport。

## 4. 凭据与账户

- 账户元数据（id、serverUrl、username、authType、userId、databaseName、hasCredentials）在 `accounts:v1`。
- 密码/Token 在 `data/credentials/account-<sha256(accountId)>.bin`，格式：8 字节魔数 `NFCRED1\0` + DPAPI 密文；DPAPI 熵为 accountId 字节；当前用户范围。
- AI API Key 在 `data/credentials/ai-provider.bin`，同样 DPAPI 加密。
- 原生请求由 Rust 读取密文并添加 `X-Auth-Token` 或 Basic Authorization；JS 中不保留 Miniflux 秘密。
- 旧版明文迁移：`accounts:v1` 或 `auth` 中出现 secret 时，先 `credential_import`（原生保存并回读比对），成功后删除明文字段并写 `hasCredentials: true`；校验失败不删除旧值并阻止启动以保证安全。
- 解密失败/凭据缺失：`credentials_status` 返回 unreadable/missing，前端标记 `hasCredentials:false` 并 toast 提示重新认证；不删除 IndexedDB、设置或配置。重新登录后恢复正常。
- 登出/过期：先调用原生删除凭据文件，再更新元数据；元数据写入失败则保持会话可重试。
- AI Key：设置页保存时调用 `ai_credential_save`，`settingsStore` 在桌面模式的 encode 中始终把 `aiApiKey` 写为空串；启动时从原生读入内存。桌面端 AI 请求（测试/总结）均在 Rust 中完成：流式总结从 DPAPI 读取 Key，配置保存前的连接测试才使用表单传入的候选 Key。

## 5. 便携数据、窗口与生命周期

- 数据目录解析仅依赖 `current_exe()`；debug 构建可额外用 `NEXTFLUX_DEV_DATA_DIR` 指定独立开发目录，release 忽略该环境变量。
- 单实例锁为独占写入的文件句柄，进程退出/崩溃由系统释放；第二实例获 ERROR_SHARING_VIOLATION 时读取锁文件中的 PID，找到首实例主窗口（标题 Nextflux，排除原生消息框）并恢复/置前（最小化则 SW_RESTORE），随后静默退出（exit 0）。首实例尚在启动阶段时最多重试约 6 秒；仅当锁被占用且窗口始终无法激活时才显示原生 MessageBox 并退出（exit 1）。
- 窗口：1440×960 默认、最小 900×600、可调整大小、原生标题栏；关闭时保存逻辑位置/大小/最大化；恢复时若保存矩形在当前显示器交集不足 100×100 则回退到主显示器居中。最大化状态保存普通位置（Win32 GetWindowPlacement）。
- 关闭窗口触发 `CloseRequested`：写 window-state 后退出；不拦截关闭、不驻留后台、不创建托盘/服务/开机启动。
- 打开数据目录：`open_data_directory` 仅打开当前 `data_dir`；About 页面提供按钮。

## 6. 安全适配层

- 导航：`on_navigation` 仅允许应用 origin（生产 `tauri.localhost` / `tauri://localhost`，开发 `localhost:5173`）；外部 HTTP(S) 跳转交给系统浏览器后阻止导航。`on_new_window` 不创建新 WebView，外部 HTTP(S) 交给系统浏览器。
- 点击：桌面 capture 监听器拦截跨 origin 的 HTTP(S) 链接，调用 `open_external_url`，阻止默认导航；同源路由与 `download` 链接放行。
- HTML：`sanitizeArticleHtml`（DOMPurify 3.5.2）在解析前净化文章内容与列表预览文本；显式允许 iframe 后逐项校验 src（只允许 HTTP/HTTPS，拒绝 `tauri.localhost`/`asset.localhost`/`ipc.localhost` 及 userinfo）；移除 `srcdoc`；链接强制 target=_blank 且 rel=noopener noreferrer nofollow；图片/媒体 src/srcset 校验；事件属性、脚本、object/embed/form 等禁用。
- CSP：`script-src 'self'`（Tauri 注入资产哈希）；`style-src 'self' 'unsafe-inline'` 且禁用 Tauri style nonce 注入以兼容 Sonner/Framer/React 运行时样式；`style-src-attr 'unsafe-inline'`；`object-src 'none'`、`base-uri 'self'`、`form-action 'none'`；图片/媒体/frame/connect 允许 HTTP(S) 资源以保留 RSS 阅读能力。`freezePrototype` 关闭（上游 Axios/Dexie 等依赖与冻结原型不兼容）。
- 自动填充：`general_autofill_enabled(false)` 与登录/添加账户输入框 `autocomplete=off/new-password`，避免 WebView2 从用户 Edge 配置带入真实服务器地址/Token。
- 日志：只写版本、运行时模式、路径、方法、API path 与状态码；不写查询串、headers、body、用户名、凭据。日志行做 CR/LF 清理与长度截断。

## 7. Web 与桌面共享/差异

| 能力 | Web 模式 | 桌面模式 |
|---|---|---|
| 路由/API/分页/增量同步/缓存 | 保持上游 | 复用，网络经原生 adapter |
| PWA 注册/更新提示 | 保留 | 禁用注册与提示；构建时 PWA disable |
| 凭据 | 上游 LocalStorage（未改） | DPAPI + 原生请求；LocalStorage 无秘密 |
| 文章 HTML 净化 | 应用（共享安全修正） | 应用 |
| 外链 | 浏览器默认行为 | 系统浏览器 + 导航/新窗口守卫 |
| AI 配置测试与文章总结 | 上游 WebView `fetch`（需服务端 CORS 头） | Rust 原生传输（不依赖 CORS）；总结请求的 Key 来自 DPAPI |
| 数据目录 | 浏览器 profile | EXE 同级 data/ |
| 窗口恢复 | 浏览器 | Rust window_state |

## 8. 实际依赖版本

- Tauri CLI 2.13.1、`@tauri-apps/api` 2.13.0、tauri Rust crate 2.13.1、tauri-build 2.8.1、wry 0.58.2、tauri-runtime-wry 2.14.0
- reqwest 0.12.28（native-tls / schannel，gzip/brotli/deflate，json）；tokio 1.55.1；tokio-util 0.7.20；url 2.5.9；sha2 0.10.9；hex 0.4.3；base64 0.22.1；windows-sys 0.61.2；tauri-plugin-opener 2.7.3
- 前端新增：`@tauri-apps/api` ^2.13.0、`@tauri-apps/cli` ^2.13.1、`dompurify` ^3.5.2
- 构建：Vite 6.4.6、React 19.3.0、Dexie 4.4.6、Axios 1.20.0（版本沿用上游锁文件）
- 未引入 Electron、SQLite、额外 UI 框架或新状态管理库；AI 原生通道未新增 Rust crate 或 npm 依赖（复用 reqwest、Tauri Channel、sha2 等已有依赖）。

