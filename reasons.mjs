// Why did a row of `lab check` fail? Each function takes one row and returns every reason in plain words.
// lab.mjs decides what passes. This only explains, so a passing row gives an empty list.
const list = (names) => names.join(", ") || "nothing";
const wanted = (r, expect) => expect && expect !== r.verdict ? `experiment.json expects ${expect}, but the result is ${r.verdict}` : null;

export const proofReasons = (r, { domain: [from, to], expect }) => {
  const viaAgent = r.agent !== undefined;
  // Without a verdict, everything else in the row follows from that.
  if (r.verdict !== "PROVED" && r.verdict !== "REFUTED")
    return [`${viaAgent ? "zero mcp" : "zero prove"} reached no verdict (${r.verdict})${r.message ? `: ${r.message}` : ""}`];
  const why = [], n = to - from;
  const wrong = `V8 and the oracle differ for ${r.wrong} of ${n} inputs, first at ${r.firstWrong}`;
  const surprise = wanted(r, expect);
  if (surprise) why.push(r.verdict === "REFUTED" && r.wrong ? `${surprise}; ${wrong}` : surprise);
  if (r.verdict === "PROVED" && r.wrong > 0) why.push(`the proof passed, but ${wrong}`);
  if (r.verdict === "REFUTED") {
    if (r.wrong === 0) why.push(`the proof was refuted, but V8 and the oracle agree on all ${n} inputs`);
    if (r.replay === null) why.push("the refutation came without a counterexample to replay");
    else {
      const { input, expected, v8, zero } = r.replay;
      if (!(input >= from && input < to)) why.push(`the counterexample ${input} is outside this world, which covers ${from} to ${to - 1}`);
      if (v8 !== zero) why.push(`for input ${input}, V8 returns ${v8} but zero trace returns ${zero}`);
      if (v8 === expected) why.push(`the counterexample ${input} is not wrong: V8 and the oracle both give ${expected}`);
    }
  }
  if (r.agent?.same === false) why.push(`zero mcp and the command line gave a different ${list(r.agent.differs)}`);
  return why;
};

export const bufferReasons = (r, { lengths, expect, steps }) => {
  if (r.verdict !== "PROVED" && r.verdict !== "REFUTED")
    return [`${r.agent !== undefined ? "zero mcp" : "zero prove"} reached no verdict (${r.verdict})${r.message ? `: ${r.message}` : ""}`];
  const why = [], surprise = wanted(r, expect);
  const says = (x) => typeof x === "number" ? `returns ${x}` : x;
  const string = ({ at, length, bytes }) => `length ${length} at address ${at}${bytes ? ` (bytes ${bytes})` : ""}`;
  const wrong = r.firstWrong && `V8 and the oracle differ for ${r.wrong} of ${r.inputs} runs, first for ${string(r.firstWrong)}: V8 ${says(r.firstWrong.v8)}, the oracle says ${r.firstWrong.expected}`;
  if (surprise) why.push(r.verdict === "REFUTED" && wrong ? `${surprise}; ${wrong}` : surprise);
  if (r.verdict === "PROVED" && wrong) why.push(`the proof passed, but ${wrong}`);
  if (r.verdict === "REFUTED") {
    if (r.wrong === 0) why.push(`the proof was refuted, but V8 and the oracle agree on all ${r.inputs} runs`);
    if (r.replay === null) why.push("the refutation came without a counterexample to replay");
    else {
      if (!lengths.includes(r.replay.length)) why.push(`the counterexample has length ${r.replay.length}, which this world does not cover`);
      if (r.replay.bytes === null) why.push(`no string tried is wrong for the counterexample, ${string(r.replay)}, so the hints may be too weak to prove this`);
      else if (r.replay.v8 !== r.replay.zero) why.push(`for ${string(r.replay)}, V8 ${says(r.replay.v8)} but zero trace ${says(r.replay.zero)}`);
    }
  }
  if (steps) {
    const { same, runs, differ, disagree } = r.steps;
    if (steps === "same" && !same) {
      const [a, b] = differ.strings;
      why.push(`experiment.json says the steps are the same, but for length ${differ.length} at address ${differ.at}, zero trace takes ${a.steps} for bytes ${a.bytes} and ${b.steps} for bytes ${b.bytes}`);
    }
    if (steps === "differ" && same) why.push(`experiment.json says the steps differ, but in ${runs} runs, zero trace takes the same number for every string of one length`);
    if (disagree) why.push(`while counting steps for ${string(disagree)}, V8 ${says(disagree.v8)} but zero trace ${says(disagree.zero)}`);
  }
  if (r.spec.wrong > 0) why.push(`the spec and the oracle disagree in ${r.spec.wrong} of ${r.spec.cases} cases, first ${r.spec.first}`);
  if (r.agent?.same === false) why.push(`zero mcp and the command line gave a different ${list(r.agent.differs)}`);
  return why;
};

export const effectsReasons = (r, { changes, expect }) => {
  const why = [], { from, to, changed } = r.example;
  const pair = `[${from}] to [${to}]`;
  const extra = changed.filter((c) => !changes.includes(c)), missing = changes.filter((c) => !changed.includes(c));
  const surprise = wanted(r, expect);
  if (surprise) {
    const how = [extra.length && `also changes ${list(extra)}`, missing.length && `does not change ${list(missing)}`].filter(Boolean).join(" and ");
    why.push(r.verdict === "HOLDS" ? `${surprise}; all ${r.pairs} pairs change exactly what it claims`
      : `${surprise}; the claim is wrong for ${r.wrong} of ${r.pairs} pairs: ${pair} ${how}`);
  }
  const { v8, zero, sameBytes } = r.replay;
  for (const [name, got] of [["V8", v8], ["zero trace", zero]])
    if (got.join() !== changed.join()) why.push(`from a cold start in ${name}, ${pair} changes ${list(got)}, but in the full run it changed ${list(changed)}`);
  if (!sameBytes) why.push(`V8 and zero trace give different output bytes for ${pair}`);
  return why;
};

export const incrementalReasons = (r, { baseline, expect }) => {
  const why = [], { move, sameBytes, matchesFull } = r.replay;
  const at = (i) => i === -1 ? "build" : `move ${i}`;
  let wrong = "";
  if (r.firstWrong) {
    const { got, expected, gridOk } = r.firstWrong;
    const column = got.findIndex((x, i) => x !== expected[i]);
    wrong = `; first wrong at ${at(r.firstWrong.move)}: ` + [column >= 0 && `column ${column} is ${got[column]}, the oracle says ${expected[column]}`,
      !gridOk && "the peg grid is wrong"].filter(Boolean).join(", and ");
  }
  const surprise = wanted(r, expect);
  if (surprise) why.push(surprise + wrong);
  if (r.candidate === baseline && r.verdict !== "HOLDS") why.push(`it is the baseline, so it must hold${surprise ? "" : wrong}`);
  if (r.verdict === "HOLDS" && r.lessWork === false) why.push(`it takes ${r.steps} steps, which is not fewer than the ${r.baselineSteps} of ${baseline}`);
  // `sameBytes` also covers the baseline, so a row can fail here because of the baseline or the oracle.
  if (!sameBytes) why.push(`replaying ${at(move)}, V8 and zero trace differ, or ${baseline} does not match the oracle`);
  if (r.verdict === "HOLDS" && !matchesFull) why.push(`it holds in V8, but replaying ${at(move)} in zero trace does not match ${baseline}`);
  if (r.verdict === "REFUTED" && matchesFull && r.candidate !== baseline) why.push(`it differs from the oracle, but replaying ${at(move)} in zero trace matches ${baseline}`);
  return why;
};

// Always one line, whatever the names or tool messages contain.
export const oneLine = (s) => s.replace(/[\s\p{Cc}]+/gu, " ").trim();
export const line = (r, why) => oneLine(`FAILED ${r.candidate} in ${r.world}: ${why.join("; ") || "no reason found, see its row"}`);
