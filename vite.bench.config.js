import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

// Production build of the isolated benchmark page. It imports the real
// repository/service modules and Dexie so measurements match the app's
// production query code while using a throwaway browser profile.
export default defineConfig({
  root: path.resolve(root, "scripts/benchmark-article-list"),
  base: "./",
  resolve: {
    alias: {
      "@": path.resolve(root, "src"),
    },
  },
  build: {
    outDir: path.resolve(root, ".benchmark-dist"),
    emptyOutDir: true,
    target: "chrome120",
    minify: true,
    sourcemap: false,
  },
});
