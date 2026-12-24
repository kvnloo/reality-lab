// Kind "buffer": does a routine give the right answer for every string of the declared lengths?
// It takes an address and a length in one page of memory, returns one i32, and must not write. The proof covers every string at
// every address. V8 cannot run them all, so it runs each string that has at most one byte different from `fill`, and the world's `also`
// strings, at both ends of memory.
// zerolang's counterexample names an address and a length but no bytes, so the bytes are looked for among those same strings.
export const PAGE = 65536;

const extra = (also, length) => (also ?? []).map((t) => Buffer.from(t, "latin1")).filter((s) => s.length === length);
// Calls visit(bytes) for each string of this length with at most one byte that is not `fill`, then for each one in `also`, until visit returns true.
export const strings = (length, { fill, also }, visit) => {
  const s = Buffer.alloc(length, fill);
  if (visit(s)) return;
  for (let p = 0; p < length; p++) {
    for (let v = 0; v < 256; v++) if (v !== fill) { s[p] = v; if (visit(s)) return; }
    s[p] = fill;
  }
  for (const t of extra(also, length)) if (visit(t)) return;
};
// What lies around the string must not matter. One surrounding looks like the string and one does not.
export const around = (fill) => [fill, fill ^ 255];

// An answer is the returned number, "trapped" or "wrote to memory".
export const v8Runner = (instance, name) => {
  const e = instance.exports;
  let image, mem;
  const reset = (byte) => { image = Buffer.alloc(PAGE, byte); mem = Buffer.from(e.memory.buffer); image.copy(mem); };
  const run = (at, s) => {
    s.copy(image, at); s.copy(mem, at);
    let answer;
    try { answer = e[name](at, s.length) >>> 0; } catch (err) {
      if (!(err instanceof WebAssembly.RuntimeError)) throw err;
      answer = "trapped";
    }
    if (answer !== "trapped" && !mem.equals(image)) answer = "wrote to memory";
    if (!mem.equals(image)) image.copy(mem);
    return answer;
  };
  const clear = (at, length, byte) => { image.fill(byte, at, at + length); mem.fill(byte, at, at + length); };
  return { reset, run, clear };
};

export const sweep = (runner, oracle, { lengths, fill, also }) => {
  let inputs = 0, wrong = 0, firstWrong = null;
  for (const byte of around(fill)) {
    runner.reset(byte);
    for (const length of lengths) for (const at of [0, PAGE - length]) {
      strings(length, { fill, also }, (s) => {
        const expected = oracle(Buffer.from(s)), v8 = runner.run(at, s);
        inputs++;
        if (v8 !== expected) { wrong++; firstWrong ??= { at, length, bytes: s.toString("hex"), around: byte, expected, v8 }; }
      });
      runner.clear(at, length, byte);
    }
  }
  return { inputs, wrong, firstWrong };
};

// The solver's address and length, with bytes that give a wrong answer there, or bytes: null if none of the strings do.
export const findBytes = (runner, oracle, { fill, also }, at, length) => {
  let found = null;
  if (at + length <= PAGE) for (const byte of around(fill)) {
    runner.reset(byte);
    strings(length, { fill, also }, (s) => {
      const expected = oracle(Buffer.from(s)), v8 = runner.run(at, s);
      if (v8 !== expected) found = { at, length, bytes: s.toString("hex"), around: byte, expected, v8 };
      return found !== null;
    });
    if (found) break;
  }
  return found ?? { at, length, bytes: null };
};

// The same run in zerolang's interpreter, which also counts steps. Memory goes in as pieces, because one argument may not hold a whole page.
const trace = (zero, wasm, name, { at, length, bytes, around: byte }) => {
  const image = Buffer.alloc(PAGE, byte), piece = 16384;
  Buffer.from(bytes, "hex").copy(image, at);
  const writes = [0, 1, 2, 3].flatMap((i) => ["--mem-write", `${i * piece}:${image.toString("hex", i * piece, (i + 1) * piece)}`]);
  const t = zero(["trace", "--wasm", wasm, "--invoke", name, "--arg", `i32:${at}`, "--arg", `i32:${length}`, ...writes,
    "--max-steps", "1", "--no-memory-events", "--mem-dump", `0:${PAGE}`, "--json"]);
  const answer = t.status === "trapped" ? "trapped" : t.status !== "returned" ? `stopped: ${t.reason ?? t.message}`
    : t.memDumpHex === image.toString("hex") ? Number(t.values[0].hex) : "wrote to memory";
  return { answer, steps: t.steps };
};
export const interpret = (...run) => trace(...run).answer;

// Does the routine take the same number of steps for every string of one length? This is a count over a sample, not a proof: for each
// length, the string that is `fill` everywhere, then with each byte changed once, then with all of them changed, then the ones in `also`.
// All strings of one length sit at the same address. `differ` is the first pair that takes different steps.
export const countSteps = (zero, runner, wasm, name, { lengths, fill, also }) => {
  let runs = 0, differ = null, disagree = null;
  for (const length of lengths) {
    const at = PAGE - length, plain = Buffer.alloc(length, fill), other = fill ^ 255;
    const changed = [...plain.keys()].map((i) => { const s = Buffer.from(plain); s[i] = other; return s; });
    let first = null;
    runner.reset(fill);
    for (const s of [plain, ...changed, ...(length > 1 ? [Buffer.alloc(length, other)] : []), ...extra(also, length)]) {
      const bytes = s.toString("hex"), v8 = runner.run(at, s), { answer, steps } = trace(zero, wasm, name, { at, length, bytes, around: fill });
      runs++;
      if (answer !== v8) disagree ??= { at, length, bytes, v8, zero: answer };
      first ??= { bytes, steps };
      if (steps !== first.steps) differ ??= { at, length, strings: [first, { bytes, steps }] };
    }
  }
  return { same: differ === null, runs, differ, disagree };
};

// V8 uses the oracle and the solver uses the spec, so this checks that the two ask for the same thing. For each string, `zero spec-eval`
// must accept the oracle's answer and refuse another one. The strings are `fill` everywhere at both ends of memory, then with each
// byte changed once, then with every value of the last byte, then the ones in `also`.
export const specCases = (spec, oracle, { lengths, fill, also }) => {
  const [p, n] = spec.params, [r] = spec.returns, cases = [];
  const add = (at, s) => {
    const right = oracle(Buffer.from(s));
    for (const answer of [right, right === 0 ? 1 : 0]) cases.push({ accept: answer === right,
      name: `answer ${answer} for length ${s.length} at address ${at}${s.length ? ` (bytes ${s.toString("hex")})` : ""}`,
      inputs: { [`${p.name}_hex`]: s.toString("hex"), [`${p.name}_base`]: at, [n.name]: s.length }, expected: { [r.name]: answer } });
  };
  for (const length of lengths) {
    const s = Buffer.alloc(length, fill);
    add(0, s);
    add(PAGE - length, s);
    for (let i = 0; i < length - 1; i++) { s[i] = fill ^ 255; add(PAGE - length, s); s[i] = fill; }
    for (let v = 0; length > 0 && v < 256; v++) if (v !== fill) { s[length - 1] = v; add(PAGE - length, s); }
    for (const t of extra(also, length)) add(PAGE - length, t);
  }
  return cases;
};
export const goodSpec = (s) => s?.params?.length === 2 && s.params[0].kind === "ptr" && s.params[1].kind === "int" && s.returns?.length === 1;
