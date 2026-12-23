#!/usr/bin/env node
// ZERO=/path/to/zero node test-worlds.mjs : incremental peg-world checks must fail on wrong outputs, stale state, full-work cheats, bad worlds, or interpreter mismatch.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(process.env.ZERO, "set ZERO to the zero binary");
const ZERO = resolve(process.env.ZERO);
const root = mkdtempSync(join(tmpdir(), "lab-worlds-"));
let n = 0;
const passed = [];
const test = (name, f) => { f(); passed.push(name); };

const copyExp = () => {
  const dir = join(root, String(n++));
  cpSync(join(here, "experiments/peg-world"), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
  return dir;
};
const lab = (argv, env = {}, cwd = here) => {
  const r = spawnSync(process.execPath, [join(here, "lab.mjs"), ...argv], { cwd, encoding: "utf8", env: { ...process.env, ZERO, ...env } });
  const out = r.stdout ? JSON.parse(r.stdout) : null;
  return { status: r.status, stderr: r.stderr, out, row: (c, w) => out?.rows?.find((x) => x.candidate === c && x.world === w) };
};
const run = (edit = () => {}, flags = [], env = {}) => {
  const dir = copyExp();
  const exp = JSON.parse(readFileSync(join(dir, "experiment.json"), "utf8"));
  edit(exp, dir);
  writeFileSync(join(dir, "experiment.json"), JSON.stringify(exp, null, 2));
  return { dir, ...lab(["check", dir, ...flags], env) };
};
const patchFile = (dir, file, from, to) => {
  const p = join(dir, file), s = readFileSync(p, "utf8");
  assert.equal(s.split(from).length, 2, `${file}: expected one match for ${from}`);
  writeFileSync(p, s.replace(from, to));
};

try {
  test("control passes all 12 rows and incremental winners do less work than full", () => {
    const r = run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.out.rows.length, 12);
    assert.equal(r.row("column", "flat").verdict, "HOLDS");
    assert.equal(r.row("column", "two-row").verdict, "REFUTED");
    assert.equal(r.row("cone", "two-row").verdict, "HOLDS");
    assert.equal(r.row("cone", "cascade").verdict, "REFUTED");
    for (const w of ["flat", "two-row", "cascade"]) {
      const t = r.row("tracked", w), f = r.row("full", w);
      assert.equal(t.verdict, "HOLDS");
      assert.equal(t.lessWork, true);
      assert.ok(t.steps < f.steps, `${w}: tracked (${t.steps}) < full (${f.steps})`);
    }
    // Second run reuses all 12 cells; --fresh reruns all 12.
    const r2 = lab(["check", r.dir]);
    assert.equal(r2.status, 0);
    assert.equal(r2.out.ran, 0);
    assert.equal(r2.out.reused, 12);
    const r3 = lab(["check", r.dir, "--fresh"]);
    assert.equal(r3.status, 0);
    assert.equal(r3.out.ran, 12);
    assert.equal(r3.out.reused, 0);
  });

  test("claiming cone holds in cascade fails", () => {
    const r = run((e) => { e.candidates.cone.expect.cascade = "HOLDS"; });
    assert.equal(r.status, 1);
    assert.equal(r.row("cone", "cascade").verdict, "REFUTED");
    assert.equal(r.row("cone", "cascade").ok, false);
  });

  test("copying full.hex into an incremental candidate fails the work check", () => {
    const r = run((_, dir) => copyFileSync(join(dir, "full.hex"), join(dir, "tracked.hex")));
    assert.equal(r.status, 1);
    for (const w of ["flat", "two-row", "cascade"]) {
      const row = r.row("tracked", w);
      assert.equal(row.verdict, "HOLDS");
      assert.equal(row.steps, row.baselineSteps);
      assert.equal(row.lessWork, false);
      assert.equal(row.ok, false);
    }
  });

  test("tracked forgetting destination hits fails immediately", () => {
    // Replace hits[new_idx << 2] with hits[old_idx << 2] in move().
    const r = run((_, dir) => patchFile(dir, "tracked.hex", "20 05 41 02 74 28 02 80 10", "20 04 41 02 74 28 02 80 10"));
    assert.equal(r.status, 1);
    assert.equal(r.row("tracked", "flat").verdict, "REFUTED");
    assert.equal(r.row("tracked", "flat").firstWrong.move, 0);
    assert.equal(r.row("tracked", "flat").replay.sameBytes, true);
    assert.equal(r.row("tracked", "flat").replay.matchesFull, false);
  });

  test("tracked corrupting shared hits bits passes early moves and fails later in cascade", () => {
    // In clear_col, clear the whole hits cell (& 0) instead of just bit col (& inv_bit):
    // wipes sibling marbles from shared cells, passing early moves until a chained move hits that cell.
    const r = run((_, dir) => patchFile(dir, "tracked.hex", "20 02 71 36 02 80 10", "41 00 71 36 02 80 10"));
    assert.equal(r.status, 1);
    assert.equal(r.row("tracked", "flat").verdict, "HOLDS");
    const c = r.row("tracked", "cascade");
    assert.equal(c.verdict, "REFUTED");
    assert.ok(c.firstWrong.move > 0, `expected later-move failure, got move ${c.firstWrong.move}`);
    assert.equal(c.replay.sameBytes, true);
    assert.equal(c.replay.matchesFull, false);
  });

  test("a candidate that forgets to update grid fails even if expect is cleared", () => {
    // In column.hex move(), write 0 to grid[new_idx] instead of dir.
    const r = run((e, dir) => {
      patchFile(dir, "column.hex", "20 06 3a 00 00", "41 00 3a 00 00");
    });
    assert.equal(r.status, 1);
    assert.equal(r.row("column", "flat").verdict, "REFUTED");
    assert.equal(r.row("column", "flat").firstWrong.gridOk, false);
  });

  test("a broken baseline fails even when its expect is omitted", () => {
    // Break full.hex build/trace_col so out[col] writes 0 instead of x, and remove full.expect.
    const r = run((e, dir) => {
      delete e.candidates.full.expect;
      patchFile(dir, "full.hex", "20 00 20 01 3a 00 80 04", "20 00 41 00 3a 00 80 04");
    });
    assert.equal(r.status, 1);
    assert.equal(r.row("full", "flat").firstWrong.move, -1);
    assert.equal(r.row("full", "flat").ok, false);
  });

  test("a broken oracle fails", () => {
    const r = run((_, dir) => patchFile(dir, "oracle.mjs", "x += dir;", "x -= dir;"));
    assert.equal(r.status, 1);
    assert.equal(r.row("full", "flat").verdict, "REFUTED");
    assert.equal(r.row("full", "flat").ok, false);
  });

  test("an interpreter that disagrees with V8 by one byte fails", () => {
    const liar = join(root, "liar.mjs");
    writeFileSync(liar, `#!${process.execPath}
import { spawnSync } from "node:child_process";
const a = process.argv.slice(2);
const r = spawnSync(${JSON.stringify(ZERO)}, a, { encoding: "utf8", maxBuffer: 1 << 26 });
let s = r.stdout;
if (a[0] === "trace") {
  const j = JSON.parse(s);
  const h = j.memDumpHex;
  j.memDumpHex = h.slice(0, -2) + (h.endsWith("00") ? "01" : "00");
  s = JSON.stringify(j);
}
process.stdout.write(s);
process.exitCode = r.status;
`, { mode: 0o755 });
    const r = run(() => {}, [], { ZERO: liar });
    assert.equal(r.status, 1);
    assert.equal(r.row("full", "flat").verdict, "HOLDS");
    assert.equal(r.row("full", "flat").replay.sameBytes, false);
    assert.equal(r.row("full", "flat").ok, false);
  });

  const refused = (name, edit, pattern) => test(name, () => {
    const r = run(edit);
    assert.notEqual(r.status, 0, `${name} must be refused`);
    assert.match(r.stderr, pattern);
  });
  refused("empty move list is refused", (e) => { e.worlds.flat.moves = []; }, /has no moves/);
  refused("move from empty cell is refused", (e) => { e.worlds.flat.moves[0] = [0, 0, 1, 0]; }, /no peg/);
  refused("move onto occupied cell is refused", (e) => { e.worlds.flat.moves[0] = [2, 0, 6, 0]; }, /is occupied/);
  refused("out-of-bounds peg is refused", (e) => { e.worlds.flat.pegs.push([32, 0, 1]); }, /bad peg/);
  refused("no-op world is refused", (e) => { e.worlds.flat.moves = [[2, 0, 2, 0]]; }, /no move that changes any output/);
  refused("unknown baseline is refused", (e) => { e.baseline = "missing"; }, /unknown baseline/);
  refused("state range smaller than output is refused", (e) => { e.layout.state = [0, 512]; }, /state must cover/);

  test("--agent refuses incremental experiments", () => {
    const r = run(() => {}, ["--agent"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /incremental experiments have none/);
  });

  test("fork, record and replay work on peg-world and reject a tampered step count", () => {
    const fk = join(root, "forked");
    assert.equal(lab(["fork", "experiments/peg-world", fk]).status, 0);
    const rec = lab(["record", fk]);
    assert.equal(rec.status, 0, rec.out?.reason);
    const rep = lab(["replay", fk]);
    assert.equal(rep.status, 0, rep.out?.reason);
    // Tampering with recorded steps must fail replay.
    const resPath = join(fk, "result.json");
    const res = JSON.parse(readFileSync(resPath, "utf8"));
    res.rows.find((x) => x.candidate === "tracked" && x.world === "cascade").steps -= 1;
    writeFileSync(resPath, JSON.stringify(res, null, 2));
    const bad = lab(["replay", fk]);
    assert.equal(bad.status, 1);
    assert.match(bad.out.reason, /differs in: rows$/);
  });

  console.log(JSON.stringify({ ok: true, cases: passed.length, passed }, null, 2));
} finally { rmSync(root, { recursive: true, force: true }); }
