#!/usr/bin/env node
// ZERO=/path/to/zero node test-dotdot.mjs : dotdot-path, the `also` strings and the `solver` choice must fail when they should.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(process.env.ZERO, "set ZERO to the zero binary");
const ZERO = resolve(process.env.ZERO);
const root = mkdtempSync(join(tmpdir(), "lab-test-"));
const passed = [];
let n = 0;
const edit = (dir, file, change) => { const p = join(dir, file), o = JSON.parse(readFileSync(p, "utf8")); change(o); writeFileSync(p, JSON.stringify(o)); };
const swap = (dir, file, from, to) => {
  const p = join(dir, file), s = readFileSync(p, "utf8");
  assert.equal(s.split(from).length, 2, `${file}: expected one match for ${from}`);
  writeFileSync(p, s.replace(from, to));
};
const copy = (change = () => {}) => {
  const dir = join(root, String(n++));
  cpSync(join(here, "experiments/dotdot-path"), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
  change(dir);
  return dir;
};
// One candidate, with paths of at most 4 bytes.
const small = (candidate, also, change = () => {}) => copy((d) => {
  edit(d, "experiment.json", (e) => {
    const w = e.worlds["up to 16 bytes"];
    e.candidates = { [candidate]: e.candidates[candidate] };
    e.worlds = { "up to 16 bytes": { spec: w.spec, lengths: [0, 1, 2, 3, 4], fill: w.fill, ...(also && { also }) } };
  });
  edit(d, "16.spec.json", (s) => { assert.equal(s.requires[0].b.v, 16); s.requires[0].b.v = 4; });
  change(d);
});
const check = (dir, flags = [], env = {}) => {
  const r = spawnSync(process.execPath, [join(here, "lab.mjs"), "check", dir, ...flags], { encoding: "utf8", maxBuffer: 1 << 26, env: { ...process.env, ZERO, ...env } });
  return { status: r.status, said: r.stderr.trimEnd(), rows: r.stdout ? JSON.parse(r.stdout).rows : null };
};
const passes = (name, dir, flags) => {
  const r = check(dir, flags);
  assert.equal(r.status, 0, `${name}: ${r.said}`);
  assert.equal(r.said, "", name);
  passed.push(name);
  return r.rows;
};
const fails = (name, dir, patterns, env) => {
  const r = check(dir, [], env);
  assert.equal(r.status, 1, name);
  assert.equal(r.said.split("\n").length, 1, `${name}: ${r.said}`);
  for (const p of patterns) assert.match(r.said, p, name);
  passed.push(name);
  return r.rows?.[0];
};

try {
  // The whole experiment, on the command line and through zero mcp. zerolang's own choice of solver gives no verdict for last-four.
  for (const flags of [[], ["--agent"]]) {
    const rows = passes(["dotdot-path", ...flags].join(" "), copy(), flags);
    const row = (c, w) => rows.find((r) => r.candidate === c && r.world === w);
    assert.equal(rows.length, 6);
    assert.deepEqual(rows.map((r) => r.wrong), [0, 0, 4, 0, 134604, 120]);
    for (const r of rows) assert.equal(r.inputs, r.world === "up to 2 bytes" ? 3072 : 138832);
    assert.deepEqual(row("any-two-dots", "up to 16 bytes").firstWrong, { at: 0, length: 3, bytes: "2e2e2e", around: 46, expected: 0, v8: 1 });
    assert.deepEqual(row("between-slashes", "up to 2 bytes").firstWrong, { at: 0, length: 2, bytes: "2e2e", around: 46, expected: 1, v8: 0 });
  }

  const claim = (d, c, v) => edit(d, "experiment.json", (e) => { e.candidates[c].expect["up to 16 bytes"] = v; });
  fails("a wrong claim", small("any-two-dots", null, (d) => claim(d, "any-two-dots", "PROVED")), [/expects PROVED, but the result is REFUTED/, /\(bytes 2e2e2e\): V8 returns 1, the oracle says 0$/]);
  fails("a start that is not a slash", small("last-four", null, (d) => swap(d, "last-four.hex", "41 2f 21 03", "41 2e 21 03")), [/expects PROVED, but the result is REFUTED/, /\(bytes 2e2e\): V8 returns 0, the oracle says 1/]);

  // weak.spec.json asks only for 0 or 1, and 0 for an empty path. Under it zero proves the wrong candidates too, and claiming PROVED
  // does not get them past `lab check`. The same files with 16.spec.json are refuted.
  const under = (candidate, spec) => copy((d) => edit(d, "experiment.json", (e) => {
    const c = e.candidates[candidate], w = e.worlds["up to 16 bytes"];
    e.candidates = { [candidate]: { ...c, expect: { "up to 16 bytes": "PROVED" } } };
    e.worlds = { "up to 16 bytes": { ...w, spec } };
  }));
  const specDiffers = /the spec and the oracle disagree in 4243 of 8490 cases, first answer 1 for length 1 at address 0 \(bytes 2e\): the spec accepts it, the oracle does not$/;
  for (const [candidate, wrong, first] of [["between-slashes", 120, "2e2e"], ["any-two-dots", 134604, "2e2e2e"]]) {
    const weak = fails(`${candidate} is proved under the weak spec`, under(candidate, "weak.spec.json"),
      [/: the proof passed, but V8 and the oracle differ for /, specDiffers]);
    assert.deepEqual([weak.verdict, weak.wrong, weak.firstWrong.bytes, weak.spec.wrong], ["PROVED", wrong, first, 4243]);
    const full = fails(`${candidate} is refuted under the full spec`, under(candidate, "16.spec.json"), [/expects PROVED, but the result is REFUTED/]);
    assert.deepEqual([full.verdict, full.wrong, full.firstWrong.bytes, full.spec.wrong], ["REFUTED", wrong, first, 0]);
  }
  // A right candidate gives V8 nothing to find, so only the comparison of spec and oracle shows that its proof says too little.
  const right = fails("a right candidate under the weak spec", under("last-four", "weak.spec.json"), [/^FAILED last-four in up to 16 bytes: the spec and the oracle disagree/, specDiffers]);
  assert.deepEqual([right.verdict, right.wrong], ["PROVED", 0]);

  // Nothing but "/../" shows a mistake that needs two slashes, and only `also` has such a path. Each case is run without it and with it.
  const twoSlashes = ["/../"];
  const blind = (d) => { swap(d, "oracle.mjs", "=> ", "=> bytes.toString() === \"/../\" ? 0 : "); };
  passes("an oracle wrong about /../ goes unseen without also", small("last-four", null, blind));
  fails("also shows it in V8 and in the spec", small("last-four", twoSlashes, blind),
    [/: the proof passed, but V8 and the oracle differ for 4 of \d+ runs, first for length 4 at address 0 \(bytes 2f2e2e2f\): V8 returns 1, the oracle says 0; /,
      /the spec and the oracle disagree in 2 of \d+ cases, first answer 0 for length 4 at address 65532 \(bytes 2f2e2e2f\)/]);
  // This one also returns 0 when the first byte is a slash and the last byte read is one, so only "/../" is wrong.
  const misses = (d) => {
    swap(d, "last-four.hex", "0a 4b 01 49", "0a 54 01 52");
    swap(d, "last-four.hex", "41 af dc b8 f9 02 46 ", "41 af dc b8 f9 02 46 20 00 2d 00 00 41 2f 47 71 ");
    // The offsets after the longer line no longer match, so drop them all.
    const p = join(d, "last-four.hex");
    writeFileSync(p, readFileSync(p, "utf8").replace(/^[0-9a-f]{4}: /gm, "").replace(/;.*$/gm, ""));
    claim(d, "last-four", "REFUTED");
  };
  fails("a candidate wrong about /../ cannot be replayed without also", small("last-four", null, misses),
    [/the proof was refuted, but V8 and the oracle agree on all \d+ runs/, /no string tried is wrong for the counterexample, length 4 /]);
  const [found] = passes("also has the bytes to replay", small("last-four", twoSlashes, misses));
  assert.deepEqual([found.wrong, found.firstWrong.bytes, found.replay.bytes, found.replay.v8, found.replay.zero], [4, "2f2e2e2f", "2f2e2e2f", 0, 0]);

  // An edit to `also` or `solver` runs the row again.
  const cached = small("any-two-dots", twoSlashes);
  assert.equal(passes("first run", cached)[0].reused, false);
  assert.equal(passes("second run reuses it", cached)[0].reused, true);
  edit(cached, "experiment.json", (e) => { e.worlds["up to 16 bytes"].also = ["a..b"]; });
  assert.equal(passes("other also strings run again", cached)[0].reused, false);
  edit(cached, "experiment.json", (e) => { delete e.solver; });
  assert.equal(passes("another solver runs again", cached)[0].reused, false);

  // A machine without the solver the experiment names.
  const bin = join(root, "bin");
  mkdirSync(bin);
  const z3 = process.env.PATH.split(delimiter).map((p) => join(p, "z3")).find((p) => spawnSync(p, ["--version"]).status === 0);
  assert.ok(z3, "z3 is on PATH");
  symlinkSync(z3, join(bin, "z3"));
  fails("no bitwuzla", small("last-four"), [/zero prove reached no verdict \(ERROR\): .*bitwuzla/], { PATH: bin });

  const field = (name, change, pattern) => fails(name, small("last-four", twoSlashes, (d) => edit(d, "experiment.json", change)), [/^CANNOT CHECK /, pattern]);
  field("an unknown solver", (e) => { e.solver = "cvc5"; }, /: solver must be "z3" or "bitwuzla", not "cvc5"$/);
  const also = (name, value) => field(name, (e) => { e.worlds["up to 16 bytes"].also = value; }, /also must be a list of strings, each with one of the world's lengths and no character above 255, not /);
  also("an empty also", []);
  also("an also string of another length", ["a/../b"]);
  also("an also entry that is not a string", [[47, 46, 46, 47]]);
  also("an also character that is not one byte", ["/\u2025/a"]);
  console.log(JSON.stringify({ ok: true, cases: passed.length }));
} finally { rmSync(root, { recursive: true, force: true }); }
