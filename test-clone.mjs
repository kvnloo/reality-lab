#!/usr/bin/env node
// ZERO=/path/to/zero node test-clone.mjs [--full] : a fresh git clone passes every hygiene, CI, check and
// fork/replay test, and broken clones fail for the expected reason. Pass --full to also run the full
// 10,000 ms + zero-trace sweep for effects experiments inside the clone (otherwise CI runs that step directly
// and test-clone verifies packing, schema, attribution, and a live V8 camera/time smoke check in the clone).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(process.env.ZERO, "set ZERO to the zero binary");
const ZERO = realpathSync(process.env.ZERO);
const fullEffects = process.argv.includes("--full");
const root = mkdtempSync(join(tmpdir(), "lab-clone-test-"));
let n = 0;
const passed = [];

const run = (cmd, argv, cwd, env = {}) => {
  const r = spawnSync(cmd, argv, { cwd, encoding: "utf8", maxBuffer: 1 << 26, env: { ...process.env, ZERO, ...env } });
  if (r.error) throw r.error;
  return r;
};
const git = (cwd, argv) => {
  const r = run("git", argv, cwd);
  if (r.status !== 0) throw new Error(`git ${argv.join(" ")}: ${r.stderr || r.stdout}`);
  return r.stdout;
};
const cloneFrom = (src) => {
  const dest = join(root, `clone-${n++}`);
  git(root, ["clone", "--quiet", src, dest]);
  return dest;
};
const discover = (repo, base) => {
  const dir = join(repo, base);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "experiment.json")))
    .map((e) => `${base}/${e.name}`)
    .sort();
};

// Smoke-check an effects experiment inside a fresh clone: pack its .hex and verify its t=0 pairs in V8
// match every candidate's expected verdict. (Full 10,000 ms sweep + zero trace runs via `lab check --fresh`.)
const smokeEffects = (repo, expRel) => {
  const dir = join(repo, expRel);
  const exp = JSON.parse(readFileSync(join(dir, "experiment.json"), "utf8"));
  assert.equal(exp.schema, "reality-lab-experiment-v0");
  assert.equal(exp.kind, "effects");
  const wasm = join(root, `effects-${n++}.wasm`);
  const packed = run(ZERO, ["pack", "--file", join(dir, exp.hex), "--out", wasm], repo);
  assert.equal(packed.status, 0, `${expRel}: zero pack failed: ${packed.stderr || packed.stdout}`);
  const mod = new WebAssembly.Module(readFileSync(wasm));
  const names = Object.keys(exp.outputs);
  const spans = Object.values(exp.outputs);
  const lo = Math.min(...spans.map(([o]) => o));
  const hi = Math.max(...spans.map(([o, len]) => o + len));
  const boot = () => {
    const e = new WebAssembly.Instance(mod).exports;
    return (argv) => { e[exp.export](...argv); return Buffer.from(e.memory.buffer, lo, hi - lo); };
  };
  const changed = (a, b) => names.filter((_, i) => {
    const [o, len] = spans[i];
    return a.compare(b, o - lo, o - lo + len, o - lo, o - lo + len) !== 0;
  });
  const at = (argv, t) => argv.map((v) => (Number.isInteger(v) ? v : t + Number(/^t(?:\+(\d+))?$/.exec(v)[1] ?? 0)));
  let rows = 0;
  for (const [world, w] of Object.entries(exp.worlds)) {
    const call = boot();
    const t0 = w.t[0];
    const before = Buffer.from(call(at(w.from, t0)));
    const actualSets = w.to.map((to) => changed(before, call(at(to, t0))).join());
    for (const [name, cand] of Object.entries(exp.candidates)) {
      const claim = names.filter((k) => cand.changes.includes(k)).join();
      const verdict = actualSets.every((s) => s === claim) ? "HOLDS" : "REFUTED";
      if (cand.expect?.[world]) {
        assert.equal(verdict, cand.expect[world], `${expRel}: ${name}/${world} expected ${cand.expect[world]}, got ${verdict}`);
      }
      rows++;
    }
  }
  return rows;
};

// Verify a freshly cloned repository: required files, tracked-file hygiene, CI workflow coverage,
// fresh experiment checks, and fork/record/replay isolation.
const verifyClone = (repo, { experiments = null, runForks = true } = {}) => {
  const tracked = git(repo, ["ls-files"]).split("\n").filter(Boolean);
  assert.ok(tracked.length > 0, "clone has tracked files");

  for (const req of ["README.md", "LICENSE", "CONTRIBUTING.md", ".gitignore", ".github/workflows/ci.yml", "ci.mjs",
    "experiments/ocean-effects/LICENSE", "experiments/ocean-effects/SOURCE.md"]) {
    assert.ok(tracked.includes(req), `missing required tracked file: ${req}`);
  }

  // Hygiene: no caches, recorded artifacts, symlinks, or machine-local/private paths.
  const localPath = /(?:\/Users\/|\/home\/|\/Volumes\/|studio-box|z0bin)/i;
  for (const rel of tracked) {
    assert.ok(!rel.split("/").includes(".lab"), `tracked cache file: ${rel}`);
    assert.ok(!rel.endsWith("/result.json") && rel !== "result.json", `tracked result.json: ${rel}`);
    assert.ok(!rel.endsWith("/fork.json") && rel !== "fork.json", `tracked fork.json: ${rel}`);
    const full = join(repo, rel);
    assert.ok(lstatSync(full).isFile(), `tracked symlink or non-regular file: ${rel}`);
    if (rel !== "test-clone.mjs") {
      const text = readFileSync(full, "utf8");
      assert.ok(!localPath.test(text), `local or private path leaked in ${rel}`);
    }
  }

  // CI workflow structural and coverage checks.
  const ci = readFileSync(join(repo, ".github/workflows/ci.yml"), "utf8");
  for (const key of [/^name:/m, /^on:/m, /^permissions:/m, /^jobs:/m]) {
    assert.match(ci, key, `ci.yml missing top-level section ${key}`);
  }
  assert.ok(ci.includes("sha256sum -c"), "ci.yml must verify downloaded binaries with sha256sum -c");
  // GitHub Actions rejects ${{ runner.temp }} inside job-level `env:`.
  const lines = ci.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/^    env:\s*$/.test(lines[i])) {
      for (let j = i + 1; j < lines.length && (/^      /.test(lines[j]) || lines[j].trim() === ""); j++) {
        assert.ok(!lines[j].includes("runner.temp"), "ci.yml must not reference runner.temp in job-level env");
      }
    }
  }
  const allExperiments = [...discover(repo, "experiments"), ...discover(repo, "solutions")];
  assert.ok(allExperiments.length >= 5, "clone has all experiments and solutions");
  const tests = tracked.filter((f) => /^test-[^/]+\.mjs$/.test(f)).sort();
  assert.ok(tests.length >= 6, "clone has all test suites");
  // ci.yml must call ci.mjs for both jobs, and ci.mjs must plan everything git tracks. What to expect comes from
  // `git ls-files`, not from ci.mjs: any folder under experiments/ or solutions/, any experiment.json, any test-*.mjs.
  const plan = (job) => {
    assert.match(ci, new RegExp(`^ +node ci\\.mjs ${job}$`, "m"), `ci.yml does not call ci.mjs ${job}`);
    const r = run(process.execPath, [join(repo, "ci.mjs"), job, "--list"], repo);
    assert.equal(r.status, 0, `ci.mjs ${job} --list failed: ${r.stderr || r.stdout}`);
    return r.stdout.split("\n").filter(Boolean);
  };
  const verify = plan("verify"), agent = plan("agent");
  const folders = [...new Set(tracked.flatMap((f) =>
    /^((?:experiments|solutions)\/[^/]+)\//.exec(f)?.[1] ?? /^(.+)\/experiment\.json$/.exec(f)?.[1] ?? []))].sort();
  for (const exp of folders) {
    assert.ok(verify.includes(`lab.mjs check ${exp} --fresh`), `CI does not run ${exp}`);
  }
  for (const t of tests) {
    assert.ok(verify.includes(t) || agent.includes(t), `CI does not run ${t}`);
  }
  const proofs = allExperiments.filter((e) => [undefined, "buffer"].includes(JSON.parse(readFileSync(join(repo, e, "experiment.json"), "utf8")).kind));
  assert.deepEqual(agent.filter((c) => c.startsWith("lab.mjs ")).sort(),
    proofs.map((e) => `lab.mjs check ${e} --agent`).sort(), "CI agent job must cover exactly the proof experiments");

  // Run checks inside the fresh clone using only the clone's own files.
  const toCheck = experiments ?? allExperiments;
  const checked = [];
  for (const expRel of toCheck) {
    const meta = JSON.parse(readFileSync(join(repo, expRel, "experiment.json"), "utf8"));
    if (meta.kind === "effects" && !fullEffects) {
      const rows = smokeEffects(repo, expRel);
      checked.push({ experiment: expRel, mode: "pack+v8-smoke", rows });
      continue;
    }
    const r = run(process.execPath, [join(repo, "lab.mjs"), "check", expRel, "--fresh"], repo);
    assert.equal(r.status, 0, `${expRel} failed in fresh clone: ${r.stderr || r.stdout}`);
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, true, `${expRel} reported ok !== true`);
    assert.equal(out.reused, 0, `${expRel} reused cache in fresh clone`);
    assert.ok(out.ran > 0, `${expRel} ran no rows`);
    checked.push({ experiment: expRel, mode: "fresh", rows: out.rows.length });
  }

  // Fork -> record -> replay into a separate empty directory outside the clone.
  const replayed = [];
  if (runForks) {
    for (const exp of ["experiments/frame-clock", "experiments/peg-world"]) {
      const forkDir = join(root, `fork-${n++}`);
      const replayCwd = join(root, `empty-${n++}`);
      mkdirSync(replayCwd, { recursive: true });
      const fk = run(process.execPath, [join(repo, "lab.mjs"), "fork", exp, forkDir], repo);
      assert.equal(fk.status, 0, `fork ${exp}: ${fk.stderr || fk.stdout}`);
      const rec = run(process.execPath, [join(forkDir, "lab.mjs"), "record", "."], forkDir);
      assert.equal(rec.status, 0, `record ${exp}: ${rec.stderr || rec.stdout}`);
      const rep = run(process.execPath, [join(repo, "lab.mjs"), "replay", forkDir], replayCwd);
      assert.equal(rep.status, 0, `replay ${exp}: ${rep.stderr || rep.stdout}`);
      const repOut = JSON.parse(rep.stdout);
      assert.equal(repOut.ok, true);
      replayed.push({ experiment: exp, rows: repOut.rows.length });
    }
  }
  return { tracked: tracked.length, checked, replayed, verify, agent };
};

// Clone the real repo into a staging repo, apply a mutation (optionally committed), then fresh-clone from it.
const mutateAndClone = (mutate, { commit = true } = {}) => {
  const stage = cloneFrom(here);
  git(stage, ["config", "user.name", "Test"]);
  git(stage, ["config", "user.email", "test@example.invalid"]);
  git(stage, ["config", "commit.gpgsign", "false"]);
  mutate(stage);
  if (commit) {
    git(stage, ["add", "-A"]);
    git(stage, ["commit", "--quiet", "-m", "mutation"]);
  }
  return cloneFrom(stage);
};

const mustFail = (name, mutate, pattern, opts = {}) => {
  const badClone = mutateAndClone(mutate, { commit: opts.commit ?? true });
  let err = null;
  try {
    verifyClone(badClone, { experiments: opts.experiments ?? ["experiments/frame-clock"], runForks: false });
  } catch (e) { err = e; }
  assert.ok(err, `${name}: expected failure, but verifyClone passed`);
  assert.match(err.message, pattern, `${name}: unexpected error: ${err.message}`);
  passed.push(name);
};

try {
  // 1. Control: the real committed repo passes every fresh-clone check.
  const fresh = cloneFrom(here);
  const summary = verifyClone(fresh);
  passed.push("fresh-clone-control");

  // 2-12. Negative cases: every check must catch a broken clone.
  mustFail("tracked .lab cache fails", (d) => {
    mkdirSync(join(d, "experiments/frame-clock/.lab"), { recursive: true });
    writeFileSync(join(d, "experiments/frame-clock/.lab/cached.json"), "{}");
    git(d, ["add", "-f", "experiments/frame-clock/.lab/cached.json"]);
  }, /tracked cache file/);

  mustFail("hardcoded local path fails", (d) => {
    writeFileSync(join(d, "README.md"), readFileSync(join(d, "README.md"), "utf8") + "\nZERO=/Users/alice/zero\n");
  }, /local or private path leaked/);

  mustFail("committed symlink fails", (d) => {
    symlinkSync("README.md", join(d, "LINK.md"));
  }, /tracked symlink/);

  mustFail("missing CONTRIBUTING.md fails", (d) => {
    rmSync(join(d, "CONTRIBUTING.md"));
  }, /missing required tracked file: CONTRIBUTING\.md/);

  mustFail("missing third-party LICENSE fails", (d) => {
    rmSync(join(d, "experiments/ocean-effects/LICENSE"));
  }, /missing required tracked file: experiments\/ocean-effects\/LICENSE/);

  mustFail("runner.temp in job-level env fails CI check", (d) => {
    const p = join(d, ".github/workflows/ci.yml");
    const s = readFileSync(p, "utf8").replace("    timeout-minutes: 25\n",
      "    timeout-minutes: 25\n    env:\n      CACHE: ${{ runner.temp }}/cache\n");
    writeFileSync(p, s);
  }, /runner\.temp in job-level env/);

  const edit = (d, file, from, to) => {
    const p = join(d, file), s = readFileSync(p, "utf8");
    assert.ok(s.includes(from), `the text to change occurs in ${file}`);
    writeFileSync(p, s.replace(from, to));
  };

  // A new experiment and a new suite are picked up with no workflow edit.
  const grown = mutateAndClone((d) => {
    cpSync(join(d, "experiments/frame-clock"), join(d, "experiments/new-clock"),
      { recursive: true, filter: (p) => !p.endsWith(".lab") });
    writeFileSync(join(d, "test-new.mjs"), "process.exit(0);\n");
  });
  const found = verifyClone(grown, { experiments: ["experiments/new-clock"], runForks: false });
  assert.ok(found.verify.includes("lab.mjs check experiments/new-clock --fresh"));
  assert.ok(found.verify.includes("test-new.mjs"));
  assert.ok(found.agent.includes("lab.mjs check experiments/new-clock --agent"));
  passed.push("new experiment and suite are discovered");

  mustFail("ci.yml not calling ci.mjs verify fails", (d) => {
    edit(d, ".github/workflows/ci.yml", "node ci.mjs verify", "# node ci.mjs verify");
  }, /ci\.yml does not call ci\.mjs verify/);

  mustFail("ci.yml not calling ci.mjs agent fails", (d) => {
    edit(d, ".github/workflows/ci.yml", "node ci.mjs agent", "true");
  }, /ci\.yml does not call ci\.mjs agent/);

  mustFail("experiment skipped by ci.mjs fails coverage check", (d) => {
    edit(d, "ci.mjs", ".map((e) => `${base}/${e.name}`)",
      '.filter((e) => e.name !== "peg-world").map((e) => `${base}/${e.name}`)');
  }, /CI does not run experiments\/peg-world/);

  mustFail("experiment folder without experiment.json fails coverage check", (d) => {
    mkdirSync(join(d, "experiments/half-done"));
    writeFileSync(join(d, "experiments/half-done/candidate.hex"), "");
  }, /CI does not run experiments\/half-done/);

  mustFail("experiment outside experiments/ and solutions/ fails coverage check", (d) => {
    cpSync(join(d, "experiments/frame-clock"), join(d, "drafts/clock"), { recursive: true, filter: (p) => !p.endsWith(".lab") });
  }, /CI does not run drafts\/clock/);

  mustFail("test suite skipped by ci.mjs fails coverage check", (d) => {
    edit(d, "ci.mjs", 't !== "test-agent.mjs"', 't !== "test-agent.mjs" && t !== "test-share.mjs"');
  }, /CI does not run test-share\.mjs/);

  mustFail("proof experiment missing from the agent job fails", (d) => {
    edit(d, "ci.mjs", "...proofs.map(", "...proofs.slice(1).map(");
  }, /agent job must cover exactly the proof experiments/);

  mustFail("wrong expectation committed in frame-clock fails", (d) => {
    const p = join(d, "experiments/frame-clock/experiment.json");
    writeFileSync(p, readFileSync(p, "utf8").replace('"24s": "REFUTED"', '"24s": "PROVED"'));
  }, /experiments\/frame-clock failed in fresh clone/);

  mustFail("wrong expectation committed in ocean-effects fails", (d) => {
    const p = join(d, "experiments/ocean-effects/experiment.json");
    writeFileSync(p, readFileSync(p, "utf8").replace('"camera": "REFUTED"', '"camera": "HOLDS"'));
  }, /experiments\/ocean-effects: view-and-waves\/camera expected HOLDS, got REFUTED/, { experiments: ["experiments/ocean-effects"] });

  mustFail("untracked file referenced by committed experiment fails in fresh clone", (d) => {
    const expPath = join(d, "experiments/frame-clock/experiment.json");
    const exp = JSON.parse(readFileSync(expPath, "utf8"));
    exp.candidates.extra = { hex: "extra.hex", expect: { "12s": "PROVED", "24s": "PROVED" } };
    writeFileSync(expPath, JSON.stringify(exp, null, 2));
    // Commit experiment.json, but leave extra.hex untracked in the source repo (local check passes, fresh clone fails).
    git(d, ["add", expPath]);
    git(d, ["commit", "--quiet", "-m", "reference untracked file"]);
    writeFileSync(join(d, "experiments/frame-clock/extra.hex"), readFileSync(join(d, "experiments/frame-clock/wide.hex")));
    const local = run(process.execPath, [join(d, "lab.mjs"), "check", "experiments/frame-clock", "--fresh"], d);
    assert.equal(local.status, 0, "staging working tree with untracked file should pass locally");
  }, /experiments\/frame-clock failed in fresh clone/, { commit: false });

  console.log(JSON.stringify({ ok: true, cases: passed.length, summary, passed }, null, 2));
} finally { rmSync(root, { recursive: true, force: true }); }
