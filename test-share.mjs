#!/usr/bin/env node
// ZERO=/path/to/zero node test-share.mjs : a fork replays from a clean copy, and a changed file or claim does not.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(process.env.ZERO, "set ZERO to the zero binary");
const ZERO = realpathSync(process.env.ZERO);
const root = mkdtempSync(join(tmpdir(), "lab-test-"));
let n = 0;
const passed = [];
const test = (name, f) => { f(); passed.push(name); };
const lab = (cwd, argv, { engine = "lab.mjs", zero = ZERO } = {}) => {
  const r = spawnSync(process.execPath, [engine, ...argv], { cwd, encoding: "utf8", env: { ...process.env, ZERO: zero } });
  assert.ok(r.stdout, r.stderr);
  return { status: r.status, ...JSON.parse(r.stdout) };
};
const place = () => join(root, String(n++));
const copyOf = (dir) => { const to = place(); cpSync(dir, to, { recursive: true }); return to; };
const edit = (dir, file, from, to) => {
  const s = readFileSync(join(dir, file), "utf8");
  assert.equal(s.split(from).length, 2, `the text to change occurs once in ${file}`);
  writeFileSync(join(dir, file), s.replace(from, to));
};
const claim = (dir, change) => {
  const p = join(dir, "result.json"), r = JSON.parse(readFileSync(p, "utf8"));
  change(r);
  writeFileSync(p, JSON.stringify(r));
};
const row = (r, c, w) => r.rows.find((x) => x.candidate === c && x.world === w);

try {
  // One real fork: `short` gets a wrong shift, so it is now refuted in both worlds.
  const first = place();
  assert.equal(lab(here, ["fork", "experiments/frame-clock", first]).status, 0);
  const plain = copyOf(first);
  edit(first, "short.hex", "41 0c 76", "41 0b 76");

  test("a result that contradicts the expectation is not recorded", () => {
    const r = lab(first, ["record", "."]);
    assert.equal(r.status, 1);
    assert.equal(row(r, "short", "12s").verdict, "REFUTED");
    assert.ok(!existsSync(join(first, "result.json")));
  });

  const exp = JSON.parse(readFileSync(join(first, "experiment.json"), "utf8"));
  exp.candidates.short.expect["12s"] = "REFUTED";
  writeFileSync(join(first, "experiment.json"), JSON.stringify(exp, null, 2));
  const made = lab(first, ["record", "."]);
  assert.equal(made.status, 0, made.reason);
  assert.deepEqual(made.forkedFrom, { id: "frame-clock", changed: ["experiment.json", "short.hex"], added: [], removed: [] });
  const fork = copyOf(first);
  rmSync(first, { recursive: true });

  test("a clean copy replays with its own engine", () => {
    const r = lab(fork, ["replay", "."]);
    assert.equal(r.status, 0, r.reason);
    assert.equal(r.rows.length, 6);
    assert.equal(row(r, "short", "12s").verdict, "REFUTED");
    assert.deepEqual(r.otherTools, []);
  });
  test("it also replays with the reader's engine and without the fork's", () => {
    const d = copyOf(fork);
    for (const f of ["buffer.mjs", "lab.mjs", "mcp.mjs", "reasons.mjs", "share.mjs", "start.mjs"]) rmSync(join(d, f));
    assert.equal(lab(here, ["replay", d]).status, 0);
  });
  test("recording twice gives the same file", () => {
    const d = copyOf(fork);
    assert.equal(lab(d, ["record", "."]).status, 0);
    assert.equal(readFileSync(join(d, "result.json"), "utf8"), readFileSync(join(fork, "result.json"), "utf8"));
  });
  test("a fork of a fork names what changed since its parent", () => {
    const d = place();
    assert.equal(lab(fork, ["fork", ".", d]).status, 0);
    assert.ok(!existsSync(join(d, "result.json")), "a result is not inherited");
    const r = lab(d, ["record", "."]);
    assert.equal(r.status, 0, r.reason);
    assert.deepEqual(r.forkedFrom, { id: "frame-clock", changed: [], added: [], removed: [] });
  });
  test("notes can change after recording", () => {
    const d = copyOf(fork);
    writeFileSync(join(d, "NOTES.md"), "why this breaks\n");
    assert.equal(lab(d, ["replay", "."]).status, 0);
  });
  test("another zero build is reported, not refused", () => {
    const d = copyOf(fork), z = join(root, "zero-wrapper");
    writeFileSync(z, `#!/bin/sh\nexec '${ZERO}' "$@"\n`, { mode: 0o755 });
    const r = lab(d, ["replay", "."], { zero: z });
    assert.equal(r.status, 0, r.reason);
    assert.deepEqual(r.otherTools.map((t) => t.tool), ["zeroSha256"]);
  });

  // A stand-in zero that removes the counterexample from the refutations `drop` picks by number, as the compiled one
  // sometimes does by itself. A real loss underneath is asked again here, so the engine sees only the planned losses and
  // the exact counts below cannot fail by chance.
  const standIn = (drop, under = ZERO) => {
    const id = n++, z = join(root, `zero-${id}.mjs`), count = join(root, `count-${id}`);
    writeFileSync(z, `#!${process.execPath}
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const ask = () => spawnSync(${JSON.stringify(under)}, process.argv.slice(2), { encoding: "utf8" });
const refuted = (r) => process.argv.includes("prove") && JSON.parse(r.stdout).verdict === "REFUTED";
let r = ask();
for (let i = 1; i < 5 && refuted(r) && !JSON.parse(r.stdout).counterexample; i++) r = ask();
let out = r.stdout;
if (refuted(r)) {
  const n = existsSync(${JSON.stringify(count)}) ? Number(readFileSync(${JSON.stringify(count)}, "utf8")) : 0;
  writeFileSync(${JSON.stringify(count)}, String(n + 1));
  if ((${drop})(n)) out = JSON.stringify({ ...JSON.parse(out), counterexample: null });
}
process.stdout.write(out);
process.exitCode = r.status;
`, { mode: 0o755 });
    return z;
  };
  const shown = (zero) => {
    const r = lab(fork, ["check", ".", "--fresh"], { zero });
    assert.equal(r.status, 0);
    assert.equal(r.rows[0].asked, 3);
    assert.equal(r.rows[0].replay.input >= 24, true);
    assert.ok(r.rows.slice(1).every((x) => !("asked" in x)));
  };
  test("a missing counterexample is asked for again, and that is shown", () => shown(standIn((n) => n < 2)));
  test("a zero that loses counterexamples by itself does not change those counts", () => {
    const flaky = standIn((n) => n % 2 === 0);
    // Used directly, it makes other rows ask twice.
    const r = lab(fork, ["check", ".", "--fresh"], { zero: flaky });
    assert.equal(r.status, 0);
    assert.ok(r.rows.slice(1).some((x) => x.asked === 2));
    shown(standIn((n) => n < 2, flaky));
  });
  test("a counterexample that never comes fails", () => {
    const r = lab(fork, ["check", ".", "--fresh"], { zero: standIn((n) => n < 3) });
    assert.equal(r.status, 1);
    assert.deepEqual(r.rows.map((x) => x.ok), [false, true, true, true, true, true]);
    assert.equal(r.rows[0].replay, null);
  });

  const refused = (name, change, reason, more = () => {}) => test(name, () => {
    const d = copyOf(fork);
    change(d);
    const r = lab(d, ["replay", "."]);
    assert.equal(r.status, 1, name);
    assert.match(r.reason, reason);
    more(r, d);
  });
  refused("a changed oracle fails and is not run",
    (d) => writeFileSync(join(d, "oracle.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(root, "ran"))}, "");\n` + readFileSync(join(d, "oracle.mjs"), "utf8")),
    /nothing was run/, (r) => { assert.deepEqual(r.changed, ["oracle.mjs"]); assert.ok(!existsSync(join(root, "ran"))); });
  refused("a changed candidate fails", (d) => edit(d, "wide.hex", "41 10 76", "41 0f 76"), /nothing was run/, (r) => assert.deepEqual(r.changed, ["wide.hex"]));
  refused("a missing file fails", (d) => rmSync(join(d, "naive.hex")), /nothing was run/, (r) => assert.deepEqual(r.removed, ["naive.hex"]));
  refused("an added file fails", (d) => writeFileSync(join(d, "extra.json"), "{}"), /nothing was run/, (r) => assert.deepEqual(r.added, ["extra.json"]));
  refused("a false verdict fails", (d) => claim(d, (r) => { r.rows.find((x) => x.verdict === "REFUTED").verdict = "PROVED"; }), /differs in: rows$/);
  refused("a false count of wrong frames fails", (d) => claim(d, (r) => { r.rows[0].wrong--; }), /differs in: rows$/);
  refused("a dropped row fails", (d) => claim(d, (r) => { r.rows.pop(); }), /differs in: rows$/);
  refused("a false history fails", (d) => claim(d, (r) => { r.forkedFrom.changed = []; }), /differs in: forkedFrom$/);
  refused("a missing result fails", (d) => rmSync(join(d, "result.json")), /no result\.json/);
  refused("a symlink fails", (d) => { rmSync(join(d, "naive.hex")); symlinkSync(join(fork, "naive.hex"), join(d, "naive.hex")); }, /not a regular file/);

  test("an experiment that needs a file outside its folder is not recorded", () => {
    const d = copyOf(plain);
    writeFileSync(join(root, "outside.mjs"), readFileSync(join(d, "oracle.mjs")));
    writeFileSync(join(d, "oracle.mjs"), 'export { default } from "../outside.mjs";\n');
    // The plain check passes here, which is why recording uses a clean copy.
    assert.equal(lab(d, ["check", "."]).status, 0);
    const r = lab(d, ["record", "."]);
    assert.equal(r.status, 1);
    assert.match(r.reason, /outside\.mjs/);
    assert.ok(!existsSync(join(d, "result.json")));
  });
  test("a fork never writes into a folder that has files", () => {
    const d = place();
    mkdirSync(d);
    writeFileSync(join(d, "mine.txt"), "keep");
    const r = lab(here, ["fork", "experiments/frame-clock", d]);
    assert.equal(r.status, 1);
    assert.match(r.reason, /not empty/);
    assert.deepEqual(readdirSync(d), ["mine.txt"]);
  });
  console.log(JSON.stringify({ ok: true, cases: passed.length, passed }, null, 2));
} finally { rmSync(root, { recursive: true, force: true }); }
