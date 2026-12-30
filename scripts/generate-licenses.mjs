import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(repo, "LICENSES", "THIRD-PARTY-NOTICES.md");
const lock = JSON.parse(fs.readFileSync(path.join(repo, "package-lock.json"), "utf8"));
const npmPackages = [];
for (const [key, meta] of Object.entries(lock.packages || {})) {
  if (!key || meta.dev) continue;
  const name = meta.name || key.replace(/^.*node_modules\//, "");
  npmPackages.push({ name, version: meta.version || "", license: meta.license || "UNKNOWN (see package)" });
}
npmPackages.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

let cargoMeta;
try {
  const raw = execFileSync("cargo", ["metadata", "--format-version", "1", "--locked", "--manifest-path", path.join(repo, "src-tauri", "Cargo.toml")], { cwd: repo, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  cargoMeta = JSON.parse(raw);
} catch (error) {
  console.error("cargo metadata failed:", error?.message || error);
  process.exit(1);
}
const rustPackages = cargoMeta.packages.filter((pkg) => pkg.source).map((pkg) => ({ name: pkg.name, version: pkg.version, license: pkg.license || pkg.license_file || "UNKNOWN (see crate)" })).sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

const clean = (value) => String(value).split("|").join("/").split("\r").join(" ").split("\n").join(" ");
const lines = [];
lines.push("# Third-Party Notices", "");
lines.push("本文件由 scripts/generate-licenses.mjs 自动生成，数据来自 package-lock.json 与 cargo metadata。");
lines.push("列出的许可证为各包元数据中的声明；完整许可证文本请以对应 npm 包或 Rust crate 内的 LICENSE 文件及官方仓库为准。", "");
lines.push("## npm 生产依赖", "", "共 " + npmPackages.length + " 个非 dev 锁文件条目。", "", "| 包 | 版本 | 许可证字段 |", "|---|---|---|");
for (const pkg of npmPackages) lines.push("| " + clean(pkg.name) + " | " + pkg.version + " | " + clean(pkg.license) + " |");
lines.push("", "## Rust crates", "", "共 " + rustPackages.length + " 个来自 registry/git 的 crate（cargo metadata 包含各目标平台依赖）。", "", "| crate | 版本 | 许可证字段 |", "|---|---|---|");
for (const pkg of rustPackages) lines.push("| " + clean(pkg.name) + " | " + pkg.version + " | " + clean(pkg.license) + " |");
lines.push("", "## 备注", "", "- Nextflux 上游仓库本身未包含 LICENSE 文件；其 README 的许可声明见 Nextflux-UPSTREAM.md。", "- Microsoft Edge WebView2 Runtime 与 Microsoft VC++ Runtime 的说明见 WebView2-NOTICE.txt 与 Microsoft-VC-Runtime.txt。", "- 本文件不是法律意见；公开分发前请完成许可证合规审查。", "");
fs.writeFileSync(out, lines.join("\n"), "utf8");
console.log("wrote " + out + ": npm=" + npmPackages.length + " rust=" + rustPackages.length);

