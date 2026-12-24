#!/usr/bin/env node
// ZERO=/path/to/zero node ci.mjs <verify|agent> [--list] : run everything one CI job covers, found on disk.
// Nothing is listed by hand: every experiments/*/ and solutions/*/ with an experiment.json, and every test-*.mjs.
// --list prints the commands without running them. test-clone.mjs compares that list with the files git tracks.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const [job, flag] = process.argv.slice(2);
if (!["verify", "agent"].includes(job) || (flag !== undefined && flag !== "--list")) {
  console.error("usage: node ci.mjs <verify|agent> [--list]");
  process.exit(2);
}
const experiments = ["experiments", "solutions"].flatMap((base) => readdirSync(join(here, base), { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(here, base, e.name, "experiment.json")))
  .map((e) => `${base}/${e.name}`).sort());
// Experiments with proofs have no `kind`, or "buffer". lab.mjs refuses --agent for effects and incremental ones.
const proofs = experiments.filter((e) => (JSON.parse(readFileSync(join(here, e, "experiment.json"), "utf8")).kind ?? "buffer") === "buffer");
// test-agent.mjs belongs to the agent job; every other suite belongs to verify.
const tests = readdirSync(here).filter((f) => /^test-.+\.mjs$/.test(f)).sort();
const plan = job === "agent"
  ? [...proofs.map((e) => ["lab.mjs", "check", e, "--agent"]), ...tests.filter((t) => t === "test-agent.mjs").map((t) => [t])]
  : [...experiments.map((e) => ["lab.mjs", "check", e, "--fresh"]), ...tests.filter((t) => t !== "test-agent.mjs").map((t) => [t])];
if (plan.length === 0) throw new Error(`nothing to run for ${job}`);

for (const argv of plan) {
  if (flag === "--list") { console.log(argv.join(" ")); continue; }
  console.log(`$ node ${argv.join(" ")}`);
  const r = spawnSync(process.execPath, argv, { cwd: here, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`failed: node ${argv.join(" ")} (${r.error?.message ?? r.signal ?? `exit ${r.status}`})`);
    process.exit(1);
  }
}
