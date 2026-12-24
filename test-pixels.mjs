#!/usr/bin/env node
// ZERO=/path/to/zero node test-pixels.mjs : pixel-rounding must fail when the claim, world, bytes or oracle is wrong.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(process.env.ZERO, "set ZERO to the zero binary");
const root = mkdtempSync(join(tmpdir(), "lab-test-"));
let n = 0;
const run = (...edits) => {
  const dir = join(root, String(n++));
  cpSync(join(here, "experiments/pixel-rounding"), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
  for (const [file, from, to] of edits) {
    const s = readFileSync(join(dir, file), "utf8");
    assert.equal(s.split(from).length, 2, `the text to change occurs once in ${file}`);
    writeFileSync(join(dir, file), s.replace(from, to));
  }
  const r = spawnSync(process.execPath, [join(here, "lab.mjs"), "check", dir], { encoding: "utf8" });
  assert.ok(r.stdout, r.stderr);
  const out = JSON.parse(r.stdout);
  return { status: r.status, bad: out.rows.filter((x) => !x.ok).map((x) => `${x.candidate}/${x.world}`),
    row: (c, w) => out.rows.find((x) => x.candidate === c && x.world === w) };
};
try {
  let r = run();
  assert.equal(r.status, 0, "unchanged pixel-rounding passes");
  assert.equal(r.row("three-shift", "four products").wrong, 3);
  assert.equal(r.row("three-shift", "four products").firstWrong, 130943);
  assert.equal(r.row("two-shift", "four products").firstWrong, 65663);

  // The three wrong sums are reachable: each is a sum of four products of two 8-bit values.
  const products = new Set();
  for (let a = 0; a < 256; a++) for (let b = a; b < 256; b++) products.add(a * b);
  const pairs = new Set();
  for (const a of products) for (const b of products) pairs.add(a + b);
  const reachable = (sum) => { for (const p of pairs) if (pairs.has(sum - p)) return true; return false; };
  for (const sum of [130943, 196223, 196478]) assert.ok(reachable(sum), `${sum} is a sum of four products`);
  assert.ok(!reachable(4 * 255 * 255 - 1), "one below the largest sum is not reachable");

  // Shrink the larger world to end just before the first wrong sum, then include it.
  const world = (end) => [["260101.spec.json", '"v": 260101', `"v": ${end}`], ["experiment.json", "        260101\n", `        ${end}\n`]];
  r = run(...world(130943));
  assert.equal(r.row("three-shift", "four products").verdict, "PROVED", "three-shift is proved just short of 130943");
  assert.deepEqual(r.bad, ["three-shift/four products"], "a world too short to show the fault fails the expectation");
  r = run(...world(130944));
  assert.equal(r.status, 0, "one more sum restores the refutation");
  assert.equal(r.row("three-shift", "four products").replay.input, 130943);

  r = run(["260101.spec.json", '"v": 260101', '"v": 130943']);
  assert.equal(r.status, 1, "a spec shorter than its world fails");
  assert.ok(r.bad.includes("three-shift/four products"));

  r = run(["multiply.hex", "41 81 02 6c", "41 80 02 6c"]);
  assert.equal(r.status, 1, "a multiplier one lower fails");
  assert.deepEqual(r.bad, ["multiply/four products"]);

  r = run(["multiply.hex", "41 80 01 6a", "41 ff 00 6a"]);
  assert.equal(r.status, 1, "a bias one lower fails");
  assert.equal(r.row("multiply", "one product").firstWrong, 128);

  r = run(["oracle.mjs", "return best;", "return Math.floor(sum / 255);"]);
  assert.equal(r.status, 1, "an oracle that rounds down fails");
  assert.equal(r.row("multiply", "four products").verdict, "PROVED");
  assert.ok(r.row("multiply", "four products").wrong > 0);
  console.log(JSON.stringify({ ok: true, cases: n }));
} finally { rmSync(root, { recursive: true, force: true }); }
