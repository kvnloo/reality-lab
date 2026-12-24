#!/usr/bin/env node
// ZERO=/path/to/zero node test-compare.mjs : compare.mjs reports one altered verdict, count or step, and nothing else.
// One case fetches zerolang's source from GitHub, so this needs git and a network connection.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const COMMIT = "7018bf6903c9d310375ed6908fbc200ebee9cc71";
const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(process.env.ZERO, "set ZERO to the zero binary");
const ZERO = realpathSync(process.env.ZERO);
const root = mkdtempSync(join(tmpdir(), "lab-test-"));
const clock = join(here, "experiments/frame-clock"), pegs = join(here, "experiments/peg-world");
let n = 0;
const passed = [];
const test = (name, f) => { f(); passed.push(name); };
const compare = (argv, zero = ZERO) => {
  const r = spawnSync(process.execPath, [join(here, "compare.mjs"), ...argv], { cwd: root, encoding: "utf8", env: { ...process.env, ZERO: zero } });
  assert.ok(r.stdout, r.stderr);
  return { status: r.status, ...JSON.parse(r.stdout) };
};
// A zero that passes everything through, except that `change(argv, out)` may edit the arguments or the JSON answer.
const standIn = (change) => {
  const z = join(root, `zero-${n++}.mjs`);
  writeFileSync(z, `#!${process.execPath}
import { spawnSync } from "node:child_process";
const argv = process.argv.slice(2), change = ${change};
change(argv, null);
const r = spawnSync(${JSON.stringify(ZERO)}, argv, { encoding: "utf8", maxBuffer: 1 << 26 });
let out = r.stdout;
try { const o = JSON.parse(out); change(argv, o); out = JSON.stringify(o); } catch {}
process.stdout.write(out);
process.stderr.write(r.stderr);
process.exitCode = r.status;
`, { mode: 0o755 });
  return z;
};
const names = (r) => r.differences.map((d) => [d.candidate, d.world, Object.keys(d.changed ?? {})]);

try {
  test("the same zero shows no difference", () => {
    const r = compare([standIn(() => {}), clock, pegs]);
    assert.equal(r.status, 0, JSON.stringify(r));
    assert.deepEqual([r.ok, r.experiments, r.rows, r.differences], [true, 2, 21, []]);
  });
  test("one altered verdict is reported", () => {
    const r = compare([standIn((argv, out) => {
      if (out && argv.includes("prove") && argv.some((a) => a.endsWith("/wide.wasm")) && argv.some((a) => a.endsWith("/576.spec.json"))) out.verdict = "UNKNOWN";
    }), clock]);
    assert.equal(r.status, 1);
    assert.deepEqual(names(r), [["wide", "24s", ["verdict", "ok"]]]);
    assert.deepEqual(r.differences[0].changed.verdict, { baseline: "PROVED", other: "UNKNOWN" });
  });
  test("one candidate's altered step counts are reported, although the check itself passes", () => {
    const z = standIn((argv, out) => {
      if (out && argv[0] === "trace" && argv.some((a) => a.endsWith("/grouped.wasm"))) out.steps++;
    });
    const r = compare([z, pegs]);
    assert.equal(r.status, 1);
    assert.deepEqual(names(r), ["flat", "two-row", "cascade"].map((w) => ["grouped", w, ["steps"]]));
    const { baseline, other } = r.differences[0].changed.steps;
    assert.equal(other, baseline + 1);
    const plain = spawnSync(process.execPath, [join(here, "lab.mjs"), "check", pegs, "--fresh"], { encoding: "utf8", env: { ...process.env, ZERO: z } });
    assert.equal(plain.status, 0);
  });
  test("an altered count of wrong inputs is reported", () => {
    // Packs `naive` in place of `short`: still refuted in the longer world, but wrong for more frames.
    const r = compare([standIn((argv) => {
      if (argv[0] === "pack") for (const [i, a] of argv.entries()) if (a.endsWith("/short.hex")) argv[i] = a.replace("short.hex", "naive.hex");
    }), clock]);
    assert.equal(r.status, 1);
    const long = r.differences.find((d) => d.world === "24s");
    assert.equal(long.candidate, "short");
    assert.deepEqual(Object.keys(long.changed), ["wrong", "firstWrong"]);
    assert.equal(long.changed.wrong.baseline, 3);
    assert.deepEqual(long.changed.firstWrong, { baseline: 527, other: 24 });
  });
  test("a zero that cannot finish the check is reported", () => {
    const r = compare([standIn((argv) => { if (argv[0] === "pack") argv[0] = "no-such-command"; }), clock]);
    assert.equal(r.status, 1);
    assert.equal(r.differences.length, 1);
    assert.ok(r.differences[0].error);
  });
  test("a baseline that fails its own check stops the comparison", () => {
    const dir = join(root, "wrong-claim");
    cpSync(clock, dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
    const file = join(dir, "experiment.json"), exp = JSON.parse(readFileSync(file, "utf8"));
    exp.candidates.short.expect["24s"] = "PROVED";
    writeFileSync(file, JSON.stringify(exp));
    const r = compare([ZERO, dir]);
    assert.equal(r.status, 2);
    assert.match(r.reason, /fails with the baseline/);
  });
  test("a commit is fetched and run from source", () => {
    const r = compare([COMMIT, clock]);
    assert.equal(r.status, 0, JSON.stringify(r));
    assert.equal(r.other.commit, COMMIT);
    assert.equal(r.rows, 6);
  });
  test("a commit that does not exist stops the comparison", () => {
    const r = compare(["0".repeat(39) + "1", clock]);
    assert.equal(r.status, 2);
    assert.match(r.reason, /git fetch/);
  });
  console.log(JSON.stringify({ ok: true, cases: passed.length, passed }, null, 2));
} finally { rmSync(root, { recursive: true, force: true }); }
