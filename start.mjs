// What `lab check` needs before it can check anything: a zero that runs, a well-formed experiment.json, and every file it names.
// A problem the reader can fix is a Stop, which lab.mjs prints as one plain line. Any other error is an engine bug and keeps its trace.
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export class Stop extends Error {}
export const stop = (message) => { throw new Stop(message); };
const RELEASES = "https://github.com/vercel-labs/zerolang/releases";

// Runs `zero --version` and returns what it prints.
export const findZero = (zero) => {
  const r = spawnSync(zero, ["--version"], { encoding: "utf8" });
  const get = `get zero from ${RELEASES} and set ZERO to its full path`;
  if (r.error?.code === "ENOENT" && existsSync(zero) && !zero.includes("/")) stop(`"${zero}" is in this folder but not on PATH; set ZERO to its full path`);
  if (r.error?.code === "ENOENT" && existsSync(zero)) stop(`"${zero}" exists, but the program or library it needs to start is missing; ${get}`);
  if (r.error?.code === "ENOENT") stop(`zero was not found at "${zero}"; ${get}`);
  if (r.error?.code === "EACCES") stop(`"${zero}" may not be run as a program; if it is zero, run chmod +x on it, otherwise ${get}`);
  if (r.error) stop(`cannot run zero at "${zero}" (${r.error.code ?? r.error.message}); ${get}`);
  const said = r.stdout.trim();
  if (r.status !== 0) stop(`"${zero}" --version failed (${r.signal ?? `exit ${r.status}`})${r.stderr.trim() ? `: ${r.stderr.trim()}` : ""}; ${get}`);
  if (!/^zero \d/.test(said)) stop(`"${zero}" is not zerolang's zero, its --version prints "${said.slice(0, 80)}"; ${get}`);
  return said;
};

export const readNamed = (dir, name) => {
  try { return readFileSync(join(dir, name)); }
  catch (e) {
    if (e.code === "ENOENT") stop(`experiment.json names ${name}, but there is no such file in ${dir}; fix the name or add the file`);
    if (e.code) stop(`cannot read ${name} in ${dir} (${e.code})`);
    throw e;
  }
};

const text = [(v) => typeof v === "string" && v !== "", "a non-empty string"];
const object = [(v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0, "an object with at least one entry"];
const list = [Array.isArray, "a list"];
const pair = [(v) => Array.isArray(v) && v.length === 2 && v.every(Number.isInteger), "a list of two whole numbers"];
const lists = [(v) => Array.isArray(v) && v.every(Array.isArray), "a list of lists"];
const whole = [Number.isInteger, "a whole number"];
const between = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const lengths = [(v) => Array.isArray(v) && v.length > 0 && v.every((n) => between(n, 0, 256)), "a list of at least one whole number from 0 to 256"];
const solver = [(v) => ["z3", "bitwuzla"].includes(v), '"z3" or "bitwuzla"'];
const byte = [(v) => between(v, 0, 255), "a whole number from 0 to 255"];
// The fields each kind reads. `files` are the ones that name a file.
const KINDS = {
  proof: { top: { export: text, oracle: text }, world: { spec: text, domain: pair }, candidate: { hex: text } },
  buffer: { top: { export: text, oracle: text }, world: { spec: text, lengths, fill: byte }, candidate: { hex: text, hints: text } },
  effects: { top: { export: text, hex: text, outputs: object }, world: { t: pair, from: list, to: lists }, candidate: { changes: list } },
  incremental: { top: { oracle: text, baseline: text, layout: object }, world: { pegs: lists, moves: lists }, candidate: { hex: text } },
};
const FILES = ["hex", "hints", "oracle", "spec"];

// Reads experiment.json, and refuses it before anything runs if a field is missing or a file it names cannot be read.
export const loadExperiment = (dir) => {
  let source, exp;
  try { source = readFileSync(join(dir, "experiment.json"), "utf8"); }
  catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") stop(`there is no experiment.json in ${dir}; give the folder of an experiment, such as experiments/frame-clock`);
    if (e.code) stop(`cannot read experiment.json in ${dir} (${e.code})`);
    throw e;
  }
  try { exp = JSON.parse(source); } catch (e) { stop(`experiment.json is not valid JSON: ${e.message}`); }
  if (exp?.schema !== "reality-lab-experiment-v0") stop(`unknown experiment schema: experiment.json needs "schema": "reality-lab-experiment-v0"`);
  if (exp.kind !== undefined && !["buffer", "effects", "incremental"].includes(exp.kind))
    stop(`unknown experiment kind ${JSON.stringify(exp.kind)}: use "buffer", "effects" or "incremental", or leave kind out for proofs`);
  const kind = KINDS[exp.kind ?? "proof"], files = [];
  const need = (where, value, fields) => {
    for (const [name, [good, what]] of Object.entries(fields)) {
      if (!good(value?.[name])) stop(`experiment.json: ${where}${name} must be ${what}, ${value?.[name] === undefined ? "but it is missing" : `not ${JSON.stringify(value[name]).slice(0, 80)}`}`);
      if (FILES.includes(name)) files.push(value[name]);
    }
  };
  need("", exp, { ...kind.top, worlds: object, candidates: object });
  if (exp.solver !== undefined) need("", exp, { solver });
  if (exp.layout) need("layout.", exp.layout, { width: whole, height: whole, grid: pair, output: pair, state: pair });
  if (exp.outputs) need("outputs.", exp.outputs, Object.fromEntries(Object.keys(exp.outputs).map((k) => [k, pair])));
  for (const [name, w] of Object.entries(exp.worlds)) {
    need(`worlds.${name}.`, w, kind.world);
    // Extra strings are written as text, one character for each byte.
    if (w.also !== undefined) need(`worlds.${name}.`, w, { also: [(v) => Array.isArray(v) && v.length > 0 &&
      v.every((t) => typeof t === "string" && /^[\0-\xff]*$/.test(t) && w.lengths?.includes(t.length)), "a list of strings, each with one of the world's lengths and no character above 255"] });
  }
  for (const [name, c] of Object.entries(exp.candidates)) {
    need(`candidates.${name}.`, c, kind.candidate);
    if (exp.kind === "buffer" && c.steps !== undefined) need(`candidates.${name}.`, c, { steps: [(v) => ["same", "differ"].includes(v), '"same" or "differ"'] });
  }
  for (const name of files) readNamed(dir, name);
  return exp;
};

export const loadOracle = async (dir, name) => {
  const file = join(dir, name);
  let oracle;
  try { oracle = (await import(pathToFileURL(file))).default; }
  catch (e) { stop(`${name} cannot be loaded: ${e?.message ?? e}; run node "${file}" to see where`); }
  if (typeof oracle !== "function") stop(`${name} must export a function as its default export`);
  return oracle;
};

// Compiles a packed module and checks that it starts and has the exports the engine calls.
export const loadModule = (name, wasm, exports) => {
  const bytes = readFileSync(wasm);
  let module, instance;
  try { module = new WebAssembly.Module(bytes); } catch (e) { stop(`${name} is not a valid WebAssembly module: ${e.message}`); }
  const imports = WebAssembly.Module.imports(module).map((i) => `${i.module}.${i.name}`);
  if (imports.length) stop(`${name} imports ${imports.join(", ")}, and a module here may not import anything`);
  try { instance = new WebAssembly.Instance(module); } catch (e) { stop(`${name} does not start: ${e.message}`); }
  for (const [what, good] of Object.entries(exports)) {
    if (!good(instance.exports[what])) stop(`${name} must export ${what}; it exports ${Object.keys(instance.exports).join(", ") || "nothing"}`);
  }
  return module;
};
export const isFunction = (x) => typeof x === "function";
export const isMemory = (x) => x instanceof WebAssembly.Memory;
