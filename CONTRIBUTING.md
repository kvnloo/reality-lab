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
   (`"schema": "reality-lab-experiment-v0"`). The engine supports four kinds:
   - **Function proofs** (omit `"kind"`): `i32 -> i32` WebAssembly exports proved with `zero prove`, checked exhaustively
     in V8 against an independent `oracle.mjs`, and replayed on counterexamples in V8 and `zero trace`.
   - **Buffer** (`"kind": "buffer"`): `(address, length) -> i32` exports that read a string and write nothing, proved with
     loop hints for every string the spec allows. V8 runs strings with one unusual byte, and any listed under a world's
     `also`, against `oracle.mjs`, and counterexamples are replayed in V8 and `zero trace`. A candidate can also claim
     `"steps": "same"` or `"differ"`: whether `zero trace` counts equal steps for a sample of strings of each length.
   - **Effects** (`"kind": "effects"`): claims about which declared memory output ranges change between two calls,
     swept in V8 and replayed cold byte-for-byte in V8 and `zero trace`.
   - **Incremental** (`"kind": "incremental"`): stateful updates checked move-by-move against a full-recompute baseline
     and `oracle.mjs`, replayed cold in V8 and `zero trace`, requiring strictly fewer WebAssembly steps for candidates
     marked `"incremental": true`.

   If zerolang's own choice of solver gives no verdict, an experiment with proofs can set `"solver"` to `"z3"` or
   `"bitwuzla"`.

   CI finds experiments, solutions and `test-*.mjs` files by itself through `ci.mjs`, so a new one needs no workflow
   edit. `test-clone.mjs` fails if anything git tracks would not be run.

## Rules

- **Hand-authored WebAssembly bytes only.** Every `.hex` file must be authored directly as commented hex bytes, matching
  zerolang's convention. Do not check in output compiled from Rust, C, WAT or another compiler.
- **Never weaken a check to get a pass.** Do not loosen a spec, drop a failing world or skip replay. If your change
  intentionally alters a verdict, update `expect` in `experiment.json` and explain why.
- **Every new engine check needs a failing test.** Any change to `buffer.mjs`, `lab.mjs`, `mcp.mjs`, `share.mjs` or `start.mjs` must come with a
  test case that fails when the check is tripped or removed. If a new check can fail a row, give it a plain reason in
  `reasons.mjs` and a case in `test-reasons.mjs`. If it can stop a check from running, call `stop` with what to fix and add a
  case to `test-start.mjs`.
- **Keep experiments self-contained.** No symlinks, no files outside the experiment folder, no absolute paths, and do not
  commit `.lab/` caches, `result.json` or `fork.json`.
- **Keep third-party licenses and attribution.** If an experiment includes an upstream file (as
  `experiments/ocean-effects/ocean.hex` does), keep its `LICENSE` and `SOURCE.md` in that folder and note any edits.

## Running untrusted forks

**Only run experiments and forks you trust.** `oracle.mjs` is ordinary JavaScript and runs with your Node permissions.
Read `oracle.mjs` before running `lab check` or `lab replay` on someone else's folder, and always run `lab.mjs` from
your own checkout rather than the copy inside an untrusted fork.

## Running all checks locally

Requirements: Node 24, `z3` and `bitwuzla`, and `zero` 0.17.0 or newer. `test-compare.mjs`, and
`test-coverage.mjs` with 0.17.0, also need git and a network connection.

```sh
export ZERO=/path/to/zero

# Everything CI runs: every experiment and solution from scratch, then the test suites
node ci.mjs verify
# Prove through `zero mcp`
node ci.mjs agent

# One experiment
node lab.mjs check experiments/frame-clock --fresh

# What changes with the newest zerolang
node compare.mjs main
```

## Problems found in zerolang

If an experiment hits a bug in zerolang itself, open an issue here with what happened, a minimal reproduction and the
exact zerolang commit or release you tested.
