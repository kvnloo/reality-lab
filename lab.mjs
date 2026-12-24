#!/usr/bin/env node
// lab check <experiment-dir> [--fresh] [--agent] : prove, replay and exhaustively run every candidate in every world.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { connect, proveWith } from "./mcp.mjs";
import { countSteps, findBytes, goodSpec, interpret, PAGE, specCases, sweep, v8Runner } from "./buffer.mjs";
import { bufferReasons, effectsReasons, incrementalReasons, line, oneLine, proofReasons } from "./reasons.mjs";
import { findZero, isFunction, isMemory, loadExperiment, loadModule, loadOracle, stop, Stop } from "./start.mjs";

const args = process.argv.slice(2);
if (["fork", "record", "replay"].includes(args[0])) process.exit((await import("./share.mjs")).share(args));
const agent = args.includes("--agent"); // prove through `zero mcp` as well, and require the CLI to agree
const fresh = agent || args.includes("--fresh");
const [cmd, dirArg] = args.filter((a) => a !== "--fresh" && a !== "--agent");
if (cmd !== "check" || !dirArg) {
  console.error("usage: lab check <experiment-dir> [--fresh] [--agent]   (ZERO=path to the zero binary)\n       lab fork <experiment-dir> <new-dir> | lab record <dir> | lab replay <dir>");
  process.exit(2);
}
const ZERO = process.env.ZERO ?? "zero";
const dir = resolve(dirArg);
const sha = (x) => createHash("sha256").update(x).digest("hex");
const read = (p) => readFileSync(join(dir, p));
const zero = (argv) => {
  const r = spawnSync(ZERO, argv, { encoding: "utf8", maxBuffer: 1 << 26 });
  if (r.error) throw r.error;
  try { return JSON.parse(r.stdout); } catch { stop(`zero did not answer in JSON (${r.signal ?? `exit ${r.status}`}). It was run as: zero ${argv.join(" ")}. It said: ${r.stderr || r.stdout || "nothing"}`); }
};
// What the reader can fix gets one line. Anything else is a bug in this engine, so its stack trace is kept.
const giveUp = (e) => {
  if (e instanceof WebAssembly.RuntimeError) e = new Stop(`a module stopped while running in V8: ${e.message}`);
  if (!(e instanceof Stop)) throw e;
  console.error(oneLine(`CANNOT CHECK ${dirArg}: ${e.message}`));
  process.exit(1);
};
let exp, version;
try {
  exp = loadExperiment(dir);
  if (agent && exp.kind && exp.kind !== "buffer") stop(`--agent needs proofs: ${exp.kind} experiments have none, and zero mcp has no trace tool`);
  version = findZero(ZERO);
} catch (e) { giveUp(e); }
const tool = existsSync(ZERO) ? sha(readFileSync(ZERO)) : version;
const runner = sha(readFileSync(new URL(import.meta.url)));
const cache = join(dir, ".lab");
mkdirSync(cache, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "lab-"));
const rows = [];
let failed = false;
// A failed row also gets one plain line on stderr. The reasons never decide whether it failed.
const report = (row, why) => { rows.push(row); if (!row.ok) console.error(line(row, why(row))); };

// Kind "effects": which declared memory outputs change when only some arguments change?
// A claim holds when every pair in the world changes exactly the outputs it names. This is measurement, not proof.
const once = (file, make) => {
  if (!fresh && existsSync(file)) return { value: JSON.parse(readFileSync(file, "utf8")), reused: true };
  const value = make();
  writeFileSync(file, JSON.stringify(value));
  return { value, reused: false };
};
const checkEffects = () => {
  const names = Object.keys(exp.outputs);
  const spans = Object.values(exp.outputs);
  const lo = Math.min(...spans.map(([o]) => o));
  const hi = Math.max(...spans.map(([o, n]) => o + n));
  const wasm = join(tmp, "module.wasm");
  const packed = zero(["pack", "--file", join(dir, exp.hex), "--out", wasm]);
  if (!packed.ok) stop(`${exp.hex}: ${packed.message}`);
  const module = loadModule(exp.hex, wasm, { [exp.export]: isFunction, memory: isMemory });
  const boot = () => {
    const e = new WebAssembly.Instance(module).exports;
    return (argv) => { e[exp.export](...argv); return Buffer.from(e.memory.buffer, lo, hi - lo); };
  };
  const changed = (a, b) => names.filter((_, i) => {
    const [o, n] = spans[i];
    return a.compare(b, o - lo, o - lo + n, o - lo, o - lo + n) !== 0;
  });
  const at = (argv, t) => argv.map((v) => {
    if (Number.isInteger(v)) return v;
    const m = /^t(?:\+(\d+))?$/.exec(v);
    if (!m) stop(`bad argument ${JSON.stringify(v)}`);
    return t + Number(m[1] ?? 0);
  });
  const interpret = (argv) => {
    const t = zero(["trace", "--wasm", wasm, "--invoke", exp.export, ...argv.flatMap((v) => ["--arg", `i32:${v}`]),
      "--fuel", "4000000000", "--timeout-ms", "300000", "--max-steps", "1", "--no-memory-events", "--mem-dump", `${lo}:${hi - lo}`, "--json"]);
    if (t.status !== "returned") stop(`zero trace stopped: ${t.reason}`);
    return Buffer.from(t.memDumpHex, "hex");
  };
  const base = [tool, runner, process.version, exp.export, sha(read(exp.hex)), JSON.stringify(exp.outputs)];
  for (const [world, w] of Object.entries(exp.worlds)) {
    // Every distinct set of changed outputs, how many pairs produced it, and the first such pair.
    const sweep = once(join(cache, sha([...base, "sweep", JSON.stringify(w)].join("|")) + ".json"), () => {
      const run = boot(), sets = new Map();
      for (let t = w.t[0]; t < w.t[1]; t++) {
        const before = Buffer.from(run(at(w.from, t)));
        for (const to of w.to) {
          const set = changed(before, run(at(to, t)));
          const seen = sets.get(set.join());
          if (seen) seen.pairs++;
          else sets.set(set.join(), { changed: set, pairs: 1, first: [at(w.from, t), at(to, t)] });
        }
      }
      return [...sets.values()];
    });
    if (sweep.value.length === 0) stop(`world ${world} has no pairs`);
    for (const [name, cand] of Object.entries(exp.candidates)) {
      const unknown = cand.changes.filter((c) => !names.includes(c));
      if (unknown.length) stop(`${name}: unknown output ${unknown}`);
      const claim = names.filter((n) => cand.changes.includes(n)).join();
      const broken = sweep.value.find((s) => s.changed.join() !== claim);
      const { changed: set, first } = broken ?? sweep.value[0];
      // Replay one pair from a cold start in V8 and in zerolang's interpreter; every output byte must match.
      const replay = once(join(cache, sha([...base, "replay", JSON.stringify(first)].join("|")) + ".json"), () => {
        const v8 = first.map((argv) => Buffer.from(boot()(argv)));
        const z = first.map(interpret);
        return { v8: changed(...v8), zero: changed(...z), sameBytes: v8.every((b, i) => changed(b, z[i]).length === 0) };
      });
      const r = replay.value;
      const verdict = broken ? "REFUTED" : "HOLDS";
      const agree = r.sameBytes && r.v8.join() === set.join() && r.zero.join() === set.join();
      const ok = agree && (!cand.expect?.[world] || cand.expect[world] === verdict);
      if (!ok) failed = true;
      report({ candidate: name, world, verdict, pairs: sweep.value.reduce((n, s) => n + s.pairs, 0),
        wrong: sweep.value.reduce((n, s) => n + (s.changed.join() === claim ? 0 : s.pairs), 0),
        example: { from: first[0], to: first[1], changed: set }, replay: r, reused: sweep.reused && replay.reused, ok },
        (row) => effectsReasons(row, { changes: cand.changes, expect: cand.expect?.[world] }));
    }
  }
};

// Kind "incremental": move one peg, recompute only what changed, and check against a full recompute and an oracle.
// Every move in each world runs in V8; one key move replays cold in V8 and zerolang's interpreter, which also counts steps.
const checkIncremental = async () => {
  const oracle = await loadOracle(dir, exp.oracle);
  const { width, height, grid: [gOff, gLen], output: [oOff, oLen], state: [sOff, sLen] } = exp.layout;
  if (!Number.isInteger(width) || !Number.isInteger(height) || gLen !== width * height || oLen !== width)
    stop("invalid incremental layout: grid must hold width times height bytes, and output one byte per column");
  if (!exp.candidates[exp.baseline]) stop(`unknown baseline ${exp.baseline}`);
  const dumpLo = Math.min(gOff, oOff), dumpHi = Math.max(gOff + gLen, oOff + oLen);
  if (sOff > dumpLo || sOff + sLen < dumpHi) stop("invalid incremental layout: state must cover grid and output");
  const packed = {};
  for (const [name, cand] of Object.entries(exp.candidates)) {
    const wasm = join(tmp, name + ".wasm");
    const p = zero(["pack", "--file", join(dir, cand.hex), "--out", wasm]);
    if (!p.ok) stop(`${cand.hex}: ${p.message}`);
    packed[name] = { wasm, module: loadModule(cand.hex, wasm, { build: isFunction, move: isFunction, memory: isMemory }), hash: sha(read(cand.hex)) };
  }
  const boot = (mod) => {
    const e = new WebAssembly.Instance(mod).exports;
    const mem = new Uint8Array(e.memory.buffer);
    return { e, mem, grid: () => Buffer.from(mem.subarray(gOff, gOff + gLen)), out: () => Buffer.from(mem.subarray(oOff, oOff + oLen)),
      state: () => Buffer.from(mem.subarray(sOff, sOff + sLen)) };
  };
  const trim = (buf) => {
    let end = buf.length;
    while (end > 1 && buf[end - 1] === 0) end--;
    return buf.subarray(0, end);
  };
  const interpret = (wasm, fn, argv, off, bytes) => {
    const t = zero(["trace", "--wasm", wasm, "--invoke", fn, ...argv.flatMap((v) => ["--arg", `i32:${v}`]),
      "--mem-write", `${off}:${trim(bytes).toString("hex")}`, "--fuel", "100000000", "--timeout-ms", "30000",
      "--max-steps", "1", "--no-memory-events", "--mem-dump", `${dumpLo}:${dumpHi - dumpLo}`, "--json"]);
    if (t.status !== "returned") stop(`zero trace stopped: ${t.reason}`);
    const d = Buffer.from(t.memDumpHex, "hex");
    return { steps: t.steps, grid: d.subarray(gOff - dumpLo, gOff - dumpLo + gLen), out: d.subarray(oOff - dumpLo, oOff - dumpLo + oLen) };
  };
  const baseKey = [tool, runner, process.version, "incremental", packed[exp.baseline].hash, sha(read(exp.oracle)), JSON.stringify(exp.layout)];
  for (const [world, w] of Object.entries(exp.worlds)) {
    if (!w.moves?.length) stop(`world ${world} has no moves`);
    const initGrid = Buffer.alloc(gLen);
    for (const [x, y, dir] of w.pegs) {
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= width || y < 0 || y >= height || (dir !== 1 && dir !== -1))
        stop(`world ${world}: bad peg [${x}, ${y}, ${dir}]`);
      if (initGrid[y * width + x] !== 0) stop(`world ${world}: duplicate peg at (${x}, ${y})`);
      initGrid[y * width + x] = dir & 0xff;
    }
    const g = Buffer.from(initGrid);
    const initOut = Buffer.from(oracle(g, width, height));
    let prevOut = initOut, busiest = 0, maxDiff = -1;
    const truth = w.moves.map(([ox, oy, nx, ny], i) => {
      if ([ox, nx].some((x) => !Number.isInteger(x) || x < 0 || x >= width) || [oy, ny].some((y) => !Number.isInteger(y) || y < 0 || y >= height))
        stop(`world ${world}: move ${i} out of bounds`);
      const oi = oy * width + ox, ni = ny * width + nx;
      if (g[oi] === 0) stop(`world ${world}: move ${i} has no peg at (${ox}, ${oy})`);
      if (oi !== ni && g[ni] !== 0) stop(`world ${world}: move ${i} target (${nx}, ${ny}) is occupied`);
      const dir = g[oi];
      g[oi] = 0; g[ni] = dir;
      const out = Buffer.from(oracle(g, width, height));
      let changed = 0;
      for (let c = 0; c < oLen; c++) if (out[c] !== prevOut[c]) changed++;
      if (changed > maxDiff) { maxDiff = changed; busiest = i; }
      prevOut = out;
      return { args: [ox, oy, nx, ny], postGrid: Buffer.from(g), out, changed };
    });
    if (maxDiff <= 0) stop(`world ${world} has no move that changes any output`);
    // Snapshot the baseline's pre-move state at every move so any replay compares against the exact same starting state.
    const basePre = [];
    {
      const b = boot(packed[exp.baseline].module);
      b.mem.set(initGrid, gOff); b.e.build();
      for (const m of truth) { basePre.push(b.state()); b.e.move(...m.args); }
    }
    for (const [name, cand] of Object.entries(exp.candidates)) {
      const cell = once(join(cache, sha([...baseKey, packed[name].hash, JSON.stringify(w), String(Boolean(cand.incremental))].join("|")) + ".json"), () => {
        const c = boot(packed[name].module);
        c.mem.set(initGrid, gOff); c.e.build();
        let wrong = 0, firstWrong = null, replayPre = null, busiestPre = null;
        if (!c.out().equals(initOut) || !c.grid().equals(initGrid)) {
          wrong++;
          firstWrong = { move: -1, args: null, got: [...c.out()], expected: [...initOut], gridOk: c.grid().equals(initGrid) };
        }
        for (let i = 0; i < truth.length; i++) {
          const pre = c.state();
          if (i === busiest) busiestPre = pre;
          c.e.move(...truth[i].args);
          const gotOut = c.out(), gotGrid = c.grid();
          if (!gotOut.equals(truth[i].out) || !gotGrid.equals(truth[i].postGrid)) {
            wrong++;
            if (!firstWrong) {
              firstWrong = { move: i, args: truth[i].args, got: [...gotOut], expected: [...truth[i].out], gridOk: gotGrid.equals(truth[i].postGrid) };
              replayPre = pre;
            }
          }
        }
        if (firstWrong?.move === -1) {
          const cold = boot(packed[name].module); cold.mem.set(initGrid, gOff); cold.e.build();
          const zc = interpret(packed[name].wasm, "build", [], gOff, initGrid);
          const zb = interpret(packed[exp.baseline].wasm, "build", [], gOff, initGrid);
          const sameBytes = cold.out().equals(zc.out) && cold.grid().equals(zc.grid) && zb.out.equals(initOut) && zb.grid.equals(initGrid);
          const matchesFull = zc.out.equals(zb.out) && zc.grid.equals(zb.grid);
          return { wrong, firstWrong, steps: zc.steps, baselineSteps: zb.steps, replay: { move: -1, args: null, sameBytes, matchesFull } };
        }
        const idx = firstWrong ? firstWrong.move : busiest;
        const m = truth[idx], pre = firstWrong ? replayPre : busiestPre;
        const coldC = boot(packed[name].module); coldC.mem.set(pre, sOff); coldC.e.move(...m.args);
        const coldB = boot(packed[exp.baseline].module); coldB.mem.set(basePre[idx], sOff); coldB.e.move(...m.args);
        const zc = interpret(packed[name].wasm, "move", m.args, sOff, pre);
        const zb = interpret(packed[exp.baseline].wasm, "move", m.args, sOff, basePre[idx]);
        const sameBytes = coldC.out().equals(zc.out) && coldC.grid().equals(zc.grid)
          && coldB.out().equals(zb.out) && coldB.grid().equals(zb.grid)
          && zb.out.equals(m.out) && zb.grid.equals(m.postGrid);
        const matchesFull = zc.out.equals(zb.out) && zc.grid.equals(zb.grid);
        return { wrong, firstWrong, steps: zc.steps, baselineSteps: zb.steps, replay: { move: idx, args: m.args, sameBytes, matchesFull } };
      });
      const r = cell.value;
      const verdict = r.wrong === 0 ? "HOLDS" : "REFUTED";
      const agree = r.replay.sameBytes && (verdict === "HOLDS" ? r.replay.matchesFull : !r.replay.matchesFull);
      const lessWork = r.steps < r.baselineSteps;
      const workOk = !cand.incremental || verdict !== "HOLDS" || lessWork;
      const baseOk = name !== exp.baseline || verdict === "HOLDS";
      const ok = agree && workOk && baseOk && (!cand.expect?.[world] || cand.expect[world] === verdict);
      if (!ok) failed = true;
      report({ candidate: name, world, verdict, moves: truth.length, wrong: r.wrong, firstWrong: r.firstWrong,
        steps: r.steps, baselineSteps: r.baselineSteps, ...(cand.incremental && { lessWork }), replay: r.replay, reused: cell.reused, ok },
        (row) => incrementalReasons(row, { baseline: exp.baseline, expect: cand.expect?.[world] }));
    }
  }
};

// Asks zero to prove one candidate in one world, on the command line and, with a client, through `zero mcp` too.
const prove = async (client, wasm, hex, spec, hints) => {
  // zerolang keeps its own proof cache; bypass it so every run here really calls the solver.
  // The compiled zero sometimes says REFUTED without a counterexample. Ask again, at most three
  // times in all, and report it. A refutation that never brings a counterexample still fails its row.
  let asked = 0;
  const solver = exp.solver; // zerolang's own choice unless the experiment names one
  const limit = 60_000; // for a loop proof. zerolang's own limit is 15 seconds, which a busy machine can reach
  const insist = async (ask) => {
    for (let i = 1; ; i++) {
      const p = await ask();
      asked = Math.max(asked, i);
      if (p.verdict !== "REFUTED" || p.counterexample || i === 3) return p;
    }
  };
  const cli = await insist(() => zero(["--experimental=prove", "prove", "--target", "wasm32", "--wasm", wasm, "--func", exp.export, "--spec", join(dir, spec),
    ...(hints ? ["--hints", join(dir, hints), "--timeout-ms", String(limit)] : []), ...(solver ? ["--solver", solver] : []), "--no-cache"]));
  let proof = cli, viaAgent;
  if (client) {
    // The agent gives file names, not packed bytes. The hashes show both sides proved the same thing.
    try {
      proof = await insist(() => proveWith(client, { target: "wasm32", hex, func: exp.export, spec, ...(hints && { hints, timeout_ms: limit }), ...(solver && { solver }), no_cache: true }));
    } catch (e) { proof = { verdict: "ERROR", code: "agent-failed", message: e.message }; }
    const differs = ["verdict", "code", "code_sha256", "spec_sha256", "vc_set_sha256"].filter((k) => proof[k] !== cli[k]);
    viaAgent = { cli: cli.verdict, same: differs.length === 0, ...(differs.length && { differs }) };
  }
  return { proof, viaAgent, asked };
};
const assigned = (proof, name) => {
  const a = proof.counterexample?.assignments.find((v) => v.name === name);
  return a && Number(a.value.replace("#", "0"));
};

const checkBuffers = async (client) => {
  const oracle = await loadOracle(dir, exp.oracle);
  for (const [world, w] of Object.entries(exp.worlds)) {
    let spec;
    try { spec = JSON.parse(read(w.spec)); } catch (e) { stop(`${w.spec} is not valid JSON: ${e.message}`); }
    if (!goodSpec(spec)) stop(`${w.spec} must have two params, a ptr and then its length as an int, and one return`);
    let meaning; // the same for every candidate in this world
    const compareSpec = () => {
      const cases = specCases(spec, oracle, w), bad = [];
      for (let i = 0; i < cases.length; i += 1000) {
        const file = join(tmp, "cases.json");
        writeFileSync(file, JSON.stringify({ cases: cases.slice(i, i + 1000).map(({ accept, ...c }) => c) }));
        const r = zero(["--experimental=prove", "spec-eval", "--target", "wasm32", "--spec", join(dir, w.spec), "--cases", file, "--max-iters", "1000000"]);
        if (r.cases?.length !== Math.min(1000, cases.length - i)) stop(`zero spec-eval did not evaluate ${w.spec}: ${r.message}`);
        r.cases.forEach((c, j) => {
          if (cases[i + j].accept ? !c.ok : c.code !== "ensures-failed") bad.push(`${c.name}: ${c.ok ? "the spec accepts it, the oracle does not" : c.message}`);
        });
      }
      return { cases: cases.length, wrong: bad.length, first: bad[0] ?? null };
    };
    for (const [name, cand] of Object.entries(exp.candidates)) {
      const key = sha([tool, runner, sha(readFileSync(new URL("./buffer.mjs", import.meta.url))), process.version, "buffer", exp.export,
        ...[cand.hex, cand.hints, w.spec, exp.oracle].map((f) => sha(read(f))), w.lengths.join(), w.fill, JSON.stringify(w.also ?? []), exp.solver ?? "", String(cand.steps !== undefined)].join("|"));
      const cell = join(cache, key + ".json"), reused = !fresh && existsSync(cell);
      let r;
      if (reused) r = JSON.parse(readFileSync(cell, "utf8"));
      else {
        const wasm = join(tmp, name + ".wasm");
        const packed = zero(["pack", "--file", join(dir, cand.hex), "--out", wasm]);
        if (!packed.ok) stop(`${cand.hex}: ${packed.message}`);
        const instance = new WebAssembly.Instance(loadModule(cand.hex, wasm, { [exp.export]: isFunction, memory: isMemory }));
        if (instance.exports.memory.buffer.byteLength !== PAGE) stop(`${cand.hex} must have exactly 1 page of memory`);
        const { proof, viaAgent, asked } = await prove(client, wasm, cand.hex, w.spec, cand.hints);
        const v8 = v8Runner(instance, exp.export);
        const { inputs, wrong, firstWrong } = sweep(v8, oracle, w);
        let replay = null;
        const at = assigned(proof, "w0_local0"), length = assigned(proof, "w0_local1");
        if (at !== undefined && length !== undefined) {
          replay = findBytes(v8, oracle, w, at, length);
          if (replay.bytes !== null) replay.zero = interpret(zero, wasm, exp.export, replay);
        }
        meaning ??= compareSpec();
        r = { verdict: proof.verdict ?? "ERROR", code: proof.code, solver: proof.solver_version, message: proof.message, ...(asked > 1 && { asked }), agent: viaAgent,
          inputs, wrong, firstWrong, replay, spec: meaning, ...(cand.steps && { steps: countSteps(zero, v8, wasm, exp.export, w) }) };
        if (!client) writeFileSync(cell, JSON.stringify(r)); // an agent run is never reused
      }
      const agree = r.verdict === "PROVED" ? r.wrong === 0
        : r.verdict === "REFUTED" && r.wrong > 0 && r.replay !== null && r.replay.bytes !== null && w.lengths.includes(r.replay.length) && r.replay.v8 === r.replay.zero;
      const stepsOk = !cand.steps || (r.steps.disagree === null && r.steps.same === (cand.steps === "same"));
      const ok = agree && stepsOk && r.spec.wrong === 0 && r.agent?.same !== false && (!cand.expect?.[world] || cand.expect[world] === r.verdict);
      if (!ok) failed = true;
      report({ candidate: name, world, ...r, reused, ok }, (row) => bufferReasons(row, { lengths: w.lengths, expect: cand.expect?.[world], steps: cand.steps }));
    }
  }
};

const checkFunctions = async (client) => {
  const oracle = await loadOracle(dir, exp.oracle);
  for (const [name, cand] of Object.entries(exp.candidates)) {
    for (const [world, w] of Object.entries(exp.worlds)) {
      // Every input that can change the answer is in the key, so an edit reruns only its own cells.
      const key = sha([tool, runner, process.version, exp.export, sha(read(cand.hex)), sha(read(w.spec)), sha(read(exp.oracle)), w.domain.join(), exp.solver ?? ""].join("|"));
      const file = join(cache, key + ".json");
      const reused = !fresh && existsSync(file);
      let r;
      if (reused) r = JSON.parse(readFileSync(file, "utf8"));
      else {
        const wasm = join(tmp, name + ".wasm");
        const packed = zero(["pack", "--file", join(dir, cand.hex), "--out", wasm]);
        if (!packed.ok) stop(`${cand.hex}: ${packed.message}`);
        const instance = new WebAssembly.Instance(loadModule(cand.hex, wasm, { [exp.export]: isFunction }));
        const { proof, viaAgent, asked } = await prove(client, wasm, cand.hex, w.spec);
        const run = (x) => instance.exports[exp.export](x) >>> 0;
        let firstWrong = null, wrong = 0;
        for (let x = w.domain[0]; x < w.domain[1]; x++) if (run(x) !== oracle(x)) { wrong++; firstWrong ??= x; }
        let replay = null;
        const input = assigned(proof, "w0_local0");
        if (input !== undefined) {
          const t = zero(["trace", "--wasm", wasm, "--invoke", exp.export, "--arg", `i32:${input}`, "--json"]);
          replay = { input, expected: oracle(input), v8: run(input), zero: Number(t.values[0].hex) };
        }
        r = { verdict: proof.verdict, code: proof.code, solver: proof.solver_version, message: proof.message, ...(asked > 1 && { asked }), agent: viaAgent, wrong, firstWrong, replay };
        if (!client) writeFileSync(file, JSON.stringify(r)); // an agent run is never reused
      }
      const agree = r.verdict === "PROVED" ? r.wrong === 0
        : r.verdict === "REFUTED" && r.wrong > 0 && r.replay !== null && r.replay.input >= w.domain[0] && r.replay.input < w.domain[1]
          && r.replay.v8 === r.replay.zero && r.replay.v8 !== r.replay.expected;
      const ok = agree && r.agent?.same !== false && (!cand.expect?.[world] || cand.expect[world] === r.verdict);
      if (!ok) failed = true;
      report({ candidate: name, world, ...r, reused, ok }, (row) => proofReasons(row, { domain: w.domain, expect: cand.expect?.[world] }));
    }
  }
};
let client, failure;
try {
  if (agent) client = await connect(ZERO, dir, Number(process.env.LAB_MCP_TIMEOUT_MS ?? 330_000)).catch((e) => stop(`the agent path did not start: ${e.message}`));
  if (exp.kind === "effects") checkEffects();
  else if (exp.kind === "incremental") await checkIncremental();
  else if (exp.kind === "buffer") await checkBuffers(client);
  else await checkFunctions(client);
} catch (e) { failure = { e }; } finally { client?.close(); rmSync(tmp, { recursive: true, force: true }); }
if (failure) giveUp(failure.e);
console.log(JSON.stringify({ ok: !failed, experiment: exp.id, ...(client && { agent: { server: client.server, protocol: client.protocol } }), ran: rows.filter((r) => !r.reused).length, reused: rows.filter((r) => r.reused).length, rows }, null, 2));
process.exit(failed ? 1 : 0);
