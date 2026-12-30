import fs from "node:fs";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--")) args[argv[i].slice(2)] = argv[i + 1];
  }
  return args;
}
const round = (value) => Math.round(value * 100) / 100;
const pct = (baseline, optimized) => {
  if (baseline === null || baseline === undefined || optimized === null || optimized === undefined) return "n/a";
  if (baseline === 0) return "n/a";
  const change = ((baseline - optimized) / baseline) * 100;
  return (change >= 0 ? "-" : "+") + round(Math.abs(change)) + "%";
};

function pureTable(baseline, optimized) {
  const out = [];
  out.push("| 场景 | 数据量 | 基线 p50/p95 (ms) | 优化后 p50/p95 (ms) | p95 改善 | 基线 cursorSteps/记录读取 | 优化后 cursorSteps/记录读取 |");
  out.push("|---|---:|---|---|---|---|---|");
  for (const opt of optimized.runs) {
    const base = baseline.runs.find((run) => run.size === opt.size);
    if (!base) continue;
    for (const scenario of opt.scenarios) {
      const baseScenario = base.scenarios.find((item) => item.id === scenario.id);
      if (!baseScenario) continue;
      const bt = baseScenario.telemetry || {};
      const ot = scenario.telemetry || {};
      out.push(
        "| " + scenario.id + " | " + opt.size + " | " + baseScenario.stats.p50 + " / " + baseScenario.stats.p95 + " | " + scenario.stats.p50 + " / " + scenario.stats.p95 + " | " + pct(baseScenario.stats.p95, scenario.stats.p95) + " | " + (bt.cursorSteps ?? "") + " / " + (bt.getRecords ?? "") + " | " + (ot.cursorSteps ?? "") + " / " + (ot.getRecords ?? "") + " |",
      );
    }
  }
  return out.join("\n");
}

function opsTable(baseline, optimized) {
  const out = [];
  out.push("| 数据量 | 指标 | 基线 | 优化后 | 变化 |");
  out.push("|---:|---|---:|---:|---|");
  for (const opt of optimized.runs) {
    const base = baseline.runs.find((run) => run.size === opt.size);
    if (!base) continue;
    const rows = [
      ["open/migration ms", base.open.ms, opt.open.ms],
      ["批量写入 insert p50", base.writes.insert.stats.p50, opt.writes.insert.stats.p50],
      ["批量写入 insert p95", base.writes.insert.stats.p95, opt.writes.insert.stats.p95],
      ["批量状态更新 p50", base.writes.statusUpdate.stats.p50, opt.writes.statusUpdate.stats.p50],
      ["批量状态更新 p95", base.writes.statusUpdate.stats.p95, opt.writes.statusUpdate.stats.p95],
      ["页面首次 loadArticlePage 冷查询 ms (feed sparse unread)", base.scenarios.find((s) => s.id === "feed_sparse_unread_desc")?.cold.ms, opt.scenarios.find((s) => s.id === "feed_sparse_unread_desc")?.cold.ms],
      ["无关订阅源写入触发 liveQuery 重跑次数", base.liveQueryReruns.rerunsAfterOtherFeedUpdate, opt.liveQueryReruns.rerunsAfterOtherFeedUpdate],
      ["同范围写入触发 liveQuery 重跑次数", base.liveQueryReruns.rerunsAfterScopedUpdate, opt.liveQueryReruns.rerunsAfterScopedUpdate],
      ["IndexedDB 占用（读取后，字节）", base.disk.afterReads, opt.disk.afterReads],
      ["JS 堆 used（字节）", base.memory?.usedJSHeapSize ?? null, opt.memory?.usedJSHeapSize ?? null],
      ["长任务数量", base.longTasks.count, opt.longTasks.count],
      ["长任务最大时长 ms", base.longTasks.maxDuration, opt.longTasks.maxDuration],
      ["迁移元数据", JSON.stringify(base.open.migrationMeta), JSON.stringify(opt.open.migrationMeta)],
    ];
    for (const [name, b, o] of rows) {
      const change = typeof b === "number" && typeof o === "number" ? (b === 0 ? "n/a" : (o >= b ? "+" : "-") + round((Math.abs(o - b) / b) * 100) + "%") : "";
      out.push("| " + opt.size + " | " + name + " | " + b + " | " + o + " | " + change + " |");
    }
  }
  return out.join("\n");
}

function uiTable(baseline, optimized) {
  const out = [];
  out.push("| 场景 | 数据量 | 基线 cold / p50 / p95 (ms) | 优化后 cold / p50 / p95 (ms) | p95 改善 | 基线 commit/paint p50 (ms) | 优化后 commit/paint p50 (ms) |");
  out.push("|---|---:|---|---|---|---|---|");
  for (const opt of optimized.runs) {
    const base = baseline.runs.find((run) => run.size === opt.size);
    if (!base) continue;
    for (const [name, scenario] of Object.entries(opt.scenarios)) {
      const baseScenario = base.scenarios[name];
      if (!baseScenario) continue;
      out.push(
        "| " + name + " | " + opt.size + " | " + baseScenario.cold.ms + " / " + baseScenario.total.p50 + " / " + baseScenario.total.p95 + " | " + scenario.cold.ms + " / " + scenario.total.p50 + " / " + scenario.total.p95 + " | " + pct(baseScenario.total.p95, scenario.total.p95) + " | " + baseScenario.commit.p50 + " / " + baseScenario.paint.p50 + " | " + scenario.commit.p50 + " / " + scenario.paint.p50 + " |",
      );
    }
  }
  return out.join("\n");
}

const args = parseArgs(process.argv.slice(2));
const sections = [];
if (args.baseline && args.optimized) {
  const baseline = JSON.parse(fs.readFileSync(args.baseline, "utf8"));
  const optimized = JSON.parse(fs.readFileSync(args.optimized, "utf8"));
  sections.push("## 纯查询 / 写入基准\n\n" + pureTable(baseline, optimized));
  sections.push("\n## 写入、迁移、liveQuery 与资源\n\n" + opsTable(baseline, optimized));
}
if (args["baseline-ui"] && args["optimized-ui"]) {
  const baseline = JSON.parse(fs.readFileSync(args["baseline-ui"], "utf8"));
  const optimized = JSON.parse(fs.readFileSync(args["optimized-ui"], "utf8"));
  sections.push("\n## 真实 UI 点击到首屏可见\n\n" + uiTable(baseline, optimized));
}
const output = sections.join("\n");
if (args.out) fs.writeFileSync(args.out, output);
console.log(output);
