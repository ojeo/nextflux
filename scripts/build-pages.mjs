import { build } from "vite";

const explicit = process.argv[2];
const repoName = process.env.GITHUB_REPOSITORY?.split("/")[1];
const base =
  explicit || process.env.VITE_BASE_PATH || (repoName ? `/${repoName}/` : "/");

process.env.VITE_BASE_PATH = base;
console.log(`Building web app for GitHub Pages (base: ${base})`);
await build();
