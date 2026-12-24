#!/usr/bin/env node
// ZERO=/path/to/zero node compare.mjs <commit|branch|/path/to/other/zero> [experiment-dir ...]
// Runs `lab check --fresh` with ZERO and with another zerolang, and lists every row that differs. A commit or branch is
// fetched from GitHub and run from source, so this runs that commit's code. With no folders, it runs all of them.
// Exit 0: nothing differs. Exit 1: something differs. Exit 2: the comparison could not be made.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = "https://github.com/vercel-labs/zerolang";
// A solver may pick another counterexample or need another try, so those are not compared. `ok` still covers the replay.
const FIELDS = ["verdict", "code", "inputs", "spec", "wrong", "firstWrong", "pairs", "moves", "steps", "baselineSteps", "example", "ok"];
const here = fileURLToPath(new URL(".", import.meta.url));
const [ref, ...dirs] = process.argv.slice(2);
if (!ref || [ref, ...dirs].some((a) => a.startsWith("-"))) {
  console.error("usage: ZERO=/path/to/zero node compare.mjs <commit|branch|/path/to/other/zero> [experiment-dir ...]");
  process.exit(2);
}
const root = mkdtempSync(join(tmpdir(), "lab-compare-"));
const run = (cmd, argv, opts = {}) => {
  const r = spawnSync(cmd, argv, { encoding: "utf8", maxBuffer: 1 << 26, ...opts });
  if (r.error) throw r.error;
  return r;
};
const must = (cmd, argv, opts) => {
  const r = run(cmd, argv, opts);
  if (r.status !== 0) throw new Error(`${cmd} ${argv.join(" ")}: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
};
const version = (zero) => must(zero, ["--version"]);

const fromSource = () => {
  const src = join(root, "zerolang");
  mkdirSync(src);
  const git = (...argv) => must("git", argv, { cwd: src });
  git("init", "--quiet");
  git("fetch", "--quiet", "--depth", "1", REPO, ref);
  git("checkout", "--quiet", "FETCH_HEAD", "--", "src", "package.json");
  const [commit, date] = git("log", "-1", "--format=%H %cI", "FETCH_HEAD").split(" ");
  const zero = join(root, "zero");
  const quote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
  writeFileSync(zero, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(src, "src/cli.ts"))} "$@"\n`, { mode: 0o755 });
  return { zero, commit, date };
};

// A check that prints no rows did not finish. That is a result to report, not a reason to stop.
const check = (zero, dir) => {
  const r = run(process.execPath, [join(here, "lab.mjs"), "check", dir, "--fresh"], { env: { ...process.env, ZERO: zero } });
  try { return { rows: JSON.parse(r.stdout).rows, ok: r.status === 0 }; }
  catch { return { rows: [], ok: false, error: (r.stderr || r.stdout || String(r.signal)).trim() }; }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const compare = (experiment, before, after) => {
  if (after.error) return [{ experiment, error: after.error }];
  const key = (r) => JSON.stringify([r.candidate, r.world]);
  const old = new Map(before.rows.map((r) => [key(r), r])), now = new Map(after.rows.map((r) => [key(r), r]));
  return [...new Set([...old.keys(), ...now.keys()])].flatMap((k) => {
    const a = old.get(k), b = now.get(k), [candidate, world] = JSON.parse(k);
    if (!a || !b) return [{ experiment, candidate, world, error: `the row is only in the ${a ? "baseline" : "other"} run` }];
    const changed = FIELDS.filter((f) => !same(a[f], b[f]));
    return changed.length === 0 ? [] : [{ experiment, candidate, world,
      changed: Object.fromEntries(changed.map((f) => [f, { baseline: a[f] ?? null, other: b[f] ?? null }])),
      ...(b.message && { message: b.message }) }];
  });
};

let status = 2;
try {
  if (!process.env.ZERO) throw new Error("set ZERO to the zero binary to compare with");
  const baseline = existsSync(process.env.ZERO) ? realpathSync(process.env.ZERO) : process.env.ZERO;
  const isFile = existsSync(ref) && statSync(ref).isFile();
  const { zero, ...source } = isFile ? { zero: realpathSync(ref) } : fromSource();
  const report = { baseline: version(baseline), other: { version: version(zero), ...source } };
  // ci.mjs already knows how to find every experiment and solution.
  const all = () => must(process.execPath, [join(here, "ci.mjs"), "verify", "--list"]).split("\n")
    .flatMap((l) => /^lab\.mjs check (.+) --fresh$/.exec(l)?.[1] ?? []).map((d) => join(here, d));
  const targets = dirs.length ? dirs.map((d) => resolve(d)) : all();
  const differences = [];
  let rows = 0;
  for (const dir of targets) {
    const name = dir.startsWith(here) ? dir.slice(here.length) : dir;
    console.error(`checking ${name} twice`);
    const before = check(baseline, dir);
    // Without a passing baseline, a difference would say nothing about the other zerolang.
    if (!before.ok) throw new Error(`${name} fails with the baseline: ${before.error ?? JSON.stringify(before.rows.filter((r) => !r.ok))}`);
    rows += before.rows.length;
    differences.push(...compare(name, before, check(zero, dir)));
  }
  console.log(JSON.stringify({ ok: differences.length === 0, ...report, experiments: targets.length, rows, differences }, null, 2));
  status = differences.length ? 1 : 0;
} catch (e) {
  console.log(JSON.stringify({ ok: false, reason: e.message }, null, 2));
} finally { rmSync(root, { recursive: true, force: true }); }
process.exit(status);
