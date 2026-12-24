#!/usr/bin/env node
// ZERO=/path/to/zero node test-buffer.mjs : a "buffer" experiment must fail, and say why, when anything in it or around it is wrong.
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
let n = 0;
const passed = [];
const lab = (argv, zero = ZERO, engine = here) => spawnSync(process.execPath, [join(engine, "lab.mjs"), ...argv], { encoding: "utf8", maxBuffer: 1 << 26, env: { ...process.env, ZERO: zero } });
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
const swap = (dir, file, from, to) => {
  const p = join(dir, file), s = readFileSync(p, "utf8");
  assert.equal(s.split(from).length, 2, `${file}: expected one match for ${from}`);
  writeFileSync(p, s.replace(from, to));
};
// One candidate in one world, with strings of at most 4 bytes so that a check takes a second or two.
const small = (candidate, world, change = () => {}) => {
  const dir = join(root, String(n++));
  cpSync(join(here, "experiments/hex-string"), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
  edit(dir, "experiment.json", (e) => {
    e.candidates = { [candidate]: e.candidates[candidate] };
    e.worlds = { [world]: { ...e.worlds[world], lengths: e.worlds[world].lengths.filter((l) => l <= 4) } };
  });
  const spec = world === "any length" ? "any.spec.json" : "even.spec.json";
  edit(dir, spec, (s) => { assert.equal(s.requires[0].b.v, 16); s.requires[0].b.v = 4; });
  change(dir, spec);
  return dir;
};
const rows = (r) => { assert.ok(r.stdout, r.stderr); return JSON.parse(r.stdout).rows; };
const passes = (name, dir, flags = [], zero = ZERO) => {
  const r = lab(["check", dir, ...flags], zero);
  assert.equal(r.status, 0, `${name}: ${r.stderr}`);
  assert.equal(r.stderr, "", name);
  passed.push(name);
  return rows(r);
};
// The one row fails with exactly these reasons, on one line, and no others.
const fails = (name, dir, patterns, zero = ZERO, flags = []) => {
  const r = lab(["check", dir, ...flags], zero), [row] = rows(r);
  assert.equal(r.status, 1, name);
  assert.equal(row.ok, false, name);
  const said = r.stderr.trimEnd();
  assert.ok(said.startsWith(`FAILED ${row.candidate} in ${row.world}: `) && !said.includes("\n"), `${name}: ${said}`);
  for (const p of patterns) assert.match(said, p, name);
  // A surprising verdict and the first wrong run share one reason, joined by the same "; " that separates reasons.
  assert.equal(said.split("; ").length, patterns.length, `${name}: ${said}`);
  passed.push(name);
  return row;
};
const stopped = (name, dir, pattern) => {
  const r = lab(["check", dir]);
  assert.equal(r.status, 1, name);
  assert.equal(r.stdout, "", name);
  assert.equal(r.stderr.split("\n").length, 2, `${name}: ${r.stderr}`);
  assert.match(r.stderr, pattern, name);
  passed.push(name);
};

try {
  // The whole experiment.
  const all = passes("hex-string", (() => { const d = join(root, "all"); cpSync(join(here, "experiments/hex-string"), d, { recursive: true, filter: (p) => !p.endsWith(".lab") }); return d; })());
  const row = (c, w) => all.find((r) => r.candidate === c && r.world === w);
  assert.equal(all.length, 6);
  for (const r of all) {
    assert.equal(r.inputs, r.world === "any length" ? 138788 : 73476);
    assert.equal(r.spec.wrong, 0);
    assert.ok(r.spec.cases > 0);
  }
  // Reading past the end: only an odd length shows it, and only at the very end of memory does it trap.
  const past = row("two-by-two", "any length");
  assert.equal(past.wrong, 6448);
  assert.deepEqual(past.firstWrong, { at: 65535, length: 1, bytes: "30", around: 48, expected: 0, v8: "trapped" });
  assert.deepEqual([past.replay.at + past.replay.length, past.replay.v8, past.replay.zero], [65536, "trapped", "trapped"]);
  // Skipping the last byte: a wrong answer rather than a trap.
  for (const world of ["even length", "any length"]) {
    const early = row("stops-early", world);
    assert.equal(early.wrong, 7488);
    assert.deepEqual(early.firstWrong, { at: 0, length: 2, bytes: "3000", around: 48, expected: 0, v8: 1 });
    assert.deepEqual([early.replay.expected, early.replay.v8, early.replay.zero], [0, 1, 1]);
    assert.doesNotMatch(early.replay.bytes, /^3*0*(?:30)*$/, "the last byte is the bad one");
  }

  // Wrong claims, candidates, hints, specs and oracles.
  const claim = (dir, c, w, v) => edit(dir, "experiment.json", (e) => { e.candidates[c].expect[w] = v; });
  fails("a wrong claim", small("two-by-two", "any length", (d) => claim(d, "two-by-two", "any length", "PROVED")),
    [/expects PROVED, but the result is REFUTED/, /V8 and the oracle differ for \d+ of \d+ runs, first for length 1 at address 65535 \(bytes 30\): V8 trapped, the oracle says 0$/]);
  const colon = fails("a digit range one longer", small("one-by-one", "even length", (d) => swap(d, "one-by-one.hex", "41 0a 4f", "41 0b 4f")),
    [/expects PROVED, but the result is REFUTED/, /V8 returns 1, the oracle says 0$/]);
  assert.match(colon.replay.bytes, /3a/, "the colon is the wrong byte");
  fails("hints that forget that memory stays the same", small("one-by-one", "even length", (d) =>
    edit(d, "one-by-one.hints.json", (h) => { const a = h.invariants[0].expr.args; assert.equal(a.shift().op, "mem_unchanged_all"); })),
  [/expects PROVED, but the result is REFUTED/, /the proof was refuted, but V8 and the oracle agree on all \d+ runs/, /no string tried is wrong for the counterexample, length \d+ at address \d+, so the hints may be too weak to prove this$/]);
  fails("a hint at the wrong place", small("one-by-one", "even length", (d) => edit(d, "one-by-one.hints.json", (h) => { h.invariants[0].offset = "0x42"; })),
    [/zero prove reached no verdict \(ERROR\): .*did not match any instruction$/]);
  const empty = (d, s) => edit(d, s, (o) => { o.ensures.length = 1; assert.equal(o.ensures[0].op, "mem_unchanged_all"); });
  fails("a spec that says nothing about the answer", small("one-by-one", "even length", empty),
    [/: the spec and the oracle disagree in \d+ of \d+ cases, first answer 0 for length 0 at address 0: the spec accepts it, the oracle does not$/]);
  fails("a candidate that passes only because the spec is empty", small("stops-early", "even length", (d, s) => { empty(d, s); claim(d, "stops-early", "even length", "PROVED"); }),
    [/: the proof passed, but V8 and the oracle differ/, /the spec and the oracle disagree/]);
  fails("a spec that skips the first byte", small("one-by-one", "even length", (d, s) => {
    edit(d, s, (o) => { o.ensures[1].cond.args[1].lo.v = 1; });
    edit(d, "experiment.json", (e) => { delete e.candidates["one-by-one"].expect; });
  }), [/the proof was refuted, but V8/, /no string tried is wrong/, /the spec and the oracle disagree in \d+ of \d+ cases, first answer 0 for length 2 at address 65534 \(bytes cf30\)/]);
  fails("a spec that does not allow one of the lengths", small("two-by-two", "any length", (d, s) => edit(d, s, (o) => { o.requires[0].b.v = 3; })),
    [/the spec and the oracle disagree in \d+ of \d+ cases, first answer 0 for length 4 at address 0 .*requires\[0\] evaluated to false$|first answer 1 for length 4 at address 0 .*requires\[0\] evaluated to false$/]);
  fails("an oracle that forgets A-F", small("one-by-one", "even length", (d) => swap(d, "oracle.mjs", "A-Fa-f", "a-f")),
    [/: the proof passed, but V8 and the oracle differ .*V8 returns 1, the oracle says 0/, /the spec and the oracle disagree/]);

  // A module that returns the right answer but writes: valid(buf, len) stores 7 at buf and returns 1.
  const writes = small("one-by-one", "even length", (d, s) => {
    writeFileSync(join(d, "one-by-one.hex"), `0000: 00 61 73 6d 01 00 00 00        ; magic, version
0008: 01 07 01 60 02 7f 7f 01 7f     ; type 0: (i32, i32) -> (i32)
0011: 03 02 01 00 05 04 01 01 01 01  ; 1 function, 1 memory of 1 page
001b: 07 12 02 06 6d 65 6d 6f 72 79 02 00  ; "memory" -> memory 0
0027: 05 76 61 6c 69 64 00 00        ; "valid" -> func 0
002f: 0a 0d 01 0b 00                 ; code section, 1 body, 0 locals
0034: 20 00 41 07 3a 00 00           ; mem[buf] = 7
003b: 41 01 0b                       ; return 1
`);
    writeFileSync(join(d, "oracle.mjs"), "export default () => 1;\n");
    edit(d, "one-by-one.hints.json", (h) => { h.invariants = []; });
    edit(d, s, (o) => {
      o.requires.push({ op: "eq", a: { op: "param", name: "len" }, b: { op: "lit", sort: "u64", v: 2 } });
      o.ensures[1] = o.ensures[1].then;
    });
    edit(d, "experiment.json", (e) => { e.worlds["even length"].lengths = [2]; e.candidates["one-by-one"].expect = { "even length": "REFUTED" }; });
  });
  const [wrote] = passes("a candidate that writes to memory is refuted", writes);
  assert.deepEqual([wrote.verdict, wrote.firstWrong.v8, wrote.replay.v8, wrote.replay.zero], ["REFUTED", "wrote to memory", "wrote to memory", "wrote to memory"]);

  // A zero that lies or loses things.
  const past2 = () => small("two-by-two", "any length"), early2 = () => small("stops-early", "even length");
  fails("an interpreter with another answer", early2(), [/V8 returns 1 but zero trace returns 0$/], standIn((argv, o) => { if (argv[0] === "trace") o.values[0].hex = "0x00000000"; }));
  fails("an interpreter that writes", early2(), [/V8 returns 1 but zero trace wrote to memory$/], standIn((argv, o) => { if (argv[0] === "trace") o.memDumpHex = "ff" + o.memDumpHex.slice(2); }));
  fails("an interpreter that does not trap", past2(), [/V8 trapped but zero trace stopped: out of fuel$/], standIn((argv, o) => { if (argv[0] === "trace") { o.status = "exhausted"; o.reason = "out of fuel"; } }));
  fails("a proof of something false", small("stops-early", "even length", (d) => claim(d, "stops-early", "even length", "PROVED")),
    [/: the proof passed, but V8 and the oracle differ for \d+ of \d+ runs, first for length 2 at address 0 \(bytes 3000\): V8 returns 1, the oracle says 0$/],
    standIn((argv, o) => { if (o.verdict === "REFUTED") { o.verdict = "PROVED"; delete o.counterexample; } }));
  const lost = fails("a counterexample that never comes", past2(), [/: the refutation came without a counterexample to replay$/], standIn((argv, o) => { delete o.counterexample; }));
  assert.equal(lost.asked, 3);
  fails("a counterexample of another length", past2(), [/the counterexample has length 5, which this world does not cover$/],
    standIn((argv, o) => { const set = (k, v) => { o.counterexample.assignments.find((a) => a.name === k).value = v; }; if (o.counterexample) { set("w0_local0", "#x0000fffb"); set("w0_local1", "#x00000005"); } }));
  fails("a counterexample outside memory", past2(), [/no string tried is wrong for the counterexample, length 1 at address 65536/],
    standIn((argv, o) => { if (o.counterexample) { const set = (k, v) => { o.counterexample.assignments.find((a) => a.name === k).value = v; }; set("w0_local0", "#x00010000"); set("w0_local1", "#x00000001"); } }));

  // Through zero mcp, with the same hints.
  const [viaAgent] = passes("--agent", past2(), ["--agent"]);
  assert.deepEqual(viaAgent.agent, { cli: "REFUTED", same: true });

  // An edit to the hints reruns the proof, and nothing else does.
  const cached = early2();
  assert.equal(passes("first run", cached)[0].reused, false);
  assert.equal(passes("second run reuses it", cached)[0].reused, true);
  edit(cached, "stops-early.hints.json", (h) => { h.invariants[0].label = "another name"; });
  assert.equal(passes("new hints run again", cached)[0].reused, false);

  // Fork, run the copy with its own engine, record and replay.
  const fork = join(root, "fork");
  assert.equal(lab(["fork", early2(), fork]).status, 0);
  assert.equal(lab(["check", fork, "--fresh"], ZERO, fork).status, 0, "a fork runs with its own engine files");
  assert.equal(lab(["record", fork]).status, 0);
  assert.equal(lab(["replay", fork]).status, 0);
  edit(fork, "result.json", (r) => { assert.ok(r.rows[0].inputs > 0, "the number of runs is recorded"); r.rows[0].inputs++; });
  assert.equal(lab(["replay", fork]).status, 1, "a changed number of runs fails the replay");
  passed.push("fork, record and replay");

  // What cannot be checked at all.
  const field = (name, change, pattern) => stopped(name, small("one-by-one", "even length", (d) => edit(d, "experiment.json", change)), pattern);
  field("no hints", (e) => { delete e.candidates["one-by-one"].hints; }, /candidates\.one-by-one\.hints must be a non-empty string, but it is missing$/m);
  field("a missing hints file", (e) => { e.candidates["one-by-one"].hints = "none.json"; }, /names none\.json, but there is no such file/);
  field("no lengths", (e) => { e.worlds["even length"].lengths = []; }, /lengths must be a list of at least one whole number from 0 to 256, not \[\]$/m);
  field("a length that is too long", (e) => { e.worlds["even length"].lengths = [257]; }, /lengths must be a list of at least one whole number from 0 to 256, not \[257\]$/m);
  field("a fill that is not a byte", (e) => { e.worlds["even length"].fill = 256; }, /fill must be a whole number from 0 to 255, not 256$/m);
  stopped("a spec for one number", small("one-by-one", "even length", (d, s) => edit(d, s, (o) => { o.params.shift(); })), /even\.spec\.json must have two params, a ptr and then its length as an int, and one return$/m);
  stopped("a spec that is not JSON", small("one-by-one", "even length", (d, s) => writeFileSync(join(d, s), "{")), /even\.spec\.json is not valid JSON: /);
  stopped("a spec zero cannot read", small("one-by-one", "even length", (d, s) => edit(d, s, (o) => { o.ensures[0].op = "nonsense"; })), /zero spec-eval did not evaluate even\.spec\.json: /);
  stopped("two pages of memory", small("one-by-one", "even length", (d) => swap(d, "one-by-one.hex", "05 04 01 01 01 01", "05 04 01 01 02 02")), /one-by-one\.hex must have exactly 1 page of memory$/m);
  console.log(JSON.stringify({ ok: true, cases: passed.length }));
} finally { rmSync(root, { recursive: true, force: true }); }
