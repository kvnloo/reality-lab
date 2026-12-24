#!/usr/bin/env node
// ZERO=/path/to/zero node test-reasons.mjs : a failed check says why on stderr, one line per failed row, and nothing for the rest.
// test-agent.mjs covers the reasons that only `--agent` can give, and test-buffer.mjs those of the "buffer" kind.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(process.env.ZERO, "set ZERO to the zero binary");
const ZERO = resolve(process.env.ZERO);
const root = mkdtempSync(join(tmpdir(), "lab-test-"));
let n = 0;
const passed = [];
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
const pegs = (dir) => cpSync(join(here, "experiments/peg-world"), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
const clock = (dir) => cpSync(join(here, "experiments/frame-clock"), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
// Two outputs of one byte each: step(a, b) stores a at 0 and b at 1.
const HEAD = `0000: 00 61 73 6d 01 00 00 00  ; magic, version
0008: 01 06 01 60 02 7f 7f 00  ; type 0: (i32, i32) -> ()
0010: 03 02 01 00              ; 1 function, type 0
0014: 05 04 01 01 01 01        ; 1 memory, min 1 page, max 1 page
001a: 07 11 02                 ; 2 exports:
001d: 06 6d 65 6d 6f 72 79 02 00  ; "memory" -> memory 0
0026: 04 73 74 65 70 00 00     ; "step" -> func 0
`;
const STORE = HEAD + `002d: 0a 12 01 10 00           ; code section, 1 body, 0 locals
0032: 41 00 20 00 3a 00 00     ; mem[0] = a
0039: 41 01 20 01 3a 00 00     ; mem[1] = b
0040: 0b                       ; end
`;
// The same, but b is added to the old value, so an answer depends on the calls before it.
const ADD = HEAD + `002d: 0a 18 01 16 00           ; code section, 1 body, 0 locals
0032: 41 00 20 00 3a 00 00     ; mem[0] = a
0039: 41 01 41 01 2d 00 00     ; address 1, mem[1]
0040: 20 01 6a 3a 00 00        ; mem[1] = mem[1] + b
0046: 0b                       ; end
`;
const bytes = (dir) => {
  mkdirSync(dir);
  writeFileSync(join(dir, "step.hex"), STORE);
  writeFileSync(join(dir, "experiment.json"), JSON.stringify({ schema: "reality-lab-experiment-v0", kind: "effects", id: "bytes", export: "step", hex: "step.hex",
    outputs: { left: [0, 1], right: [1, 1] }, worlds: { go: { t: [0, 5], from: ["t", 1], to: [["t+1", 1]] } },
    candidates: { "left-only": { changes: ["left"], expect: { go: "HOLDS" } }, both: { changes: ["left", "right"], expect: { go: "REFUTED" } } } }));
};
const read = (dir) => JSON.parse(readFileSync(join(dir, "experiment.json"), "utf8"));
const save = (dir, exp) => writeFileSync(join(dir, "experiment.json"), JSON.stringify(exp));
const patchFile = (dir, file, from, to) => {
  const p = join(dir, file), s = readFileSync(p, "utf8");
  assert.equal(s.split(from).length, 2, `${file}: expected one match for ${from}`);
  writeFileSync(p, s.replace(from, to));
};

// `want` maps each row that must fail, as "candidate world", to the patterns its line must match and how many reasons it has.
const test = (name, make, { edit = () => {}, zero = ZERO, want = {} }) => {
  const dir = join(root, String(n++));
  make(dir);
  const exp = read(dir);
  edit(exp, dir);
  save(dir, exp);
  const r = lab(["check", dir], zero);
  assert.ok(r.stdout, `${name}: ${r.stderr}`);
  const out = JSON.parse(r.stdout), lines = r.stderr.split("\n").filter(Boolean);
  const bad = out.rows.filter((x) => !x.ok);
  assert.equal(r.status, bad.length ? 1 : 0, name);
  // Exactly the failed rows, in order, and no other text.
  assert.equal(lines.length, bad.length, `${name}: ${r.stderr}`);
  bad.forEach((x, i) => assert.ok(lines[i].startsWith(`FAILED ${x.candidate} in ${x.world}: `), `${name}: ${lines[i]}`));
  assert.deepEqual(bad.map((x) => `${x.candidate} ${x.world}`).sort(), Object.keys(want).sort(), `${name}: ${r.stderr}`);
  for (const [key, patterns] of Object.entries(want)) {
    const l = lines[bad.findIndex((x) => `${x.candidate} ${x.world}` === key)];
    for (const p of patterns) assert.match(l, p, name);
    // Every reason starts one clause; each pattern accounts for one, so nothing extra or misleading is printed.
    const said = l.slice(l.indexOf(": ") + 2).split("; ");
    assert.deepEqual(said.filter((s) => !patterns.some((p) => p.test(s))), [], `${name}: unexpected reason in ${l}`);
  }
  passed.push(name);
};

try {
  // Every kind passes untouched and prints nothing.
  test("proofs: control", clock, {});
  test("effects: control", bytes, {});
  test("incremental: control", pegs, {});

  // Proofs. The world with 576 frames is "24s"; `short` is wrong for 3 of them, first at 527.
  const onlyShort = (e) => { e.candidates = { short: e.candidates.short }; e.worlds = { "24s": e.worlds["24s"] }; };
  const proof = (name, edit, change, want) => test(`proofs: ${name}`, clock, { edit: (e) => { onlyShort(e); edit(e); }, ...(change && { zero: standIn(change) }), want: { "short 24s": want } });
  const none = () => {};
  proof("a wrong claim", (e) => { e.candidates.short.expect["24s"] = "PROVED"; }, null,
    [/experiment\.json expects PROVED, but the result is REFUTED/, /V8 and the oracle differ for 3 of 576 inputs, first at 527$/]);
  proof("no verdict", none, (argv, o) => { if (argv.includes("prove")) { o.verdict = "UNKNOWN"; o.message = "solver\n  gave up"; } },
    [/zero prove reached no verdict \(UNKNOWN\): solver gave up$/]);
  proof("a false proof", (e) => { delete e.candidates.short.expect; }, (argv, o) => { if (argv.includes("prove")) o.verdict = "PROVED"; },
    [/the proof passed, but V8 and the oracle differ for 3 of 576 inputs, first at 527$/]);
  proof("no counterexample", none, (argv, o) => { if (argv.includes("prove")) delete o.counterexample; },
    [/the refutation came without a counterexample to replay$/]);
  proof("a counterexample outside the world", (e) => { e.worlds["24s"].domain = [0, 527]; }, null,
    [/the proof was refuted, but V8 and the oracle agree on all 527 inputs/, /the counterexample \d+ is outside this world, which covers 0 to 526$/]);
  proof("an interpreter that disagrees", none, (argv, o) => { if (argv[0] === "trace") o.values[0].hex = "0x7"; },
    [/for input \d+, V8 returns \d+ but zero trace returns 7$/]);
  proof("a counterexample that is not wrong", none, (argv, o) => { for (const a of o.counterexample?.assignments ?? []) if (a.name === "w0_local0") a.value = "#x00000000"; },
    [/the counterexample 0 is not wrong: V8 and the oracle both give 0$/]);

  // Effects.
  test("effects: a claim that names too much", bytes, { edit: (e) => { e.candidates.both.expect.go = "HOLDS"; },
    want: { "both go": [/experiment\.json expects HOLDS, but the result is REFUTED/, /the claim is wrong for 5 of 5 pairs: \[0,1\] to \[1,1\] does not change right$/] } });
  test("effects: a claim that names the wrong output", bytes, { edit: (e) => { e.candidates = { wrong: { changes: ["right"], expect: { go: "HOLDS" } } }; },
    want: { "wrong go": [/expects HOLDS, but the result is REFUTED/, /\[0,1\] to \[1,1\] also changes left and does not change right$/] } });
  test("effects: an unexpected success", bytes, { edit: (e) => { e.candidates["left-only"].expect.go = "REFUTED"; },
    want: { "left-only go": [/expects REFUTED, but the result is HOLDS/, /all 5 pairs change exactly what it claims$/] } });
  test("effects: answers that depend on earlier calls", bytes, { edit: (e, dir) => { writeFileSync(join(dir, "step.hex"), ADD); e.candidates = { both: { changes: ["left", "right"] } }; },
    want: { "both go": [/from a cold start in V8, \[0,1\] to \[1,1\] changes left, but in the full run it changed left, right/,
      /from a cold start in zero trace, \[0,1\] to \[1,1\] changes left, but in the full run it changed left, right$/] } });
  const lie = [/V8 and zero trace give different output bytes for \[0,1\] to \[1,1\]$/];
  test("effects: an interpreter with one wrong byte", bytes, { zero: standIn((argv, o) => { if (argv[0] === "trace") o.memDumpHex = o.memDumpHex.slice(0, 2) + "ff"; }),
    want: { "left-only go": lie, "both go": lie } });
  const lie2 = [/from a cold start in zero trace, \[0,1\] to \[1,1\] changes left, right, but in the full run it changed left/, ...lie];
  test("effects: an interpreter that changes another output", bytes, { zero: standIn((argv, o) => { if (argv.includes("i32:0")) o.memDumpHex = o.memDumpHex.slice(0, 2) + "ff"; }),
    want: { "left-only go": lie2, "both go": lie2 } });

  // Incremental: the baseline and one candidate in one world.
  const peg = (name, world, edit, want, zero) => test(`incremental: ${name}`, pegs, { zero, want,
    edit: (e, dir) => { e.candidates = { full: e.candidates.full, column: e.candidates.column }; e.worlds = { [world]: e.worlds[world] }; edit(e, dir); } });
  peg("a wrong claim", "two-row", (e) => { e.candidates.column.expect["two-row"] = "HOLDS"; },
    { "column two-row": [/experiment\.json expects HOLDS, but the result is REFUTED/, /first wrong at move 0: column \d+ is \d+, the oracle says \d+$/] });
  peg("an unexpected success", "flat", (e) => { e.candidates.column.expect.flat = "REFUTED"; },
    { "column flat": [/experiment\.json expects REFUTED, but the result is HOLDS$/] });
  peg("no less work", "flat", (_, dir) => copyFileSync(join(dir, "full.hex"), join(dir, "column.hex")),
    { "column flat": [/it takes 14904 steps, which is not fewer than the 14904 of full$/] });
  peg("a grid that was not updated", "flat", (_, dir) => patchFile(dir, "column.hex", "20 06 3a 00 00", "41 00 3a 00 00"),
    { "column flat": [/expects HOLDS, but the result is REFUTED/, /first wrong at move 0: .*the peg grid is wrong$/] });
  const replayed = /replaying (build|move \d+), V8 and zero trace differ, or full does not match the oracle/;
  peg("a broken baseline", "flat", (e, dir) => { delete e.candidates.full.expect; patchFile(dir, "full.hex", "20 00 20 01 3a 00 80 04", "20 00 41 00 3a 00 80 04"); },
    { "full flat": [/it is the baseline, so it must hold/, /first wrong at build: column 1 is 0, the oracle says 1/, replayed],
      "column flat": [replayed, /it holds in V8, but replaying move \d+ in zero trace does not match full$/] });
  peg("a broken oracle", "flat", (_, dir) => patchFile(dir, "oracle.mjs", "x += dir;", "x -= dir;"),
    { "full flat": [/expects HOLDS, but the result is REFUTED/, /first wrong at build: column \d+ is \d+, the oracle says \d+/, /it is the baseline, so it must hold/, replayed],
      "column flat": [/expects HOLDS, but the result is REFUTED/, /first wrong at build: column \d+ is \d+, the oracle says \d+/, replayed,
        /it differs from the oracle, but replaying build in zero trace matches full$/] });
  peg("an interpreter that disagrees", "flat", () => {},
    { "column flat": [replayed, /it holds in V8, but replaying move \d+ in zero trace does not match full$/] },
    standIn((argv, o) => { if (argv[0] === "trace" && argv.some((a) => a.endsWith("/column.wasm"))) o.memDumpHex = o.memDumpHex.slice(0, -2) + "ee"; }));

  // A name with a line break cannot start a new line, so it cannot fake a passing row or a CI command.
  {
    const dir = join(root, String(n++));
    bytes(dir);
    const exp = read(dir);
    exp.candidates = { "x\n::error::y\u001b[2K": { changes: ["right"], expect: { go: "HOLDS" } } };
    save(dir, exp);
    const r = lab(["check", dir]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /^FAILED x ::error::y \[2K in go: [^\n\u001b]+\n$/);
    passed.push("a name with a line break stays on one line");
  }
  // `lab record` and `lab replay` run the check for you, so they pass its reasons on.
  {
    const dir = join(root, String(n++));
    clock(dir);
    assert.equal(lab(["record", dir]).stderr, "");
    const liar = standIn((argv, o) => { if (argv.includes("prove")) delete o.counterexample; });
    const again = lab(["replay", dir], liar);
    assert.equal(again.status, 1);
    assert.match(again.stderr, /^FAILED naive in 12s: the refutation came without a counterexample to replay$/m);
    const exp = read(dir);
    exp.candidates.short.expect["24s"] = "PROVED";
    save(dir, exp);
    const r = lab(["record", dir]);
    assert.equal(r.status, 1);
    assert.equal(JSON.parse(r.stdout).ok, false);
    assert.match(r.stderr, /^FAILED short in 24s: experiment\.json expects PROVED[^\n]+\n$/);
    passed.push("record and replay pass the reasons on");
  }
  console.log(JSON.stringify({ ok: true, cases: passed.length, passed }, null, 2));
} finally { rmSync(root, { recursive: true, force: true }); }
