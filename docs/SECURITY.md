# 安全设计说明

## 1. 范围与资产

保护资产：Miniflux 密码/API Token、可选的 AI Provider API Key、本地文章与账户元数据、用户指定的服务器地址、应用自身完整性。

不在本任务范围：改变 Miniflux 服务端认证机制、实现 SQLite 兼容、修复未读列表交互、代码签名/更新签名、企业策略管理。

## 2. 凭据保护（P0）

### 2.1 持久化分离

- 账户元数据（serverUrl、username、authType、userId、id、databaseName、hasCredentials）保存在 `accounts:v1`。
- 密码/API Token 只以 DPAPI 当前用户范围密文保存在 `data/credentials/account-<sha256(accountId)>.bin`；AI Key 保存在 `data/credentials/ai-provider.bin`。
- 文件格式：8 字节魔数 `NFCRED1\0` + `CryptProtectData` 输出；熵分别使用 accountId 字节 / 固定 AI provider 标识。只使用 `CRYPTPROTECT_UI_FORBIDDEN`，不修改系统安全策略。
- LocalStorage/IndexedDB/日志/构建产物中不写入 Miniflux 密码或 Token；`settingsStore` 在桌面模式 encode 时强制 `aiApiKey=""`。
- 原生请求层自己读取密文并添加 `X-Auth-Token` 或 Basic Authorization；JS 传输层明确丢弃 authorization/x-auth-token/cookie 头，不构建认证头。AI 原生请求层从 DPAPI 读取 AI Key 并添加 Bearer 头；JS 仅在保存配置前的连接测试中临时传入表单里的候选 Key（不落盘、不写日志）。

### 2.2 旧明文迁移

- 入口：`src/desktop/credentials.js::prepareDesktop()` 在 `src/main.jsx` 中先于任何 authStore/database/settings 模块加载执行。
- 对旧 `auth` LocalStorage 使用上游 `migrateLegacyAuth` 生成账户；对 `accounts:v1` 中带 `password`/`token` 的账户调用原生 `credential_import`；原生保存后立即 `load_credential` 解密比对，一致才返回成功。
- 全部账户迁移成功后才写回去除明文字段、设置 `hasCredentials:true` 的元数据并删除旧 `auth`；若导入/校验失败则保留原明文并阻止启动（fatal 错误界面），不静默丢弃凭据。
- AI Key 旧明文在 `settings` 中时，先调用 `ai_credential_save`（保存后回读校验），成功后把 `settings.aiApiKey` 置空并回写；随后从原生读取并仅在内存中供本次会话使用。
- 已通过定向测试：注入旧版明文 Token 与 AI Key 后重载，LocalStorage 明文消失、DPAPI 可读、自动登录并同步。

### 2.3 解密失败/跨电脑迁移

- `credentials_status` 对每个账户返回 ok/missing/unreadable；unreadable 不删除凭据文件、不删除缓存/配置。
- `prepareDesktop` 将对应账户 `hasCredentials` 置为 false，并在会话中排队 toast：保存的 Miniflux 凭据无法读取（Windows DPAPI 绑定原用户/电脑），请重新登录；缓存保留。
- 401 或凭据不可用错误经 Axios interceptor → `expireSession()`：重新认证提示、删除原生凭据、清除元数据凭据标志、保留账户/缓存/配置并跳转登录。
- 重新登录成功后新凭据覆盖，IndexedDB 原缓存继续可用（定向测试保留 46 篇文章并验证 New Entry 46 仍在）。
- DPAPI 跨电脑/ Windows 用户不可解密属于预期行为，不作为便携化失败；P1 主密码迁移未实现。

## 3. 原生网络层

代码：`src-tauri/src/http.rs`、`src/desktop/transport.js`。

- Miniflux 原生网络仅暴露 3 个命令：`miniflux_login`、`miniflux_request`、`miniflux_cancel`；AI 原生网络仅暴露 2 个命令：`ai_chat_test`、`ai_chat_stream`；不启用 Tauri HTTP 插件、不提供通用代理命令。
- 登录：校验 URL 为 http/https、无内嵌用户信息、无 query/fragment；限制认证类型 basic/token；请求超时 30s；仅成功后保存 DPAPI 凭据。
- 请求：
  - 根据 `accountId` 从 DPAPI 读取 `server_url`，不使用 JS 传入的服务器地址；
  - 目标 URL 必须与凭据服务器同源；路径必须是该服务器路径下的 `/v1`；拒绝 userinfo 与 fragment；
  - 仅 GET/POST/PUT/DELETE；
  - 仅转发白名单请求头（accept、accept-language、cache-control、content-type、if-modified-since、if-none-match），强制丢弃 authorization/x-auth-token/cookie；
  - 重定向策略：同源或同主机 HTTP→HTTPS 升级最多 5 次；其他跨主机停止，不转发认证；
  - 请求体 ≤5MB、响应体 ≤50MB、超时默认 120s（允许 1s–180s）；
  - TLS 使用 reqwest native-tls/schannel 默认校验，不提供禁用校验开关；不配置自定义代理；
  - 取消：JS `AbortSignal` 调用 `miniflux_cancel`，Rust 通过 `CancellationToken` + `tokio::select!` 终止等待并移除注册表；
  - 响应仅返回状态、状态文本、非 set-cookie 响应头、文本 body 与最终 URL；
  - 日志只记录方法、path 与状态码，不记录查询串/请求头/请求体。
- 超时、连接失败、太大响应等映射为明确 AxiosError/网络错误，保留 401 过期会话逻辑；不会盲目重试非幂等写请求。

### 3.1 AI 原生网络层

代码：`src-tauri/src/ai.rs`、`src/desktop/ai.js`、`src/lib/aiStream.js`。

- `ai_chat_test`：AI 设置保存前的最小非流式请求（`max_tokens: 1`），候选 Key 由表单参数传入（不落盘、不写日志）；测试成功后前端才调用 `ai_credential_save` 并更新设置。
- `ai_chat_stream`：文章总结以 `stream: true` 请求 `{aiBaseUrl}/chat/completions`，Key 只从 DPAPI 读取，不接受 JS 传入 Key；响应通过 Tauri `Channel` 流式回传原始文本片段，前端解析 SSE/完整 JSON 并过滤思考标签。
- 目标 URL 由 Base URL 追加 `/chat/completions` 得到（与上游配置语义一致）：要求 http/https、host 存在、无 userinfo、无 query/fragment，长度 ≤4096 字节。
- 校验 model（非空且 ≤256 字节）、消息数量 1–16、角色仅 system/user/assistant、消息内容非空、`max_tokens` 1–32768、`temperature` 0–2（且须为有限数）；请求体 ≤1MB；响应 ≤8MB。
- 重定向：同源或同主机 HTTP→HTTPS 升级最多 5 次，其他一律停止（不向其他主机转发 API Key）；TLS 使用 reqwest native-tls/schannel 默认校验，不提供关闭校验或自定义代理。
- 超时：连接 15s；测试默认 60s、流式默认 300s（调用方可覆盖为 5s–600s 内的值）。当前没有显式的 AI 取消命令；页面退出导致 Channel 写入失败时命令返回错误并停止读取。
- 日志只记录连接测试成功/流开始与 HTTP 状态码，不记录 Key、Authorization、Base URL、请求正文或响应正文。
- 桌面端不再由 WebView 直连 AI 服务，因此 AI 网关无需提供任何 CORS 响应头（例如本地网关可直接拒绝 OPTIONS 预检）；网页版（Web 构建）仍沿用上游 `fetch` 行为。

## 4. WebView/内容安全

### 4.1 Tauri 权限与 CSP

- `src-tauri/capabilities/default.json` 仅授予 `core:default`，窗口限定 main；未使用 shell/fs/http/dialog 等插件权限。opener 插件仅由 Rust 命令 `open_external_url`/`open_data_directory` 通过 `OpenerExt` 使用，JS 侧点击自动打开功能关闭。
- CSP：
  - `default-src 'self'`；
  - `script-src 'self'`（Tauri 为打包资产注入 SHA-256 哈希；Theme 内联启动脚本也由资产哈希放行）；
  - `style-src 'self' 'unsafe-inline'` 且 `dangerousDisableAssetCspModification: ["style-src"]`，以兼容运行期注入样式的 Sonner/Framer/React；`style-src-attr 'unsafe-inline'`；
  - `img-src 'self' data: blob: http: https:`、`media-src 'self' blob: data: http: https:`、`frame-src http: https:`、`font-src` 允许 HTTP(S) 资源以保留 RSS 媒体/字体；
  - `object-src 'none'`、`base-uri 'self'`、`form-action 'none'`、`frame-ancestors 'none'`；
  - `connect-src 'self' ipc: http://ipc.localhost http: https:` 以保留原 WebView 直连媒体/播客搜索等功能与 Tauri IPC（AI 配置测试与文章总结已改走原生通道，不依赖 `connect-src`）。
- `freezePrototype` 关闭：Tauri 默认开启会与上游 Axios/Dexie 等依赖冲突导致无法启动；这是向上游兼容的明确取舍，安全边界由 CSP、HTML 净化、无远程页面与最小权限承担。

### 4.2 导航/外链

- `on_navigation` 仅允许应用自身 origin：生产 `tauri.localhost`（http/https）与 `tauri://localhost`；debug 允许 `localhost:5173`/`127.0.0.1:5173`。
- 其他 HTTP(S) 顶层导航：先交给系统默认浏览器，再返回 false 阻止主 WebView 加载；其他协议直接阻止。
- `on_new_window`：不创建新 WebView；外部 HTTP(S) 交给系统浏览器，返回 Deny。
- 前端 capture click 监听器：对跨 origin HTTP(S) 链接调用 `open_external_url` 并 preventDefault/stopPropagation；同源路由与 `download`（设置/OPML 导出 blob）放行；非 http/https 链接阻止。
- `open_external_url` 再次校验 http/https、host、无 userinfo；日志只记 host；`open_data_directory` 只打开当前便携 data 目录。
- 系统浏览器打开的 URL 不携带任何 Miniflux 凭据（Rust 日志/测试 Mock 已确认非 /v1 请求无 auth header）。

### 4.3 HTML 净化

代码：`src/domain/articles/sanitizeHtml.js`，在 `ArticleContent.jsx` 解析前调用，并在 `utils.js::extractFirstImage`/`cleanTitle`/`extractTextFromHtml` 中用于文章列表预览/标题。

- DOMPurify 3.5.2；`ADD_TAGS: ["iframe"]`（DOMPurify 3 默认不含 iframe，保留上游视频嵌入能力）；
- `FORBID_TAGS`：script/noscript/object/embed/link/meta/base/form/input/button/textarea/select/option/template/dialog/frame/frameset/applet；
- `FORBID_ATTR`：srcdoc/formaction/action/background/ping；`FORBID_CONTENTS`：script/noscript/style/template；`ALLOW_DATA_ATTR:false`；
- hook 逐节点：额外清除所有 on* 属性；链接 href 仅允许绝对 http/https 或页内 #，否则移除；外链强制 target=_blank + rel=noopener noreferrer nofollow；
- img/source/video/audio/track：校验 src/poster/srcset；仅 img 允许 data:image/(png|jpeg|gif|webp|avif|bmp)；拒绝 file:/javascript:/tauri:/blob: 等；
- iframe：仅允许绝对 http/https 且非 tauri.localhost/asset.localhost/ipc.localhost、无 userinfo；非法 src 移除（组件不渲染）；移除 srcdoc；设置 referrerpolicy；
- 测试 Mock 文章中的 script、onerror、javascript: 链接、tauri.localhost iframe 均被移除；合法图片、iframe、style 保留；`window.__nextfluxXss` 保持 undefined；列表预览不包含脚本文本。

### 4.4 自动填充与 PWA

- `general_autofill_enabled(false)` 关闭 WebView2 通用自动填充；登录/添加账户表单设置 `autocomplete=off/new-password`。原因：测试发现 WebView2 新 profile 的 Web Data 会带入用户 Edge 配置中的服务器地址/Token，可能误提交真实账户；关闭后全新 profile 输入框为空且无账户。
- 桌面模式不挂载 `PwaUpdates`，Vite 桌面构建 PWA disable；实测 `navigator.serviceWorker.getRegistrations()` 为 0；不显示 Web 更新提示。Web 构建/运行保持原 PWA 逻辑。
- 未注册任何开机启动、服务、计划任务、文件关联、自定义 URL 协议。

## 5. 日志与错误

- 日志文件 `data/logs/nextflux.log`，启动时若 >1MB 轮转到 `nextflux.log.1`。
- 仅记录启动版本/运行时/数据路径、窗口创建/状态保存、登录成功（不记用户名/服务器 URL）、原生请求方法/path/状态码、外链 host、凭据保存/删除事件。
- 不记录密码、Token、AI Key、Authorization/X-Auth-Token、请求体、查询串、完整 URL；日志行去除 CR/LF、截断 4000 字符，防日志注入。
- 前端错误 toast 可能显示 Miniflux 返回的 error_message；不写日志。

## 6. 已知限制与风险

- **上游依赖漏洞**：`npm ci` 基线报告 20 个漏洞（1 low、10 moderate、8 high、1 critical）；未运行 `npm audit fix --force`。发布前建议审计并做兼容升级。
- **上游许可不明**：仓库无 LICENSE，公开分发前必须确认授权。详见 `LICENSES/Nextflux-UPSTREAM.md`。
- **文章缓存未加密**：data/webview 中的文章/索引可按文件读取；README 已说明。
- **播客搜索仍由 WebView 直接 fetch**（保留上游实现）：播客搜索接口可能受 CORS 限制。AI 配置测试与文章总结在桌面版已改走 Rust 原生传输，不再依赖服务端 CORS；AI Key 持久化受 DPAPI 保护，总结请求只在 Rust 内读取，连接测试时的候选 Key 仅经 IPC 传表单测试值。Miniflux 凭据不会发送到这些第三方地址。
- **无代码签名**：Windows SmartScreen 可能提示未知发布者；未实现签名/更新校验。
- **完整版 Runtime 安全更新需随应用维护**：Fixed Version 不会自动更新；需定期替换 runtime\WebView2 并更新版本/SHA/许可。
- **CSP 放宽项**：`style-src` 允许 unsafe-inline 且禁止 Tauri style nonce 注入（运行时样式兼容）；`connect-src`/`img-src`/`frame-src` 允许 HTTP(S) 以保留 RSS 阅读；DOM 净化与主 WebView 导航守卫是主要缓解。
- **本机无法验证**：Windows 10 真实 ACL 生效与 WebView2 启动、无系统 WebView2 的干净机器/VM、真实 HTTPS Miniflux 服务、可移动介质、高 DPI/多显示器、跨电脑真实用户迁移。
- **测试环境事件**：自动化测试早期因 WebView2 Edge 自动填充带入真实账户，曾对真实 Miniflux 服务发起同步/少量 PUT；测试 profile 已删除，现已关闭自动填充并加入空 profile 断言，详见 `docs/TEST_REPORT.md` 的事故记录。

