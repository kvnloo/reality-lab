#!/usr/bin/env node
// ZERO=/path/to/zero node test-solutions.mjs : the solutions must fail when the world, claim, bytes or oracle is wrong.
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
const run = (name, file, from, to) => {
  const dir = join(root, String(n++));
  cpSync(join(here, "solutions", name), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
  if (file) {
    const s = readFileSync(join(dir, file), "utf8");
    assert.equal(s.split(from).length, 2, `the text to change occurs once in ${file}`);
    writeFileSync(join(dir, file), s.replace(from, to));
  }
  const r = spawnSync(process.execPath, [join(here, "lab.mjs"), "check", dir], { encoding: "utf8" });
  assert.ok(r.stdout, r.stderr);
  const out = JSON.parse(r.stdout);
  return { status: r.status, row: (c, w) => out.rows.find((x) => x.candidate === c && x.world === w) };
};
// Bytes in the code section, as declared by its own size field.
const codeSize = (hex) => {
  const wasm = join(root, `${n++}.wasm`);
  const p = spawnSync(process.env.ZERO, ["pack", "--file", hex, "--out", wasm], { encoding: "utf8" });
  assert.equal(p.status, 0, p.stderr || p.stdout);
  const b = readFileSync(wasm);
  const leb = (at) => { let v = 0, s = 0, c; do { c = b[at++]; v |= (c & 127) << s; s += 7; } while (c & 128); return [v, at]; };
  for (let at = 8; at < b.length;) {
    const [size, body] = leb(at + 1);
    if (b[at] === 10) return size;
    at = body + size;
  }
  assert.fail(`${hex}: no code section`);
};
const smallerThanWide = (hex) => assert.ok(codeSize(hex) < codeSize(join(here, "experiments/frame-clock/wide.hex")), "code section is not smaller than wide's");
try {
  assert.equal(run("longest-short").status, 0, "unchanged longest-short passes");
  assert.equal(run("clock-30-24").status, 0, "unchanged clock-30-24 passes");

  let r = run("longest-short", "experiment.json", '"528 frames": "REFUTED"', '"528 frames": "PROVED"');
  assert.equal(r.status, 1, "claiming one more frame fails");
  assert.equal(r.row("short", "528 frames").replay.input, 527);

  r = run("longest-short", "527.spec.json", '"v": 527', '"v": 528');
  assert.equal(r.status, 1, "a spec one frame longer than its world fails");
  assert.equal(r.row("short", "527 frames").verdict, "REFUTED");

  const single = join(here, "solutions/longest-short/single.hex");
  assert.equal(codeSize(single), 14);
  smallerThanWide(single);
  assert.throws(() => smallerThanWide(join(here, "experiments/frame-clock/short.hex")), /not smaller than wide's/, "an equal code section fails");
  for (const w of ["288", "576"])
    assert.deepEqual(JSON.parse(readFileSync(join(here, `solutions/longest-short/${w}.spec.json`), "utf8")),
      JSON.parse(readFileSync(join(here, `experiments/frame-clock/${w}.spec.json`), "utf8")), "single is proved against the original specs");

  r = run("longest-short", "single.hex", "41 ab 95 04 6c", "41 aa 95 04 6c");
  assert.equal(r.status, 1, "a multiplier one lower fails");
  assert.equal(r.row("single", "12s").verdict, "REFUTED");
  assert.equal(r.row("single", "12s").firstWrong, 24);

  r = run("clock-30-24", "quarter.hex", "41 02 76", "41 03 76");
  assert.equal(r.status, 1, "a wrong shift fails");
  assert.equal(r.row("quarter", "12s").verdict, "REFUTED");
  assert.equal(r.row("quarter", "12s").firstWrong, 4);

  r = run("clock-30-24", "oracle.mjs", "frame * 30", "frame * 25");
  assert.equal(r.status, 1, "an oracle for another clock fails");
  assert.equal(r.row("quarter", "12s").verdict, "PROVED");
  assert.ok(r.row("quarter", "12s").wrong > 0);
  console.log(JSON.stringify({ ok: true, cases: n }));
} finally { rmSync(root, { recursive: true, force: true }); }
