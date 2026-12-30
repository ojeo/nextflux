# GitHub Pages 部署指南

本项目的 Web 构建可以部署为 GitHub Pages 静态站点。该流程只发布浏览器端静态文件，不会产出或替代 Windows 便携版 EXE；桌面便携版的构建脚本与默认根路径行为保持不变。

## 改了什么

- `vite.config.js` 读取 `VITE_BASE_PATH`（默认 `/`），桌面模式 `build:desktop` 始终使用 `/`；Web 构建会把资源、PWA manifest 和 `index.html` 内联脚本中的根路径改写到该前缀，并额外生成 `404.html` 作为 SPA 深链回退。
- 路由 `basename` 取自 `import.meta.env.BASE_URL`；依赖 `window.location.pathname` 的导航/重定向改为使用路由相对路径或 `withAppBase()`。
- 新增 `scripts/build-pages.mjs` 与 `npm run build:pages`，以及 `.github/workflows/deploy-pages.yml`。
- 默认 `npm run build`、`npm run build:desktop`、`scripts/build-portable.ps1` 的输出路径与根路径行为未改变（Web 构建会多一个 `404.html`）。

## 一、准备仓库

1. 在 GitHub 创建自己的空仓库（例如 `nextflux`），不要直接推送到上游 `ojeo/nextflux`。
2. 在 `nextflux` 目录提交当前分支并推送：

   ```bash
   git remote rename origin upstream
   git remote add origin https://github.com/<你的用户名>/<仓库名>.git
   git add -A
   git commit -m "feat: support GitHub Pages deployment"
   git push -u origin feature/windows-portable
   ```

3. 合并到 `main` 并推送（工作流在 `main` 分支推送时触发）：

   ```bash
   git checkout main
   git merge feature/windows-portable
   git push origin main
   ```

   如果默认分支不叫 `main`，请同步修改 `.github/workflows/deploy-pages.yml` 的 `on.push.branches`。

## 二、开启 GitHub Pages

1. 打开仓库的 **Settings → Pages**。
2. **Build and deployment → Source** 选择 **GitHub Actions**（不要选 Deploy from a branch）。
3. 推送到 `main` 后，Actions 页面会出现 **Deploy to GitHub Pages** 工作流；也可以在 Actions 里手动 **Run workflow**。
4. 等待 `build` 和 `deploy` 两个 job 变绿，访问 `https://<你的用户名>.github.io/<仓库名>/`。

### 不合并到 main 也可以部署

工作流的 push 触发分支包含 `feature/windows-portable`，因此直接推送到该分支就会构建并部署，无需合并到 `main`。前提仍然是：**Settings → Pages → Source** 已选择 **GitHub Actions**。

如果部署 job 提示分支不被 `github-pages` 环境保护规则允许，请打开 **Settings → Environments → github-pages → Deployment branches and tags**，添加 `feature/windows-portable`（或允许所有分支）。

`workflow_dispatch` 的手动运行按钮只对默认分支上的工作流显示；若不想让功能分支触发部署，也可以只把工作流文件放到 `main`，再在 Actions 页面选择 `feature/windows-portable` 分支手动运行。

工作流默认按仓库名推导子路径：`VITE_BASE_PATH=/<仓库名>/`。若仓库名包含大写字母而 Pages 实际路径为小写，或使用自定义域名，请在 **Settings → Secrets and variables → Actions → Variables** 新建仓库变量 `PAGES_BASE_PATH`：

- 自定义域名：设为 `/`；
- `<用户名>.github.io` 根站点仓库：设为 `/`；
- 其他子路径：设为实际路径（前后带 `/`，例如 `/nextflux/`）。

修改变量后重新运行工作流。

## 三、本地验证

```powershell
Set-Location 'F:\Workspace\miniflux_win\nextflux'

# 默认根路径 Web 构建（与上游一致）
npm run build

# GitHub Pages 子路径构建（示例仓库名 nextflux）
npm run build:pages -- /nextflux/

# 本地预览（打开终端提示的地址，子路径为 /nextflux/）
$env:VITE_BASE_PATH = '/nextflux/'
npm run preview

# 桌面前端构建（根路径，不受 Pages 配置影响）
npm run build:desktop
```

验证要点：

- `dist/index.html` 中的 `/assets/...`、`site.webmanifest`、图标均带 `/nextflux/` 前缀；
- `dist/404.html` 存在，且内容中的资源前缀一致；
- `dist/site.webmanifest` 的 `start_url`、`scope`、`id` 为 `/nextflux/`，图标为 `/nextflux/icon-*.png`；
- `dist/sw.js` 存在，主 bundle 中注册的 Service Worker 地址为 `/nextflux/sw.js`；
- 直接访问 `http://localhost:4173/nextflux/feed/1/article/2` 这类深链能正常打开；
- `npm run build:desktop` 输出到 `dist-desktop`，资源仍为根路径 `/assets/...`，且不生成 `404.html`。

## 四、注意事项

- GitHub Pages 只托管静态文件。页面仍是 Nextflux Web 客户端，需要用户填写可访问的 Miniflux 服务器地址；浏览器直连 Miniflux 时的 CORS 行为与原有 Web 版一致，与桌面便携版的原生请求不同。
- PWA 的 Service Worker 作用域为 `/<仓库名>/`；已安装过根路径版本的用户会得到新的应用身份。
- 文章缓存保存在浏览器 IndexedDB 中，按站点来源（origin）隔离；不同 Pages 仓库/域名之间不共享缓存与登录状态。
- 不要把 `release/` 下的 ZIP、`node_modules`、`dist*`、`src-tauri/target` 提交到仓库；Pages 工作流只上传 `dist` 目录。
- 公开仓库前请确认上游授权（见 `LICENSES/Nextflux-UPSTREAM.md`）。
- 工作流只负责 Pages 静态站；Windows 便携版 EXE 仍需按 `README-PORTABLE.md` 在本机或单独的 Windows runner 上构建。
