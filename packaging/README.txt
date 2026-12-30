Nextflux Desktop Portable
================================

版本 / Version: 0.1.0
平台 / Platform: Windows 10 / 11 x64（以所选 Tauri 2 与 Microsoft Edge WebView2 版本实际支持为准）

这是 Nextflux 的免安装 Windows 便携版：不需要安装程序、不需要管理员权限、不需要 Node.js / Docker / Caddy / Nginx 常驻服务。桌面外壳使用 Tauri 2 + Rust，界面与业务逻辑继承上游 Nextflux（React + Vite），仅连接你自己指定的 Miniflux 服务端。

一、启动
1. 将整个文件夹解压/复制到当前用户可写的位置（例如 D:\Apps\Nextflux-Portable）。不要放在 Program Files、只读光盘或受 Enterprise 策略保护的目录。
2. 双击 Nextflux.exe。程序按 EXE 所在目录创建 data\，不会使用当前工作目录，也不会回退到 AppData。
3. 首次启动会创建：
   data\webview\       WebView2 profile（IndexedDB 文章缓存、LocalStorage 设置）
   data\config\        窗口状态、实例锁
   data\credentials\   Windows DPAPI 加密后的 Miniflux 凭据（及可选的 AI API Key）
   data\cache\         预留缓存目录
   data\logs\          脱敏运行日志 nextflux.log
4. 在登录页填写服务器地址（支持 HTTP/HTTPS、域名、端口、反向代理子路径，如 https://example.com/miniflux），使用用户名/密码或 API Token 登录。
   当前服务器使用明文 HTTP 时界面会显示传输风险提示。

二、两种发布变体
- 标准便携版 Nextflux-Portable-x64：依赖系统已安装的 Evergreen Microsoft Edge WebView2 Runtime。未检测到时会显示原生错误提示并引导使用完整便携版；不会自动运行安装程序。
- 完整便携版 Nextflux-Portable-Full-x64：随包附带微软官方 x64 Fixed Version WebView2 Runtime，位于 runtime\WebView2\，启动时通过进程级 WEBVIEW2_BROWSER_EXECUTABLE_FOLDER 使用内置 Runtime。
  完整版适用于无法或不愿安装系统 Runtime 的 Windows 10/11 x64 环境；不修改全局环境变量或注册表。

三、数据与凭据
- 账户元数据（服务器地址、用户名、认证方式、用户 ID、hasCredentials）保存在 data\webview 的 LocalStorage 中；密码/API Token 不写入 LocalStorage、IndexedDB、日志或构建文件。
- Miniflux 密码/API Token 与可选的 AI API Key 使用 Windows DPAPI 当前用户范围加密，密文位于 data\credentials\。原生 Rust 层在发出 Miniflux API 请求时自行添加认证头，Token 不会暴露给 JS，也不会随外部图片、iframe、外链请求发送。
- DPAPI 绑定原 Windows 用户和电脑。把整个目录复制到另一台电脑或另一个 Windows 用户后，已缓存文章/设置仍可使用，但需要重新登录（这是预期行为，不视为便携化失败）。
- 桌面端 AI 配置测试与文章总结通过 Rust 原生通道发送，不依赖 AI 服务的 CORS 响应头；本地/局域网 OpenAI 兼容网关（如 http://127.0.0.1:8790/v1）可直接保存并使用。总结请求的 AI API Key 仅从 DPAPI 读取。
- 文章缓存默认不加密。不要把包含隐私文章的 data\ 目录发给不可信的人。
- 退出程序后才能安全地整体复制、备份或移动本目录。请使用正常关闭（标题栏关闭按钮）；程序退出后 WebView2 不再占用 data\webview 中的文件。

四、移动、升级、备份
- 移动：先完全退出程序，再将整个文件夹移动到其他路径/盘符（支持中文、空格路径和不同工作目录）。再次双击 Nextflux.exe，文章缓存和设置随 data\ 保留；同一台电脑同一 Windows 用户下无需重新登录。
- 升级：先退出程序，备份 data\；用新版 Nextflux.exe 替换旧 EXE（完整版同时替换 runtime\WebView2\）。不要删除 data\，否则会丢失本地缓存和设置。
- 同一数据目录只允许运行一个实例。重复启动会显示原生提示后退出；把整个目录复制到其他位置即可运行相互隔离的第二个副本。
- 界面“设置 > 关于”中提供“打开数据目录”按钮；日志位于 data\logs\nextflux.log（仅记录版本/路径/接口路径与状态码，不记录 Token、密码、请求体或完整查询串）。

五、安全说明
- 桌面模式禁用 PWA/Service Worker 注册与 Web 更新提示；保留 Web 模式的原有 PWA 能力。
- 文章 HTML 在渲染前经过 DOMPurify 净化，移除脚本、事件属性、危险协议链接、source 等危险 iframe；合法的 HTTP(S) 图片/媒体与 iframe 保留。
- 外部 HTTP/HTTPS 链接交给系统默认浏览器打开，主 WebView 不加载不可信外部页面；拒绝 javascript:/file:/data: 等危险链接。
- Tauri 权限仅保留 core:default，CSP 限制脚本、对象、base、form 等来源；未引入 shell/文件系统/HTTP 插件。
- 未实现 P1 功能：托盘、后台常驻、原生通知、开机启动、文件关联、服务/计划任务、跨电脑主密码凭据迁移。默认关闭窗口即退出。

六、卸载
删除整个便携文件夹即可（会同时删除本地缓存、设置和 DPAPI 凭据文件）。程序不写注册表、不创建服务/计划任务、不安装到系统目录。

七、更多文档与许可
- 仓库文档：README-PORTABLE.md、docs/ARCHITECTURE.md、docs/PORTABLE_DESIGN.md、docs/DEVELOPMENT.md、docs/SECURITY.md、docs/TEST_REPORT.md、docs/CHANGELOG_DESKTOP.md。
- 许可证/版权信息见 LICENSES\。Nextflux 上游仓库当前未包含 LICENSE 文件，公开再分发前请先确认上游授权。
- 完整便携版内的 Microsoft Edge WebView2 Runtime 及其第三方组件归 Microsoft 及其许可方所有；请查看 runtime\WebView2 中的清单与 show_third_party_software_licenses.bat，以及 LICENSES\WebView2-NOTICE.txt。

