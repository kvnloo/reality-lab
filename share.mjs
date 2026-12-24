// lab fork, lab record and lab replay: copy an experiment, write its result to one file, and check that file later.
// Checks always run in a new directory holding only the listed files, so a result cannot depend on anything else there.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const RESULT = "result.json", ORIGIN = "fork.json";
const ENGINE = ["buffer.mjs", "lab.mjs", "mcp.mjs", "reasons.mjs", "share.mjs", "start.mjs"];
const here = fileURLToPath(new URL(".", import.meta.url));
const sha = (x) => createHash("sha256").update(x).digest("hex");
const json = (p) => JSON.parse(readFileSync(p, "utf8"));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const print = (x) => console.log(JSON.stringify(x, null, 2));

// Every file of an experiment except dotfiles, the result and the engine.
const list = (dir, prefix = "") => readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((e) => {
  const p = prefix + e.name;
  if (e.name.startsWith(".") || p === RESULT || ENGINE.includes(p)) return [];
  if (e.isDirectory()) return list(dir, p + "/");
  if (!e.isFile()) throw new Error(`${p} is not a regular file, so a copy may not match it`);
  return [p];
}).sort();
// Markdown is left out of the result, so notes can be edited afterwards. It is not copied for the check either.
const hashes = (dir) => Object.fromEntries(list(dir).filter((p) => !p.endsWith(".md")).map((p) => [p, sha(readFileSync(join(dir, p)))]));
const diff = (from, to) => ({
  changed: Object.keys(from).filter((p) => p in to && from[p] !== to[p]),
  added: Object.keys(to).filter((p) => !(p in from)),
  removed: Object.keys(from).filter((p) => !(p in to)),
});
const copy = (from, to, files) => {
  for (const p of files) {
    mkdirSync(dirname(join(to, p)), { recursive: true });
    copyFileSync(join(from, p), join(to, p));
  }
};

const tools = (rows) => {
  const zero = process.env.ZERO ?? "zero";
  return {
    zero: spawnSync(zero, ["--version"], { encoding: "utf8" }).stdout.trim(),
    zeroSha256: existsSync(zero) ? sha(readFileSync(zero)) : null,
    engineSha256: sha(ENGINE.map((f) => sha(readFileSync(join(here, f)))).join()),
    solver: [...new Set(rows.map((r) => r.solver).filter(Boolean))].join(", ") || null,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
  };
};

// Run the check on a clean copy and build the result from what it returned.
const measure = (dir, files) => {
  const clean = mkdtempSync(join(tmpdir(), "lab-clean-"));
  try {
    copy(dir, clean, Object.keys(files));
    if (!same(hashes(clean), files)) throw new Error("the files changed while they were being copied");
    const r = spawnSync(process.execPath, [join(here, "lab.mjs"), "check", clean, "--fresh"], { encoding: "utf8", maxBuffer: 1 << 26 });
    let out;
    try { out = JSON.parse(r.stdout); } catch { throw new Error(`the check did not finish: ${(r.stderr || r.stdout || String(r.error ?? r.signal)).trim().replaceAll(clean, dir)}`); }
    if (r.status !== 0 || out.ok !== true) {
      process.stderr.write(r.stderr); // why each row failed
      return { failed: out.rows };
    }
    let forkedFrom = null;
    if (files[ORIGIN]) {
      const origin = json(join(clean, ORIGIN));
      const { [ORIGIN]: _, ...now } = files;
      forkedFrom = { id: origin.id, ...diff(origin.files, now) };
    }
    // A solver may pick another counterexample, so that is left out. `firstWrong` and `example` never vary.
    const rows = out.rows.map(({ candidate, world, verdict, inputs, wrong, firstWrong, pairs, moves, steps, baselineSteps, example }) =>
      ({ candidate, world, verdict, inputs, wrong, firstWrong, pairs, moves, steps, baselineSteps, example }));
    return { result: JSON.parse(JSON.stringify({ schema: "reality-lab-result-v0", experiment: out.experiment, forkedFrom, files, rows, tools: tools(out.rows) })) };
  } finally { rmSync(clean, { recursive: true, force: true }); }
};

const fork = (from, to) => {
  if (existsSync(to) && readdirSync(to).length) throw new Error(`${to} is not empty`);
  const { id } = json(join(from, "experiment.json"));
  const { [ORIGIN]: _, ...files } = hashes(from);
  const all = list(from).filter((p) => p !== ORIGIN);
  mkdirSync(to, { recursive: true });
  copy(from, to, all);
  copy(here, to, ENGINE);
  writeFileSync(join(to, ORIGIN), JSON.stringify({ schema: "reality-lab-fork-v0", id, files }, null, 2) + "\n");
  print({ ok: true, fork: to, from: id, next: ["edit the experiment", "node lab.mjs record .", "node lab.mjs replay ."] });
  return 0;
};

const record = (dir) => {
  const { failed, result } = measure(dir, hashes(dir));
  if (failed) {
    print({ ok: false, reason: `the check failed, so ${RESULT} was not written`, rows: failed });
    return 1;
  }
  writeFileSync(join(dir, RESULT), JSON.stringify(result, null, 2) + "\n");
  print({ ok: true, wrote: join(dir, RESULT), forkedFrom: result.forkedFrom, rows: result.rows });
  return 0;
};

const replay = (dir) => {
  if (!existsSync(join(dir, RESULT))) throw new Error(`no ${RESULT} in ${dir}`);
  const { tools: theirs, ...claim } = json(join(dir, RESULT));
  if (claim.schema !== "reality-lab-result-v0") throw new Error("unknown result schema");
  // Compare the files first: if they are not the ones the result describes, nothing in the folder is run.
  const files = hashes(dir);
  const moved = diff(claim.files ?? {}, files);
  if (Object.values(moved).some((l) => l.length)) {
    print({ ok: false, reason: "the files are not the ones this result was recorded from; nothing was run", ...moved });
    return 1;
  }
  const { failed, result } = measure(dir, files);
  if (failed) {
    print({ ok: false, reason: "the check fails here", rows: failed });
    return 1;
  }
  const { tools: ours, ...got } = result;
  const differs = [...new Set([...Object.keys(claim), ...Object.keys(got)])].filter((k) => !same(claim[k], got[k]));
  // Different tools are normal on someone else's machine. They are shown, and only the results must match.
  const otherTools = Object.keys(ours).filter((k) => ours[k] !== theirs?.[k]).map((k) => ({ tool: k, recorded: theirs?.[k] ?? null, here: ours[k] }));
  print({ ok: differs.length === 0, experiment: got.experiment, forkedFrom: got.forkedFrom,
    ...(differs.length && { reason: `the result differs in: ${differs.join(", ")}`, recorded: Object.fromEntries(differs.map((k) => [k, claim[k]])) }),
    rows: got.rows, otherTools });
  return differs.length ? 1 : 0;
};

export const share = ([cmd, ...dirs]) => {
  if (dirs.length !== (cmd === "fork" ? 2 : 1) || dirs.some((d) => d.startsWith("-"))) {
    console.error("usage: lab fork <experiment-dir> <new-dir> | lab record <dir> | lab replay <dir>   (ZERO=path to the zero binary)");
    return 2;
  }
  try { return { fork, record, replay }[cmd](...dirs.map((d) => resolve(d))); }
  catch (e) { print({ ok: false, reason: e.message }); return 1; }
};
