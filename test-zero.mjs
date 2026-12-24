#!/usr/bin/env node
// ZERO=/path/to/zero node test-zero.mjs : zero-string and the `steps` claim must fail when they should.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(process.env.ZERO, "set ZERO to the zero binary");
const ZERO = resolve(process.env.ZERO);
const root = mkdtempSync(join(tmpdir(), "lab-test-"));
const world = "up to 16 bytes", passed = [];
let n = 0;
const lab = (argv, zero = ZERO) => spawnSync(process.execPath, [join(here, "lab.mjs"), ...argv], { encoding: "utf8", maxBuffer: 1 << 26, env: { ...process.env, ZERO: zero } });
// A zero that passes everything through, except that `change(argv, out)` may edit the JSON answer.
const standIn = (change) => {
  const z = join(root, `zero-${n++}.mjs`);
  writeFileSync(z, `#!${process.execPath}
import { spawnSync } from "node:child_process";
const argv = process.argv.slice(2), change = ${change};
const r = spawnSync(${JSON.stringify(ZERO)}, argv, { encoding: "utf8", maxBuffer: 1 << 26 });
let out = r.stdout;
try { const o = JSON.parse(out); change(argv, o); out = JSON.stringify(o); } catch {}
process.stdout.write(out);
process.stderr.write(r.stderr);
process.exitCode = r.status;
`, { mode: 0o755 });
  return z;
};
const edit = (dir, file, change) => { const p = join(dir, file), o = JSON.parse(readFileSync(p, "utf8")); change(o); writeFileSync(p, JSON.stringify(o)); };
const copy = () => {
  const dir = join(root, String(n++));
  cpSync(join(here, "experiments/zero-string"), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
  return dir;
};
// One candidate, with strings of at most 3 bytes. `change` edits the candidate and its world.
const small = (candidate, change = () => {}) => {
  const dir = copy();
  edit(dir, "experiment.json", (e) => {
    e.candidates = { [candidate]: e.candidates[candidate] };
    e.worlds[world].lengths = [0, 1, 2, 3];
    change(e.candidates[candidate], e.worlds[world]);
  });
  edit(dir, "16.spec.json", (s) => { assert.equal(s.requires[0].b.v, 16); s.requires[0].b.v = 3; });
  return dir;
};
const passes = (name, dir, zero, flags = []) => {
  const r = lab(["check", dir, ...flags], zero);
  assert.equal(r.status, 0, `${name}: ${r.stderr}`);
  assert.equal(r.stderr, "", name);
  passed.push(name);
  return JSON.parse(r.stdout).rows;
};
// The one row fails for exactly one reason.
const fails = (name, dir, reason, zero) => {
  const r = lab(["check", dir], zero);
  assert.equal(r.status, 1, name);
  assert.ok(r.stdout, `${name}: ${r.stderr}`);
  const [row] = JSON.parse(r.stdout).rows, start = `FAILED ${row.candidate} in ${world}: `;
  assert.ok(r.stderr.startsWith(start), `${name}: ${r.stderr}`);
  assert.match(r.stderr.slice(start.length).trimEnd(), reason, name);
  passed.push(name);
  return row;
};

try {
  // The whole experiment, on the command line and through zero mcp. Every answer is proved, and only stops-at-first takes different steps.
  for (const flags of [[], ["--agent"]]) {
    const rows = passes(["zero-string", ...flags].join(" "), copy(), ZERO, flags);
    assert.deepEqual(rows.map((r) => [r.candidate, r.verdict, r.wrong, r.steps.same, r.steps.runs]),
      [["stops-at-first", "PROVED", 0, false, 168], ["or-all", "PROVED", 0, true, 168], ["branch-each", "PROVED", 0, true, 168]]);
    const { length, at, strings: [a, b] } = rows[0].steps.differ;
    assert.deepEqual([length, at, a.bytes, b.bytes], [1, 65535, "00", "ff"]);
    assert.ok(b.steps < a.steps, `the early exit is shorter: ${b.steps} and ${a.steps}`);
  }

  // The early exit is proved right, and still fails when it claims equal steps. The two strings it names are replayed here again.
  const leak = fails("an early exit that claims equal steps", small("stops-at-first", (c) => { c.steps = "same"; }),
    /^experiment\.json says the steps are the same, but for length 1 at address 65535, zero trace takes \d+ for bytes 00 and \d+ for bytes ff$/);
  assert.deepEqual([leak.verdict, leak.wrong], ["PROVED", 0]);
  const wasm = (candidate) => {
    const out = join(root, `${candidate}.wasm`);
    const r = spawnSync(ZERO, ["pack", "--file", join(here, "experiments/zero-string", `${candidate}.hex`), "--out", out], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return out;
  };
  for (const { bytes, steps } of leak.steps.differ.strings) {
    const r = spawnSync(ZERO, ["trace", "--wasm", wasm("stops-at-first"), "--invoke", "is_zero", "--arg", "i32:65535", "--arg", "i32:1", "--mem-write", `65535:${bytes}`, "--json"], { encoding: "utf8" });
    assert.equal(JSON.parse(r.stdout).steps, steps, `replaying ${bytes}`);
  }
  fails("equal steps that are claimed to differ", small("or-all", (c) => { c.steps = "differ"; }),
    /^experiment\.json says the steps differ, but in 12 runs, zero trace takes the same number for every string of one length$/);

  // An interpreter that counts one step more for memory that ends in these bytes. The last piece of memory starts at 49152.
  const slower = (bytes) => standIn(`(argv, o) => { if (argv[0] === "trace" && argv.some((a) => a.startsWith("49152:") && a.endsWith("${bytes}"))) o.steps++; }`);
  fails("one string with one more step", small("or-all"), /for length 2 at address 65534, zero trace takes \d+ for bytes 0000 and \d+ for bytes ffff$/, slower("00ffff"));
  fails("a wrong answer while counting", small("or-all"), /^while counting steps for length 1 at address 65535 \(bytes 00\), V8 returns 1 but zero trace returns 0$/,
    standIn(`(argv, o) => { if (argv[0] === "trace" && argv.includes("i32:65535")) o.values[0].hex = "0x00000000"; }`));
  // Only `also` has a string with two different bytes that are not zero, so only then is a step more for it seen.
  const odd = slower("0102");
  passes("an odd string goes unseen without also", small("or-all"), odd);
  fails("also shows it", small("or-all", (c, w) => { w.also = ["\u0001\u0002"]; }), /zero trace takes \d+ for bytes 0000 and \d+ for bytes 0102$/, odd);

  // Without a claim nothing is counted, and adding one runs the row again.
  const cached = small("or-all", (c) => { delete c.steps; });
  assert.equal(passes("no claim", cached)[0].steps, undefined);
  assert.equal(passes("no claim, again", cached)[0].reused, true);
  edit(cached, "experiment.json", (e) => { e.candidates["or-all"].steps = "same"; });
  const [counted] = passes("a new claim runs again", cached);
  assert.deepEqual([counted.reused, counted.steps.runs], [false, 12]);

  // The steps are part of a recorded result.
  const shared = small("stops-at-first");
  assert.equal(lab(["record", shared]).status, 0);
  assert.equal(lab(["replay", shared]).status, 0);
  edit(shared, "result.json", (r) => { r.rows[0].steps.differ.strings[1].steps++; });
  assert.equal(lab(["replay", shared]).status, 1, "a changed step count fails the replay");
  passed.push("record and replay");

  const bad = lab(["check", small("or-all", (c) => { c.steps = "equal"; })]);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^CANNOT CHECK .*: experiment\.json: candidates\.or-all\.steps must be "same" or "differ", not "equal"\n$/);
  passed.push("an unknown claim");

  // Equal steps are not a proof of constant time: zerolang's own check refuses branch-each, which takes equal steps.
  const read = (f) => JSON.parse(readFileSync(join(here, "experiments/zero-string", f), "utf8"));
  const { secrets, ...rest } = read("secret.spec.json");
  assert.ok(secrets);
  assert.deepEqual(rest, read("16.spec.json"), "the two specs differ only in what is secret");
  for (const [candidate, verdict, code] of [["or-all", "SIDE_CHANNEL_PROVED", "ok"], ["branch-each", "SIDE_CHANNEL_FAILED", "ct-secret-branch"], ["stops-at-first", "SIDE_CHANNEL_FAILED", "ct-secret-branch"]]) {
    const r = spawnSync(ZERO, ["--experimental=prove", "prove", "--target", "wasm32", "--wasm", wasm(candidate), "--func", "is_zero",
      "--spec", join(here, "experiments/zero-string/secret.spec.json"), "--mode", "side-channel", "--no-cache"], { encoding: "utf8" });
    const o = JSON.parse(r.stdout);
    assert.deepEqual([r.status === 0, o.verdict, o.code], [code === "ok", verdict, code], `${candidate}: ${r.stdout}`);
    passed.push(`constant-time check of ${candidate}`);
  }
  console.log(JSON.stringify({ ok: true, cases: passed.length }));
} finally { rmSync(root, { recursive: true, force: true }); }
