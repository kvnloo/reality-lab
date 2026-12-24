#!/usr/bin/env node
// ZERO=/path/to/zero node test-coverage.mjs : three-shift has passing tests and 100% coverage, and is still wrong.
// `zero coverage --wasm` is newer than the 0.17.0 release. If ZERO lacks it, this fetches zerolang's source at the
// commit below and uses that for coverage only. Proofs always use ZERO. If the fetch fails, so does this suite.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const COMMIT = "7018bf6903c9d310375ed6908fbc200ebee9cc71";
const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(process.env.ZERO, "set ZERO to the zero binary");
const root = mkdtempSync(join(tmpdir(), "lab-test-"));
let n = 0, coverage;
const run = (cmd, argv, cwd = here) => {
  const r = spawnSync(cmd, argv, { cwd, encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.error) throw r.error;
  return r;
};

// Copy pixel-rounding, optionally with other three-shift bytes, and let `lab check` prove, run and replay it.
const lab = (edits = []) => {
  const dir = join(root, String(n++));
  cpSync(join(here, "experiments/pixel-rounding"), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
  for (const [from, to] of edits) {
    const file = join(dir, "three-shift.hex"), s = readFileSync(file, "utf8");
    assert.equal(s.split(from).length, 2, `"${from}" occurs once in three-shift.hex`);
    writeFileSync(file, s.replace(from, to));
  }
  const r = run(process.execPath, [join(here, "lab.mjs"), "check", dir]);
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return { dir, rows: JSON.parse(r.stdout).rows };
};

// The claim: every case passes, they cover every byte, and the same file is refuted by a replayed counterexample.
const fullButWrong = ({ dir, rows }, candidate, cases) => {
  const wasm = join(root, `${n++}.wasm`), list = join(root, `${n++}.json`);
  const packed = run(process.env.ZERO, ["pack", "--file", join(dir, `${candidate}.hex`), "--out", wasm]);
  assert.equal(packed.status, 0, packed.stderr || packed.stdout);
  writeFileSync(list, JSON.stringify({ cases: cases.map(([x, y]) =>
    ({ name: `sum ${x}`, invoke: "sample", args: [`i32:${x}`], expect: [`i32:${y}`] })) }));
  const r = coverage(["coverage", "--wasm", wasm, "--cases", list, "--min", "100", "--min-insns", "100"]);
  assert.ok(r.stdout, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.ok(r.status === 0 && report.ok, `coverage: ${report.code}${report.message ? `, ${report.message}` : ""}`);
  assert.equal(report.image_sha256, `sha256:${createHash("sha256").update(readFileSync(wasm)).digest("hex")}`);
  const { bytes, instructions, branches } = report.summary;
  for (const c of [bytes, instructions]) assert.ok(c.total > 0 && c.covered === c.total && c.excluded === 0);
  const row = rows.find((x) => x.candidate === candidate && x.world === "four products");
  assert.equal(row.verdict, "REFUTED", `proof: ${row.verdict}`);
  assert.ok(row.replay.v8 === row.replay.zero && row.replay.v8 !== row.replay.expected);
  return { coverage: `${bytes.covered}/${bytes.total} bytes`, branches: `${branches.covered}/${branches.total}`,
    verdict: row.verdict, wrong: row.wrong, counterexample: row.replay };
};

try {
  // An older zero answers "unknown flag" with exit 2. One that has the flag complains about the missing --cases.
  const probe = run(process.env.ZERO, ["coverage", "--wasm", "none.wasm"]);
  let coverage_from = "ZERO";
  if (!/requires --cases/.test(probe.stdout + probe.stderr)) {
    const src = join(root, "zerolang");
    mkdirSync(src);
    for (const argv of [["init", "--quiet"], ["fetch", "--quiet", "--depth", "1", "https://github.com/vercel-labs/zerolang", COMMIT],
      ["checkout", "--quiet", COMMIT, "--", "src", "package.json"]]) {
      const r = run("git", argv, src);
      assert.equal(r.status, 0, `git ${argv[0]}: ${r.stderr}`);
    }
    coverage = (argv) => run(process.execPath, [join(src, "src/cli.ts"), ...argv]);
    coverage_from = `zerolang ${COMMIT}`;
  } else coverage = (argv) => run(process.env.ZERO, argv);

  const smallest = [0, 0], largest = [260100, 1020];
  const real = lab();
  const found = fullButWrong(real, "three-shift", [smallest, largest]);
  assert.equal(found.wrong, 3);
  // There is no branch, so one finished call already runs every byte.
  fullButWrong(real, "three-shift", [largest]);

  // Add `if (t == 128) nop` at the end. Local 0 holds t = sum + 128 there, so only a sum of 0 enters it. The answers,
  // and the three wrong sums, stay the same.
  const branch = lab([["0a 1b ", "0a 25 "], ["01 19 ", "01 23 "], ["41 08 76 0b ", "41 08 76 20 00 41 80 01 46 04 40 01 0b 0b "]]);
  const both = fullButWrong(branch, "three-shift", [smallest, largest]);
  assert.equal(both.branches, "2/2");
  assert.equal(both.wrong, 3);
  assert.throws(() => fullButWrong(branch, "three-shift", [largest]), /coverage: cov-below-min/, "a branch no case enters fails");

  assert.throws(() => fullButWrong(real, "three-shift", [smallest, [130943, 514]]), /coverage: case-failed/, "a case that hits the fault fails");
  assert.throws(() => fullButWrong(real, "multiply", [smallest, largest]), /proof: PROVED/, "a correct candidate is not a match");
  console.log(JSON.stringify({ ok: true, cases: 6, coverage_from, "three-shift": found }, null, 2));
} finally { rmSync(root, { recursive: true, force: true }); }
