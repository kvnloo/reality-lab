// A small MCP client for `zero mcp`: newline-delimited JSON-RPC over stdio, one call at a time.
// Anything that is not a clean reply is thrown, so a caller cannot mistake it for a verdict.
import { spawn } from "node:child_process";

export const connect = async (zero, cwd, timeoutMs = 330_000) => {
  const child = spawn(zero, ["mcp"], { cwd, stdio: ["pipe", "pipe", "pipe"] });
  const waiting = new Map();
  let buffer = "", stderr = "", dead = null, nextId = 1;
  const die = (why) => {
    dead ??= new Error(why);
    for (const w of waiting.values()) w.reject(dead);
    waiting.clear();
  };
  child.on("error", (e) => die(`cannot start zero mcp: ${e.message}`));
  child.on("close", (code, signal) => die(`zero mcp stopped (${signal ?? `exit ${code}`}) ${(stderr || buffer).trim()}`.trim()));
  child.stdin.on("error", () => {}); // the close handler reports it
  child.stderr.setEncoding("utf8").on("data", (d) => { stderr = (stderr + d).slice(-2000); });
  child.stdout.setEncoding("utf8").on("data", (d) => {
    buffer += d;
    for (let i; (i = buffer.indexOf("\n")) >= 0;) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      let m;
      // Keep a non-protocol line: a zero without `mcp` prints its error this way and then exits.
      try { m = JSON.parse(line); } catch { die(`zero mcp sent a line that is not JSON: ${line.slice(0, 200)}`); return; }
      if (m?.jsonrpc !== "2.0") { stderr += line; continue; }
      const w = waiting.get(m.id);
      if (!w) { if (m.error) die(`zero mcp error: ${m.error.message}`); continue; }
      waiting.delete(m.id);
      if (m.error) w.reject(new Error(`zero mcp error ${m.error.code}: ${m.error.message}`));
      else w.resolve(m.result);
    }
  });
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  const request = (method, params) => new Promise((resolve, reject) => {
    if (dead) { reject(dead); return; }
    const id = nextId++;
    const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`zero mcp did not answer ${method} in ${timeoutMs} ms`)); }, timeoutMs);
    const end = (f) => (v) => { clearTimeout(timer); f(v); };
    waiting.set(id, { resolve: end(resolve), reject: end(reject) });
    send({ id, method, params });
  });
  const close = () => { child.stdin.end(); child.kill(); };
  try {
    const hello = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "reality-lab", version: "0" } });
    send({ method: "notifications/initialized" });
    const { tools } = await request("tools/list", {});
    return { server: hello.serverInfo, protocol: hello.protocolVersion, tools: tools.map((t) => t.name), close,
      call: (name, args) => request("tools/call", { name, arguments: args }) };
  } catch (e) { close(); throw e; }
};

// `isError` is true for every non-zero exit, and REFUTED exits 1. So the verdict comes from the report,
// and it counts only when the exit code agrees with it. Everything else is an error with a reason.
export const proveWith = async (client, args) => {
  const r = (await client.call("zero_prove", args))?.structuredContent;
  const p = r?.report;
  if (p?.verdict === "PROVED" && r.exitCode === 0) return p;
  if (p?.verdict === "REFUTED" && r.exitCode === 1) return p;
  const why = p?.message ?? r?.stderr ?? (p?.verdict ? `verdict ${p.verdict} with exit ${r.exitCode}` : "no report");
  throw new Error(`zero_prove: ${r?.timedOut ? "timed out, " : ""}${r?.truncated ? "truncated, " : ""}${why}`);
};
