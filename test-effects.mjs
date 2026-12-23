#!/usr/bin/env node
// ZERO=/path/to/zero node test-effects.mjs : the effects check must fail when the claim, the module or the replay is wrong.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const ZERO = process.env.ZERO;
assert.ok(ZERO, "set ZERO to the zero binary");
const root = mkdtempSync(join(tmpdir(), "lab-test-"));
let n = 0;
// Each case is a fresh copy over 20 ms, one candidate claim per world, changed by `edit`.
const run = (edit = () => {}, env = {}) => {
  const dir = join(root, String(n++));
  cpSync(join(here, "experiments/ocean-effects"), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
  const exp = JSON.parse(readFileSync(join(dir, "experiment.json"), "utf8"));
  exp.worlds.camera.t = exp.worlds.time.t = [0, 20];
  edit(exp, dir);
  writeFileSync(join(dir, "experiment.json"), JSON.stringify(exp));
  const r = spawnSync(process.execPath, [join(here, "lab.mjs"), "check", dir], { encoding: "utf8", env: { ...process.env, ...env } });
  const out = r.stdout ? JSON.parse(r.stdout) : null;
  return { status: r.status, stderr: r.stderr, row: (c, w) => out.rows.find((x) => x.candidate === c && x.world === w) };
};
const patchHex = (dir, from, to) => {
  const p = join(dir, "ocean.hex"), s = readFileSync(p, "utf8");
  assert.equal(s.split(from).length, 2, "the bytes to change occur once");
  writeFileSync(p, s.replace(from, to));
};
try {
  assert.equal(run().status, 0, "unchanged control passes");

  let r = run((e) => { e.candidates["view-and-waves"].expect.camera = "HOLDS"; });
  assert.equal(r.status, 1, "claiming that the camera moves the waves fails");
  assert.equal(r.row("view-and-waves", "camera").verdict, "REFUTED");

  r = run((e) => { e.candidates["view-and-waves"].changes = e.candidates["view-and-waves"].changes.filter((c) => c !== "Hmin"); });
  assert.equal(r.status, 1, "leaving one changed output out of a claim fails");
  assert.equal(r.row("view-and-waves", "time").verdict, "REFUTED");

  // Store f32(flags) over Hmax[0] instead of its uniform slot, so the camera leaks into the wave bounds.
  r = run((e, dir) => patchHex(dir, "41 00 20 03 b2 38 02 a8 a2 a1 02", "41 00 20 03 b2 38 02 80 e0 a0 02"));
  assert.equal(r.status, 1, "a module whose camera touches the waves fails");
  assert.deepEqual(r.row("view-only", "camera").example.changed, ["uniforms", "Hmax"]);
  assert.equal(r.row("view-only", "camera").replay.sameBytes, true);

  // An interpreter that returns one wrong byte must not pass, even though every verdict is as expected.
  const liar = join(root, "liar.mjs");
  writeFileSync(liar, `#!${process.execPath}
import { spawnSync } from "node:child_process";
import { writeSync } from "node:fs";
const a = process.argv.slice(2);
const r = spawnSync(${JSON.stringify(ZERO)}, a, { encoding: "utf8", maxBuffer: 1 << 26 });
let s = r.stdout;
if (a[0] === "trace") { const j = JSON.parse(s); j.memDumpHex = (j.memDumpHex.startsWith("00") ? "01" : "00") + j.memDumpHex.slice(2); s = JSON.stringify(j); }
for (let b = Buffer.from(s); b.length; ) b = b.subarray(writeSync(1, b));
process.exitCode = r.status;
`, { mode: 0o755 });
  r = run(() => {}, { ZERO: liar });
  assert.equal(r.status, 1, r.stderr || "an interpreter that disagrees with V8 fails");
  assert.equal(r.row("view-only", "camera").verdict, "HOLDS");
  assert.equal(r.row("view-only", "camera").replay.sameBytes, false);

  r = run((e) => { e.candidates["view-only"].changes = ["uniform"]; });
  assert.notEqual(r.status, 0, "a misspelled output is refused");
  assert.match(r.stderr, /unknown output/);

  r = run((e) => { e.worlds.time.t = [0, 0]; });
  assert.notEqual(r.status, 0, "an empty world is refused");
  assert.match(r.stderr, /has no pairs/);
  console.log(JSON.stringify({ ok: true, cases: n }));
} finally { rmSync(root, { recursive: true, force: true }); }
