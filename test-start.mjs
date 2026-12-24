#!/usr/bin/env node
// ZERO=/path/to/zero node test-start.mjs : a check that cannot start says what to fix in one line, and an engine bug keeps its stack trace.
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
const lab = (argv, { zero = ZERO, engine = here, cwd = here } = {}) => {
  const env = { ...process.env, ZERO: zero };
  if (zero === null) delete env.ZERO;
  return spawnSync(process.execPath, [join(engine, "lab.mjs"), ...argv], { cwd, encoding: "utf8", maxBuffer: 1 << 26, env });
};
const copy = (name) => {
  const dir = join(root, String(n++));
  cpSync(join(here, "experiments", name), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
  return dir;
};
const change = (dir, edit) => {
  const p = join(dir, "experiment.json"), exp = JSON.parse(readFileSync(p, "utf8"));
  edit(exp);
  writeFileSync(p, JSON.stringify(exp));
};
const swap = (dir, file, from, to) => {
  const p = join(dir, file), s = readFileSync(p, "utf8");
  assert.equal(s.split(from).length, 2, `${file}: expected one match for ${from}`);
  writeFileSync(p, s.replace(from, to));
};
// Exactly one line on stderr, no JSON, no stack trace, exit 1, and the line matches every pattern.
const stopped = (name, dir, patterns, { flags = [], ...how } = {}) => {
  const r = lab(["check", dir, ...flags], how);
  assert.equal(r.status, 1, `${name}: ${r.stderr}`);
  assert.equal(r.stdout, "", name);
  assert.equal(r.stderr.split("\n").length, 2, `${name}: ${r.stderr}`);
  assert.ok(r.stderr.startsWith(`CANNOT CHECK ${dir}: `) && r.stderr.endsWith("\n"), `${name}: ${r.stderr}`);
  assert.doesNotMatch(r.stderr, /\bat \S+ \(\S+:\d+|node:internal|\.mjs:\d+/, name);
  for (const p of patterns) assert.match(r.stderr, p, name);
  passed.push(name);
};
const edited = (name, from, edit, patterns, how) => { const dir = copy(from); edit(dir); stopped(name, dir, patterns, how); };
const field = (name, from, edit, patterns) => edited(name, from, (dir) => change(dir, edit), patterns);
const script = (body, mode = 0o755) => { const p = join(root, `tool-${n++}`); writeFileSync(p, body, { mode }); return p; };

try {
  // The controls: each kind still runs. The ocean sweep is cut short.
  for (const kind of ["frame-clock", "peg-world", "ocean-effects"]) {
    const dir = copy(kind);
    if (kind === "ocean-effects") change(dir, (e) => { for (const w of Object.values(e.worlds)) w.t = [0, 5]; });
    const r = lab(["check", dir]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, "");
    assert.equal(JSON.parse(r.stdout).ok, true);
    passed.push(`control: ${kind}`);
  }

  // zero itself.
  const clock = copy("frame-clock"), get = /get zero from https:\/\/github\.com\/vercel-labs\/zerolang\/releases and set ZERO to its full path$/m;
  const missing = join(root, "no-such-zero");
  stopped("zero is missing", clock, [/zero was not found at ".*no-such-zero"/, get], { zero: missing });
  {
    const PATH = process.env.PATH;
    process.env.PATH = root;
    try { stopped("ZERO is not set and zero is not on PATH", clock, [/zero was not found at "zero"/, get], { zero: null }); } finally { process.env.PATH = PATH; }
  }
  writeFileSync(join(root, "local-zero"), "", { mode: 0o755 });
  stopped("ZERO is a bare file name", clock, [/"local-zero" is in this folder but not on PATH; set ZERO to its full path$/m], { zero: "local-zero", cwd: root });
  stopped("zero is not executable", clock, [/may not be run as a program; if it is zero, run chmod \+x on it/], { zero: script("#!/bin/sh\n", 0o644) });
  stopped("ZERO goes through a file", clock, [/cannot run zero at ".*" \(ENOTDIR\)/, get], { zero: join(clock, "naive.hex", "zero") });
  stopped("zero needs a missing program", clock, [/exists, but the program or library it needs to start is missing/, get], { zero: script("#!/no/such/shell\n") });
  stopped("ZERO is another program", clock, [/is not zerolang's zero, its --version prints "v\d+\./, get], { zero: process.execPath });
  stopped("zero fails at once", clock, [/--version failed \(exit 3\): no good\S*; /, get], { zero: script("#!/bin/sh\necho no good >&2\nexit 3\n") });
  stopped("zero stops answering in JSON", clock, [/zero did not answer in JSON \(exit 4\)\. It was run as: zero pack .*It said: first second$/m],
    { zero: script("#!/bin/sh\n[ \"$1\" = --version ] && echo 'zero 0.17.0' && exit 0\nprintf 'first\\nsecond\\n' >&2\nexit 4\n") });
  stopped("zero has no mcp", clock, [/the agent path did not start: .*unknown-command/], { flags: ["--agent"],
    zero: script(`#!/bin/sh\n[ "$1" != mcp ] && exec '${ZERO}' "$@"\necho '{"error":"unknown-command"}'\nexit 2\n`) });

  // An interpreter that gives up, in each kind that depends on it.
  const gaveUp = script(`#!/bin/sh\n[ "$1" != trace ] && exec '${ZERO}' "$@"\necho '{"status":"stopped","reason":"out of fuel"}'\n`);
  for (const kind of ["ocean-effects", "peg-world"]) {
    const dir = copy(kind);
    if (kind === "ocean-effects") change(dir, (e) => { for (const w of Object.values(e.worlds)) w.t = [0, 5]; });
    stopped(`${kind}: zero trace gives up`, dir, [/zero trace stopped: out of fuel$/m], { zero: gaveUp });
  }

  // The folder and experiment.json.
  stopped("a folder that does not exist", join(root, "nowhere"), [/there is no experiment\.json in .*nowhere; give the folder of an experiment/]);
  edited("experiment.json is cut off", "frame-clock", (d) => writeFileSync(join(d, "experiment.json"), '{\n  "schema": '), [/experiment\.json is not valid JSON: /]);
  edited("experiment.json is a folder", "frame-clock", (d) => { rmSync(join(d, "experiment.json")); mkdirSync(join(d, "experiment.json")); }, [/cannot read experiment\.json in .* \(EISDIR\)$/m]);
  edited("experiment.json is null", "frame-clock", (d) => writeFileSync(join(d, "experiment.json"), "null"), [/unknown experiment schema/]);
  field("an unknown kind", "frame-clock", (e) => { e.kind = "proofs"; }, [/unknown experiment kind "proofs": use "buffer", "effects" or "incremental"/]);
  field("no candidates", "frame-clock", (e) => { delete e.candidates; }, [/experiment\.json: candidates must be an object with at least one entry, but it is missing$/m]);
  field("empty worlds", "frame-clock", (e) => { e.worlds = {}; }, [/experiment\.json: worlds must be an object with at least one entry, not \{\}$/m]);
  field("a world without a spec", "frame-clock", (e) => { delete e.worlds["24s"].spec; }, [/worlds\.24s\.spec must be a non-empty string, but it is missing$/m]);
  field("a domain that is not two numbers", "frame-clock", (e) => { e.worlds["12s"].domain = [0, "288"]; }, [/worlds\.12s\.domain must be a list of two whole numbers, not \[0,"288"\]$/m]);
  field("a candidate that is null", "frame-clock", (e) => { e.candidates.wide = null; }, [/candidates\.wide\.hex must be a non-empty string, but it is missing$/m]);
  field("effects: an output that is not a range", "ocean-effects", (e) => { e.outputs.hD0 = 7; }, [/outputs\.hD0 must be a list of two whole numbers, not 7$/m]);
  field("effects: a claim without changes", "ocean-effects", (e) => { delete e.candidates["view-only"].changes; }, [/candidates\.view-only\.changes must be a list, but it is missing$/m]);
  field("incremental: a layout without a grid", "peg-world", (e) => { delete e.layout.grid; }, [/layout\.grid must be a list of two whole numbers, but it is missing$/m]);
  field("incremental: a world without pegs", "peg-world", (e) => { delete e.worlds.flat.pegs; }, [/worlds\.flat\.pegs must be a list of lists, but it is missing$/m]);

  field("effects: an argument that is not a number or t", "ocean-effects", (e) => { e.worlds.time.from[2] = "x"; e.worlds.time.t = [0, 5]; e.worlds.camera.t = [0, 5]; }, [/bad argument "x"$/m]);
  field("incremental: a grid of the wrong size", "peg-world", (e) => { e.layout.width = 31; }, [/invalid incremental layout: grid must hold width times height bytes, and output one byte per column$/m]);
  field("incremental: two pegs in one place", "peg-world", (e) => { e.worlds.flat.pegs.push([2, 0, 1]); }, [/world flat: duplicate peg at \(2, 0\)$/m]);
  field("incremental: a move off the board", "peg-world", (e) => { e.worlds.flat.moves[0] = [2, 0, 32, 0]; }, [/world flat: move 0 out of bounds$/m]);

  // The files it names. Every one is looked for first, so the last candidate's file is missed before anything runs.
  const named = (f) => new RegExp(`experiment\\.json names ${f.replaceAll(".", "\\.")}, but there is no such file in .*; fix the name or add the file$`, "m");
  field("a misspelled hex file", "frame-clock", (e) => { e.candidates.wide.hex = "wyde.hex"; }, [named("wyde.hex")]);
  field("a misspelled spec", "frame-clock", (e) => { e.worlds["24s"].spec = "577.spec.json"; }, [named("577.spec.json")]);
  field("a misspelled oracle", "frame-clock", (e) => { e.oracle = "orcale.mjs"; }, [named("orcale.mjs")]);
  field("effects: a misspelled hex file", "ocean-effects", (e) => { e.hex = "oceon.hex"; }, [named("oceon.hex")]);
  field("incremental: a misspelled hex file", "peg-world", (e) => { e.candidates.cone.hex = "cones.hex"; }, [named("cones.hex")]);
  edited("a folder where a file should be", "frame-clock", (d) => { rmSync(join(d, "wide.hex")); mkdirSync(join(d, "wide.hex")); }, [/cannot read wide\.hex in .* \(EISDIR\)$/m]);

  // What is in those files.
  const bytes = (name, from, file, edit, patterns) => edited(name, from, (d) => edit(d, file), patterns);
  for (const [from, file] of [["frame-clock", "naive.hex"], ["ocean-effects", "ocean.hex"], ["peg-world", "full.hex"]]) {
    bytes(`${from}: not hex`, from, file, (d) => writeFileSync(join(d, file), "00 61 73 6d\nzz\n"), [new RegExp(`: ${file}: bad-hex on line 2: zz$`, "m")]);
    bytes(`${from}: not a module`, from, file, (d) => writeFileSync(join(d, file), "00 62 73 6d\n"), [new RegExp(`: ${file} is not a valid WebAssembly module: .*magic word`)]);
    bytes(`${from}: an empty module`, from, file, (d) => writeFileSync(join(d, file), "00 61 73 6d 01 00 00 00\n"), [new RegExp(`: ${file} must export \\w+; it exports nothing$`, "m")]);
  }
  bytes("a module with an import", "frame-clock", "naive.hex", (d, f) => writeFileSync(join(d, f),
    `00 61 73 6d 01 00 00 00  ; magic, version\n01 04 01 60 00 00        ; type 0: () -> ()\n02 07 01 01 61 01 62 00 00  ; import a.b, func type 0\n`),
    [/naive\.hex imports a\.b, and a module here may not import anything$/m]);
  bytes("a module that traps as it starts", "frame-clock", "naive.hex", (d, f) => writeFileSync(join(d, f),
    `00 61 73 6d 01 00 00 00  ; magic, version\n01 04 01 60 00 00        ; type 0: () -> ()\n03 02 01 00              ; 1 function, type 0\n08 01 00                 ; start func 0\n0a 05 01 03 00 00 0b     ; 1 body: unreachable, end\n`),
    [/naive\.hex does not start: unreachable$/m]);
  field("a misspelled export", "frame-clock", (e) => { e.export = "sampel"; }, [/naive\.hex must export sampel; it exports sample$/m]);
  bytes("a module that traps", "frame-clock", "naive.hex", (d, f) => { swap(d, f, "00 20 00 0b", "00 00 01 0b"); change(d, (e) => { e.candidates = { naive: e.candidates.naive }; }); },
    [/a module stopped while running in V8: unreachable$/m]);
  edited("an oracle that does not parse", "frame-clock", (d) => writeFileSync(join(d, "oracle.mjs"), "export default (x => \n"), [/oracle\.mjs cannot be loaded: .*; run node ".*oracle\.mjs" to see where$/m]);
  edited("an oracle without a default export", "frame-clock", (d) => writeFileSync(join(d, "oracle.mjs"), "export const f = 1;\n"), [/oracle\.mjs must export a function as its default export$/m]);

  // `record` checks a temporary copy, but names the reader's own folder.
  {
    const dir = copy("frame-clock");
    change(dir, (e) => { e.candidates.wide.hex = "wyde.hex"; });
    const r = lab(["record", dir]);
    assert.equal(r.status, 1);
    const { reason } = JSON.parse(r.stdout);
    assert.equal(reason, `the check did not finish: CANNOT CHECK ${dir}: experiment.json names wyde.hex, but there is no such file in ${dir}; fix the name or add the file`);
    passed.push("record passes the line on");
  }
  // A bug in the engine is not the reader's fault. It must keep its trace, wherever it happens.
  for (const [where, from, to] of [
    ["while starting", "export const findZero = (zero) => {", "export const findZero = (zero) => { null.broken;"],
    ["while checking", "export const loadModule = (name, wasm, exports) => {", "export const loadModule = (name, wasm, exports) => { null.broken;"]]) {
    const engine = join(root, `engine-${n++}`);
    mkdirSync(engine);
    for (const f of ["buffer.mjs", "lab.mjs", "mcp.mjs", "reasons.mjs", "share.mjs", "start.mjs"]) copyFileSync(join(here, f), join(engine, f));
    swap(engine, "start.mjs", from, to);
    const r = lab(["check", copy("frame-clock")], { engine });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /TypeError: Cannot read properties of null/);
    assert.match(r.stderr, /at \S+ \(.*start\.mjs:\d+/);
    assert.doesNotMatch(r.stderr, /CANNOT CHECK/);
    passed.push(`an engine bug ${where} keeps its trace`);
  }
  console.log(JSON.stringify({ ok: true, cases: passed.length, passed }, null, 2));
} finally { rmSync(root, { recursive: true, force: true }); }
