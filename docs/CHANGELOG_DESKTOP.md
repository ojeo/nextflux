# Nextflux 桌面便携版变更记录

## 0.1.0（2026-12-30）

基线：上游 `electh/nextflux` 提交 `7b9156bab98c9f4de1e2a3bfc479728ef8fe37b9`（main）。

### 新增

- `src-tauri/`：Tauri 2.13.1 + Rust 1.100 桌面壳；主窗口在 Rust setup 中创建，配置数据目录、单实例锁、窗口状态、导航/新窗口守卫、opener 受限命令、DPAPI 凭据、受控 reqwest 传输、Windows 10 Runtime ACL 处理。
- `src-tauri/src/ai.rs`、`src/desktop/ai.js`、`src/lib/aiStream.js`：AI 配置测试（`ai_chat_test`）与文章总结（`ai_chat_stream`）的 Rust 原生传输；Tauri Channel 流式回传，SSE/完整 JSON 解析与思考标签过滤。AI 网关无需提供 CORS 响应头。
- `src/desktop/`：runtime 检测/invoke、credential 迁移/校验/会话通知、Axios desktop adapter、外链点击拦截。
- `src/bootstrap.jsx` 与新的 `src/main.jsx`：桌面准备在应用模块加载前执行；桌面不挂载 PWA 更新组件。
- `src/domain/articles/sanitizeHtml.js`：DOMPurify 3.5.2 文章 HTML 净化；在 ArticleContent 与文章列表预览/标题处理中调用。
- `scripts/`：清单驱动的 windows 工具链初始化、标准/完整便携版构建与 ZIP/SHA256 脚本、dev 脚本、第三方许可生成器。
- `desktop-tests/`：零依赖 Mock Miniflux 服务、模拟无 CORS 的 Mock AI 网关（OPTIONS 直接 403）与真实 Release EXE 的 CDP 自动化 E2E（18 项检查，含 D20 AI 原生通道回归）。
- `packaging/README.txt`、`LICENSES/`、`README-PORTABLE.md` 与 `docs/` 文档、测试证据。
- 桌面 UI：设置→关于显示桌面版本/WebView2 模式并支持打开数据目录；登录/添加账户提示 HTTP 明文风险。

### 修改的上游源码

- `src/main.jsx`：启动引导改为动态准备桌面凭据后再加载应用。
- `src/api/client.js`：Web 保持原 Axios/认证头；桌面安装 native adapter 与 accountId 请求拦截器。
- `src/stores/authStore.js`：桌面登录/过期/退出接入原生凭据命令；浏览器路径保持原逻辑。
- `src/domain/auth/accounts.js`、`src/components/ProtectedRoute.jsx`：认证判断支持桌面 `hasCredentials`（无明文 secret 的元数据）。
- `src/stores/settingsStore.js`：桌面 encode 时移除 `aiApiKey`。
- `src/components/Settings/AI.jsx`：桌面保存 AI Key 走 DPAPI；桌面端连接测试改走 `ai_chat_test` 原生命令（Web 端保留 fetch）。
- `src/api/openai.js`：桌面端文章总结改走 `ai_chat_stream` 原生命令，Web 端保留 fetch；SSE/思考标签解析抽到 `src/lib/aiStream.js`。
- `src/components/Settings/About.jsx`、`src/components/SessionNotices.jsx`：桌面信息/数据目录按钮与桌面会话提示。
- `src/pages/LoginPage.jsx`、`src/components/FeedList/components/AddAccountModal.jsx`：HTTP 明文警告、关闭浏览器自动填充。
- `src/lib/utils.js`、`src/components/ArticleView/components/ArticleContent.jsx`：安全净化接入。
- `src/i18n/locales/en-US.js`、`zh-CN.js`：新增桌面/HTTP 警告文案；其他语言按 i18next fallback 使用英文。
- `vite.config.js`：按 mode 区分 `dist`/`dist-desktop`，桌面构建禁用 PWA/injectRegister。
- `package.json`/`package-lock.json`：版本 0.1.0；新增 `dev:desktop`、`build:desktop`、`tauri`、`build:portable`、`build:portable:full`；新增 `@tauri-apps/cli`、`@tauri-apps/api`、`dompurify`。
- `.gitignore`：忽略 `dist-desktop`、`.desktop-dev-data`。

### 安全与运行修正

- 使用 Windows DPAPI 当前用户加密 Miniflux 密码/Token 与 AI Key；LocalStorage 只保留元数据；旧明文先验证迁移再移除。
- 关闭 WebView2 通用自动填充与登录表单自动填充，避免从 Edge 配置带入真实凭据。
- 设置严格 CSP（脚本哈希、object/base/form 限制），禁用 freezePrototype 以兼容上游依赖；关闭桌面 Service Worker/更新提示。
- 外部 HTTP(S) 链接交给系统浏览器；主 WebView 导航与新窗口被阻止；文章 HTML 净化保留合法 iframe/图片/媒体。
- 原生请求限制同源 `/v1`、方法/头白名单、同主机重定向、TLS 校验、超时/取消与大小限制；日志脱敏。

### 修复/调整

- **重复启动弹窗**：同一便携目录已有运行实例时，重复打开 EXE 不再弹出“Nextflux 启动失败”，而是读取 `data/config/instance.lock` 中的 PID，定位首实例主窗口并恢复/置前（最小化则 `SW_RESTORE`），随后静默退出（exit 0）；仅当重试窗口内仍无法激活窗口时才回退到原生提示。
- **AI 配置 CORS 错误**：桌面端配置 AI（例如 `http://127.0.0.1:8790/v1`，WorkBuddy 模型网关等本地网关无 CORS 头且 OPTIONS 预检返回 403）时，保存测试与文章总结原先由 WebView 直接 `fetch`，被浏览器 CORS 拦截。现改由 Rust 原生 HTTP 传输完成，不再依赖 AI 服务端 CORS：
  - `ai_chat_test`：保存前最小非流式测试，候选 Key 仅作本次参数传入；
  - `ai_chat_stream`：键只从 DPAPI 读取，响应经 Channel 流式回传，Rust 增量 UTF-8 解码，前端过滤思考标签并兼容直接返回完整 JSON 的服务。
  - 新增 Rust 单测（URL/请求体/错误解析/UTF-8 分块）、`aiStream` 8 项前端单测与 E2E D20（Mock 网关无 CORS、OPTIONS 403：配置保存成功、总结流式渲染、推理内容过滤、服务端 401 错误透传、Key 不写入 LocalStorage/日志）。
- Tauri `freezePrototype` 导致 Axios/Dexie 初始化失败：关闭。
- Tauri style nonce 注入使 React/Sonner 运行时内联样式被 CSP 拦截：`dangerousDisableAssetCspModification: ["style-src"]` + 保留 `style-src 'unsafe-inline'`。
- 桌面 Token 登录原校验要求 username 非空，而 Miniflux Token 登录不提供用户名：仅 Basic 要求 username。
- 列表预览文本提取原先直接剥离标签会显示文章 script 文本：先经 DOMPurify。

### 未实施/范围外

- Miniflux SQLite 兼容（NF-COMPAT-001）、未读列表交互修复（NF-READ-001）。
- P1：托盘、后台常驻、原生通知、主题跟随桌面集成、跨电脑主密码凭据迁移、数据备份工具。
- P2：自定义标题栏/Mica、便携更新工具、应用签名、ARM64、CI 自动构建。
- 安装程序（NSIS/MSI）；按要求 `bundle.active=false`。

### 已知问题/限制

- 上游 npm 依赖基线有 20 个漏洞未自动升级。
- 上游仓库无 LICENSE，公开分发前需确认授权。
- 真实 Miniflux/HTTPS、Windows 10 物理机、无系统 WebView2 的干净环境、高 DPI、可移动介质、真实跨电脑迁移未验证。
- E2E 早期因 WebView2 Edge 自动填充带入真实账户发生测试环境数据污染，已清理测试 profile、关闭自动填充并加入空 profile 断言；事故详见测试报告。

