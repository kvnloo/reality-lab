#!/usr/bin/env node
// ZERO=/path/to/zero node test-agent.mjs : proofs through `zero mcp` must match the CLI, and every failure must show.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, proveWith } from "./mcp.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
assert.ok(process.env.ZERO, "set ZERO to the zero binary");
const ZERO = resolve(process.env.ZERO);
const root = mkdtempSync(join(tmpdir(), "lab-test-"));
let n = 0, cases = 0;
const lab = (from, flags = [], env = {}) => {
  const dir = join(root, String(n++));
  cpSync(join(here, from), dir, { recursive: true, filter: (p) => !p.endsWith(".lab") });
  const r = spawnSync(process.execPath, [join(here, "lab.mjs"), "check", dir, ...flags], { encoding: "utf8", env: { ...process.env, ZERO, ...env } });
  const out = r.stdout ? JSON.parse(r.stdout) : null;
  return { dir, status: r.status, stderr: r.stderr, rows: out?.rows, row: (c, w) => out.rows.find((x) => x.candidate === c && x.world === w) };
};
// A zero whose CLI is real but whose MCP server is changed: `request` edits each call, `reply` each answer.
const fake = (name, { request = "", reply = "", start = "" }) => {
  const file = join(root, name);
  writeFileSync(file, `#!${process.execPath}
const { spawn, spawnSync } = require("node:child_process");
const zero = ${JSON.stringify(ZERO)}, argv = process.argv.slice(2);
if (argv[0] !== "mcp") process.exit(spawnSync(zero, argv, { stdio: "inherit" }).status ?? 1);
${start}
const c = spawn(zero, argv, { stdio: ["pipe", "pipe", "inherit"] });
const lines = (from, to, edit) => { let b = ""; from.setEncoding("utf8").on("data", (d) => { b += d;
  for (let i; (i = b.indexOf("\\n")) >= 0;) { const m = JSON.parse(b.slice(0, i)); b = b.slice(i + 1); edit(m); to.write(JSON.stringify(m) + "\\n"); } }); };
lines(process.stdin, c.stdin, (m) => { if (m.method !== "tools/call") return; const a = m.params.arguments; ${request} });
lines(c.stdout, process.stdout, (m) => { const s = m.result?.structuredContent; if (!s) return; ${reply} });
process.stdin.on("end", () => c.stdin.end());
c.on("close", (x) => process.exit(x ?? 1));
`);
  chmodSync(file, 0o755);
  return { ZERO: file };
};
try {
  // Same verdict from two separate runs, one without the agent path at all.
  for (const [exp, count] of [["experiments/frame-clock", 6], ["solutions/longest-short", 8], ["solutions/clock-30-24", 4]]) {
    const cli = lab(exp, ["--fresh"]), agent = lab(exp, ["--agent"]);
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(agent.status, 0, agent.stderr);
    const view = (r) => r.rows.map((x) => [x.candidate, x.world, x.verdict]);
    assert.equal(agent.rows.length, count);
    assert.deepEqual(view(agent), view(cli), `${exp}: same verdicts`);
    assert.ok(agent.rows.every((x) => x.agent.same) && cli.rows.every((x) => !x.agent));
    assert.equal(readdirSync(join(agent.dir, ".lab")).length, 0, "agent runs leave nothing to reuse");
    cases++;
  }
  // An unchanged pass-through server passes, so the failures below come from the edits, not from the wrapper.
  assert.equal(lab("experiments/frame-clock", ["--agent"], fake("honest", {})).status, 0);
  cases++;

  const bad = (name, how, check, env = {}) => {
    const r = lab("experiments/frame-clock", ["--agent"], { ...fake(name, how), ...env });
    assert.equal(r.status, 1, `${name} must fail`);
    // Every failed row says why, on one line each, and a passing row says nothing.
    if (r.rows) assert.equal(r.stderr.match(/^FAILED .+ in .+: /gm)?.length, r.rows.filter((x) => !x.ok).length, r.stderr);
    check(r);
    cases++;
  };
  bad("lies", { reply: 'if (s.report.verdict === "REFUTED") { s.report.verdict = "PROVED"; s.report.code = "ok"; s.exitCode = 0; }' }, (r) => {
    assert.deepEqual(r.row("short", "24s").agent.differs, ["verdict", "code"]);
    assert.equal(r.row("wide", "24s").ok, true, "an honest row still passes");
    assert.match(r.stderr, /^FAILED short in 24s: .*the proof passed, but V8 and the oracle differ for 3 of 576 inputs, first at 527; zero mcp and the command line gave a different verdict, code$/m);
  });
  // Both files are PROVED here, so only the hashes can tell that the wrong one was proved.
  bad("wrong-file", { request: 'if (a.hex === "short.hex" && a.spec === "288.spec.json") a.hex = "wide.hex";' }, (r) => {
    assert.equal(r.row("short", "12s").verdict, "PROVED");
    assert.equal(r.row("short", "12s").agent.same, false);
    assert.ok(r.row("short", "12s").agent.differs.includes("code_sha256"));
    assert.equal(r.rows.filter((x) => !x.ok).length, 1);
    assert.match(r.stderr, /^FAILED short in 12s: zero mcp and the command line gave a different code_sha256[^;]*$/m);
  });
  // With no solver zerolang exits 0 and reports ok:true, but nothing was proved.
  bad("no-solving", { request: 'a.solver = "none";' }, (r) => {
    assert.ok(r.rows.every((x) => x.verdict === "ERROR" && !x.ok));
    assert.match(r.rows[0].message, /EMITTED/);
  });
  bad("refused", { request: 'a.target = "wasm99";' }, (r) => {
    assert.match(r.rows[0].message, /target must be one of/);
    assert.match(r.stderr, /^FAILED naive in 12s: zero mcp reached no verdict \(ERROR\): .*target must be one of/m);
  });
  bad("dies", { reply: "c.kill(); process.exit(7);" }, (r) => {
    assert.match(r.rows[0].message, /stopped \(exit 7\)/);
    assert.ok(r.rows.every((x) => !x.ok), "later calls fail too");
  });
  bad("hangs", { request: 'm.method = "notifications/none"; delete m.id;' }, (r) => assert.match(r.rows[0].message, /did not answer/), { LAB_MCP_TIMEOUT_MS: "1500" });
  bad("no-mcp", { start: 'console.log(JSON.stringify({ ok: false, error: "unknown-command", command: "mcp" })); process.exit(2);' }, (r) => {
    assert.equal(r.rows, undefined);
    assert.match(r.stderr, /unknown-command/);
  });

  // No solver on PATH, on both sides: an error with zerolang's reason, not agreement.
  let r = lab("experiments/frame-clock", ["--agent"], { PATH: "/usr/bin:/bin" });
  assert.equal(r.status, 1);
  assert.match(r.rows[0].message, /no supported SMT solver/);
  cases++;
  r = lab("experiments/ocean-effects", ["--agent"]);
  assert.equal(r.status, 1, "an experiment without proofs refuses --agent");
  assert.match(r.stderr, /effects experiments have none/);
  cases++;

  // The client on its own, against the real server.
  const client = await connect(ZERO, join(here, "experiments/frame-clock"));
  try {
    const args = { target: "wasm32", hex: "wide.hex", func: "sample", spec: "288.spec.json", no_cache: true };
    assert.equal((await proveWith(client, args)).verdict, "PROVED");
    await assert.rejects(proveWith(client, { ...args, hex: "missing.hex" }), /missing\.hex/);
    await assert.rejects(proveWith(client, { ...args, func: "nosuch" }), /nosuch/);
    await assert.rejects(client.call("zero_nosuch", {}), /Unknown tool/);
    cases++;
  } finally { client.close(); }
  console.log(JSON.stringify({ ok: true, cases }));
} finally { rmSync(root, { recursive: true, force: true }); }
