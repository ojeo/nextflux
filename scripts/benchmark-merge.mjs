import fs from "node:fs";

const args = process.argv.slice(2);
let out = null;
const inputs = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--out") out = args[++i];
  else inputs.push(args[i]);
}
const runs = [];
let environment = null;
for (const input of inputs) {
  const data = JSON.parse(fs.readFileSync(input, "utf8"));
  if (!environment) environment = data.environment || null;
  if (Array.isArray(data.runs)) runs.push(...data.runs);
  else if (data.size !== undefined) runs.push(data);
}
runs.sort((left, right) => left.size - right.size);
const merged = { environment, runs };
if (out) fs.writeFileSync(out, JSON.stringify(merged, null, 2));
console.log("merged " + runs.length + " runs (sizes: " + runs.map((run) => run.size).join(", ") + ")" + (out ? " -> " + out : ""));
