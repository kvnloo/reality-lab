#!/usr/bin/env node
// ZERO=/path/to/zero node test-hex.mjs : hex-digit must fail when the claim, world, spec, bytes or oracle is wrong.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import isHexDigit from "./experiments/hex-digit/oracle.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const ZERO = process.env.ZERO;
assert.ok(ZERO, "set ZERO to the zero binary");
const root = mkdtempSync(join(tmpdir(), "lab-test-"));
let n = 0;
const run = (...edits) => {
  const dir = join(root, String(n++));
  cpSync(join(here, "experiments/hex-digit"), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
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
  assert.equal(r.status, 0, "unchanged hex-digit passes");
  for (const world of ["byte", "code point"]) {
    assert.equal(r.row("fold-first", world).wrong, 10);
    assert.equal(r.row("fold-first", world).firstWrong, 0x10);
  }
  assert.equal(r.row("low-byte", "code point").wrong, 95722);
  assert.equal(r.row("low-byte", "code point").firstWrong, 0x130);

  // Every byte in the 11 public cases of zerolang's codec/hex_is_valid (commit 4780f00e). fold-first is right for all of
  // them, so those cases alone would not catch it. The first byte it gets wrong is not among them.
  const used = [..."0123456789abcdefABCDEFgG /:"].map((s) => s.charCodeAt(0));
  const wasm = join(root, "fold-first.wasm");
  const packed = spawnSync(ZERO, ["pack", "--file", join(here, "experiments/hex-digit/fold-first.hex"), "--out", wasm], { encoding: "utf8" });
  assert.equal(packed.status, 0, packed.stderr);
  const { sample } = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasm))).exports;
  const wrong = (bytes) => bytes.filter((c) => sample(c) !== isHexDigit(c));
  assert.deepEqual(wrong(used), [], "fold-first is right for every byte in zerolang's cases");
  assert.deepEqual(wrong([...used, 0x10]), [0x10], "one control character is enough to catch it");

  r = run(["experiment.json", '"byte": "REFUTED"', '"byte": "PROVED"']);
  assert.equal(r.status, 1, "a wrong claim fails");
  assert.deepEqual(r.bad, ["fold-first/byte"]);

  // Shrink the larger world to end just before the first code point low-byte gets wrong, then include it.
  const world = (end) => [["1114112.spec.json", '"v": 1114112', `"v": ${end}`], ["experiment.json", "        1114112\n", `        ${end}\n`]];
  r = run(...world(0x130));
  assert.equal(r.row("low-byte", "code point").verdict, "PROVED", "low-byte is proved just short of U+0130");
  assert.deepEqual(r.bad, ["low-byte/code point"], "a world too short to show the fault fails the expectation");
  r = run(...world(0x131));
  assert.equal(r.status, 0, "one more code point restores the refutation");
  assert.equal(r.row("low-byte", "code point").replay.input, 0x130);

  r = run(["1114112.spec.json", '"v": 1114112', '"v": 304']);
  assert.equal(r.status, 1, "a spec shorter than its world fails");
  assert.deepEqual(r.bad, ["low-byte/code point"]);

  r = run(["two-checks.hex", "41 0a 49", "41 0b 49"]);
  assert.equal(r.status, 1, "a digit range one longer fails");
  assert.deepEqual(r.bad, ["two-checks/byte", "two-checks/code point"]);
  assert.equal(r.row("two-checks", "byte").replay.input, 0x3a, "the only wrong byte is the colon");

  r = run(["oracle.mjs", "A-Fa-f", "a-f"]);
  assert.equal(r.status, 1, "an oracle that forgets A-F fails");
  assert.equal(r.row("two-checks", "byte").verdict, "PROVED");
  assert.equal(r.row("two-checks", "byte").wrong, 6);
  console.log(JSON.stringify({ ok: true, cases: n }));
} finally { rmSync(root, { recursive: true, force: true }); }
