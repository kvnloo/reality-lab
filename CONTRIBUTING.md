# Contributing to Reality Lab

Reality Lab is built so anyone can fork an experiment, improve or break it, and have the result checked automatically.
A counterexample or a harder world that breaks an existing candidate is as valuable as a better candidate.

## Ways to contribute

1. **Fork and improve (or break) an experiment.**
   ```sh
   export ZERO=/path/to/zero
   node lab.mjs fork experiments/frame-clock ../my-clock
   cd ../my-clock
   # edit a candidate, add a new one in experiment.json, or add a world
   node lab.mjs record .
   ```
   Share the folder or open a pull request with your changes. Anyone else can verify it with:
   ```sh
   node lab.mjs replay path/to/my-clock
   ```
2. **Solve an open challenge.** See the open challenges in `README.md`. Keep challenge solutions separate from the
   original experiment folder when you want the challenge to stay open, or propose a new candidate if the experiment
   invites direct competition (for example, beating `grouped`'s step count in `experiments/peg-world`).
3. **Add a new experiment.** Put it in its own folder under `experiments/<name>/` with `experiment.json`
   (`"schema": "reality-lab-experiment-v0"`). The engine supports three kinds:
   - **Function proofs** (omit `"kind"`): `i32 -> i32` WebAssembly exports proved with `zero prove`, checked exhaustively
     in V8 against an independent `oracle.mjs`, and replayed on counterexamples in V8 and `zero trace`.
   - **Effects** (`"kind": "effects"`): claims about which declared memory output ranges change between two calls,
     swept in V8 and replayed cold byte-for-byte in V8 and `zero trace`.
   - **Incremental** (`"kind": "incremental"`): stateful updates checked move-by-move against a full-recompute baseline
     and `oracle.mjs`, replayed cold in V8 and `zero trace`, requiring strictly fewer WebAssembly steps for candidates
     marked `"incremental": true`.

   When you add an experiment or test script, add it to `.github/workflows/ci.yml` as well (`test-clone.mjs` checks that
   every experiment, solution and `test-*.mjs` file is wired into CI).

## Rules

- **Hand-authored WebAssembly bytes only.** Every `.hex` file must be authored directly as commented hex bytes, matching
  zerolang's convention. Do not check in output compiled from Rust, C, WAT or another compiler.
- **Never weaken a check to get a pass.** Do not loosen a spec, drop a failing world or skip replay. If your change
  intentionally alters a verdict, update `expect` in `experiment.json` and explain why.
- **Every new engine check needs a failing test.** Any change to `lab.mjs`, `mcp.mjs` or `share.mjs` must come with a
  test case that fails when the check is tripped or removed.
- **Keep experiments self-contained.** No symlinks, no files outside the experiment folder, no absolute paths, and do not
  commit `.lab/` caches, `result.json` or `fork.json`.
- **Keep third-party licenses and attribution.** If an experiment includes an upstream file (as
  `experiments/ocean-effects/ocean.hex` does), keep its `LICENSE` and `SOURCE.md` in that folder and note any edits.

## Running untrusted forks

**Only run experiments and forks you trust.** `oracle.mjs` is ordinary JavaScript and runs with your Node permissions.
Read `oracle.mjs` before running `lab check` or `lab replay` on someone else's folder, and always run `lab.mjs` from
your own checkout rather than the copy inside an untrusted fork.

## Running all checks locally

Requirements: Node 24, `z3` (and optionally `bitwuzla`), and `zero` 0.17.0 or newer.

```sh
export ZERO=/path/to/zero

# Check every experiment and solution from scratch
node lab.mjs check experiments/frame-clock --fresh
node lab.mjs check experiments/ocean-effects --fresh
node lab.mjs check experiments/peg-world --fresh
node lab.mjs check experiments/pixel-rounding --fresh
node lab.mjs check solutions/longest-short --fresh
node lab.mjs check solutions/clock-30-24 --fresh

# Run the negative-case test suites and fresh-clone verification
node test-solutions.mjs
node test-share.mjs
node test-worlds.mjs
node test-effects.mjs
node test-pixels.mjs
node test-clone.mjs

# Prove through `zero mcp`
node lab.mjs check experiments/frame-clock --agent
node test-agent.mjs
```

## Problems found in zerolang

If an experiment hits a bug in zerolang itself, open an issue here with what happened, a minimal reproduction and the
exact zerolang commit or release you tested.
