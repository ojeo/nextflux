import path from "path";
import fs from "node:fs";
import process from "node:process";
import { fileURLToPath } from "url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function normalizeBase(value) {
  const raw = String(value ?? "/").trim();
  const path = raw.replace(/^\/+|\/+$/g, "");
  return path ? `/${path}/` : "/";
}

// Public manifests ship with root-absolute URLs. Prefix them with the build
// base so the same files work both at `/` and at a GitHub Pages project path.
function rewriteManifestForBase(manifest, base) {
  const join = (url) => {
    if (typeof url !== "string" || !url.startsWith("/")) return url;
    return `${base}${url.replace(/^\/+/, "")}`;
  };
  return {
    ...manifest,
    id: join(manifest.id),
    start_url: join(manifest.start_url),
    scope: join(manifest.scope),
    icons: manifest.icons?.map((icon) => ({ ...icon, src: join(icon.src) })),
  };
}

function nextfluxWebBasePlugin(base) {
  let outDir = "";
  return {
    name: "nextflux-web-base",
    enforce: "post",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    transformIndexHtml(html) {
      if (base === "/") return html;
      return html.replaceAll(
        '"/site-chromium-macos.webmanifest"',
        `"${base}site-chromium-macos.webmanifest"`,
      );
    },
    // Public-directory files are copied after generateBundle, so rewrite the
    // emitted manifests once the whole build has finished.
    closeBundle() {
      if (base === "/") return;
      for (const name of [
        "site.webmanifest",
        "site-chromium-macos.webmanifest",
      ]) {
        const file = path.join(outDir, name);
        if (!fs.existsSync(file)) continue;
        const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
        fs.writeFileSync(
          file,
          `${JSON.stringify(rewriteManifestForBase(manifest, base), null, 2)}\n`,
        );
      }
    },
  };
}

// GitHub Pages has no SPA rewrite. A 404.html copy of the shell lets deep
// links (for example /repo/feed/1/article/2) boot the client-side router.
function nextfluxSpaFallbackPlugin() {
  return {
    name: "nextflux-spa-fallback",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const index = bundle["index.html"];
      if (!index || index.type !== "asset") return;
      this.emitFile({
        type: "asset",
        fileName: "404.html",
        source: index.source,
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const isDesktop = mode === "desktop";
  // Desktop keeps the custom-protocol root; web builds can opt into a
  // sub-path (for example VITE_BASE_PATH=/nextflux/ for GitHub Pages).
  const base = isDesktop ? "/" : normalizeBase(process.env.VITE_BASE_PATH);
  return {
    base,
    plugins: [
      react(),
      tailwindcss(),
      ...(isDesktop ? [] : [nextfluxWebBasePlugin(base), nextfluxSpaFallbackPlugin()]),
      VitePWA({
        // Desktop builds never register a service worker or show web update
        // prompts. The virtual module resolves to a no-op for the desktop
        // bundle; web builds keep the upstream PWA behavior.
        disable: isDesktop,
        registerType: "prompt",
        strategies: "injectManifest",
        srcDir: "src",
        filename: "sw.js",
        // Keep the existing manifest URL stable for installed applications.
        manifest: false,
        includeAssets: [],
        injectRegister: isDesktop ? null : "auto",
        injectManifest: {
          // Fingerprint releases for update detection, without caching the files.
          globPatterns: ["**/*.{js,css,html,woff,woff2,svg,png,ico,webmanifest}"],
        },
      }),
    ],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
    build: {
      outDir: isDesktop ? "dist-desktop" : "dist",
      emptyOutDir: true,
      chunkSizeWarningLimit: 750,
      rollupOptions: {
        output: {
          manualChunks: {
            "vendor-react": ["react", "react-dom", "react-router-dom"],
            "vendor-ui": ["@base-ui/react", "lucide-react"],
            "vendor-motion": ["framer-motion"],
            "vendor-data": ["axios", "dexie", "nanostores"],
            "vendor-i18n": ["i18next", "react-i18next"],
            "vendor-app": [
              "dayjs",
              "lodash",
              "m3-ripple",
              "react-virtuoso",
              "sonner",
            ],
          },
        },
      },
    },
  };
});
