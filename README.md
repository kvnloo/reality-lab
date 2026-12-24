# Reality Lab

Small executable experiments that anyone can fork, break or improve.

An experiment is a folder with a question, one or more worlds (assumptions), candidate implementations as
hand-authored WebAssembly hex, and an oracle written separately from the spec. For these, `lab check` does three
things for every candidate in every world:

1. Asks `zero prove` whether the candidate meets the spec.
2. Runs every input in the world through V8 and compares it with the oracle.
3. If the proof fails, replays the solver's counterexample in V8 and in zerolang's interpreter.

It exits 1 if the proof, the exhaustive run and the replay disagree, or if a verdict differs from the one the
experiment expects. The full result is JSON on stdout. Each row that fails also gets one line on stderr that says why:

```
FAILED short in 24s: experiment.json expects PROVED, but the result is REFUTED; V8 and the oracle differ for 3 of 576 inputs, first at 527
```

If the check cannot start or finish, for example because `zero` is missing or a file name is misspelled, it prints no JSON.
It exits 1 with one line that says what to fix:

```
CANNOT CHECK experiments/frame-clock: zero was not found at "zero"; get zero from https://github.com/vercel-labs/zerolang/releases and set ZERO to its full path
```

A stack trace from the engine is a bug in it, so please open an issue.

## Run it

Needs Node 24, `z3`, and `zero` 0.17.0 or newer from the
[zerolang releases](https://github.com/vercel-labs/zerolang/releases). CI runs everything on Linux with the 0.17.0 release.
On 2026-12-24 everything also passed on Linux with zerolang 0.18.0, compiled from
[its release commit](https://github.com/vercel-labs/zerolang/commit/137dfac2cce86dabb3aa393b169bbac8ea5cd45e) because no
0.18.0 download existed yet. The older experiments were also run on an Apple silicon Mac with 0.17.0.

```sh
ZERO=/path/to/zero node lab.mjs check experiments/frame-clock
```

Results are cached in `.lab/` under a hash of the tool, the runner, the candidate, the spec and the oracle, so an
edit reruns only the cells it affects. Pass `--fresh` to ignore the cache. zerolang's own proof cache is never used.

**Only run experiments you trust.** `oracle.mjs` is ordinary JavaScript and runs with your permissions.

A compiled `zero` occasionally reports a refutation without its counterexample. `lab check` then asks again, up to
three times in all, and shows the count as `asked`. If none arrives, the row fails.

## Run it the way an agent does

`zero mcp` lets a coding agent call zerolang's tools. With `--agent`, every proof goes through that server as well as
the command line, and a row passes only if both give the same verdict for the same code, spec and proof conditions:

```sh
ZERO=/path/to/zero node lab.mjs check experiments/frame-clock --agent
```

`mcp.mjs` is the client. If you write your own, two things are easy to get wrong:

- A refuted proof comes back with `isError: true`, just like a crash. Read `structuredContent.report.verdict`.
- `ok: true` is not always a proof. With `solver: "none"` the verdict is `EMITTED` and nothing was solved.

If the server refuses a call, stops, hangs or gives no verdict, the row is an `ERROR` with the reason, and the check
exits 1. `test-agent.mjs` causes each of those, plus a server that lies and one that proves the wrong file. Replay
still uses the command line, because `zero mcp` has no trace tool; for the same reason, `--agent` refuses effects
and incremental experiments.

## Two clocks

A world is recorded at 25 samples per second and played at 24 frames per second. Which sample belongs to each frame?

| Candidate | 12 s world | 24 s world |
| --- | --- | --- |
| `naive`: the frame number | refuted at frame 24 | refuted at frame 24 |
| `short`: `f + (f * 171 >> 12)` | proved | refuted, 3 wrong frames, first at 527 |
| `wide`: `f + (f * 2731 >> 16)` | proved | proved |

`short` is correct until the world gets longer.

## Rounding a pixel

Blending multiplies 8-bit values, then divides by 255 and rounds to nearest. Division is slow, so code often uses shifts
instead. `experiments/pixel-rounding` asks which shortcuts are exact for one product, and which are still exact if you
add four products before rounding once. In every candidate, `t` is the sum plus 128.

| Candidate | One product (0 to 65,025) | Four products (0 to 260,100) |
| --- | --- | --- |
| `one-shift`: `t >> 8` | refuted, first wrong at 383 | refuted |
| `two-shift`: `(t + (t >> 8)) >> 8` | proved | refuted, 1,518 wrong sums, first at 65,663 |
| `three-shift`: `(t + (t >> 8) + (t >> 16)) >> 8` | proved | refuted, 3 wrong sums, first at 130,943 |
| `multiply`: `(t + (t * 257 >> 16)) >> 8` | proved | proved |

`three-shift` is wrong for only 3 of 260,101 sums, each by one level, so random testing can easily miss it.
`test-pixels.mjs` checks that wrong claims, worlds, bytes and oracles all fail.

Coverage does not find it either. Two passing cases, the smallest and largest sums, run every byte of `three-shift`, so
`zero coverage` reports 100%. The proof still refutes the same file at 130,943. `test-coverage.mjs` checks both results
together, and does it again with a branch added, where leaving out one case drops coverage below 100% and fails.
`zero coverage --wasm` arrives in 0.18.0, and the test uses it when `zero` has it. With 0.17.0, the test downloads
zerolang's source at a fixed commit and uses it for coverage only, so it needs git and a network connection.

## Is this a hex digit?

A parser must accept `0-9`, `A-F` and `a-f`, and nothing else. zerolang's catalog has a proved x86-64 routine for a whole
string of them, [`codec/hex_is_valid`](https://github.com/vercel-labs/zerolang/tree/4780f00e/catalog/codec/hex_is_valid%400.0.0).
`experiments/hex-digit` asks about one character in WebAssembly: which ways of checking are exact for every byte, and which
are still exact for every Unicode code point? Setting bit 32 turns `A-F` into `a-f`, so one range check covers both.

| Candidate | Byte (0 to 255) | Code point (0 to 1,114,111) |
| --- | --- | --- |
| `fold-first`: set bit 32, then check both ranges | refuted, 10 wrong, first at 16 | refuted, the same 10 |
| `low-byte`: keep the low 8 bits, then check | proved | refuted, 95,722 wrong, first at 304 |
| `two-checks`: check `0-9`, set bit 32, check `a-f` | proved | proved |

`fold-first` also turns the control characters 16 to 25 into `0-9`. It is right for every byte used in the routine's 11
public test cases, so those bytes alone would not catch it; checking all 256 does. `low-byte` takes `İ` (304) for `0`.
`test-hex.mjs` checks both facts, and that wrong claims, worlds, specs, bytes and oracles all fail.

## What does moving the camera change?

`experiments/ocean-effects` runs zerolang's ocean example unmodified and asks which of its nine outputs change when
only the camera changes, and which when only time changes. Each candidate is a claim: exactly these outputs change.

| Claim | Camera changes | Time advances 1 ms |
| --- | --- | --- |
| `view-only`: the uniforms | holds, 20,000 pairs | refuted |
| `view-and-waves`: the uniforms and six wave outputs | refuted | holds, 10,000 pairs |

So a renderer that only moves the camera needs to upload 64 bytes, not the wave fields.

This kind of experiment (`"kind": "effects"`) has no spec and no proof. `lab check` runs every pair in V8, then
replays one pair per verdict from a cold start in V8 and in zerolang's interpreter, where every output byte must match.
A fresh check takes about two minutes on an Apple silicon Mac. `test-effects.mjs` checks that wrong claims, a changed
module and a wrong interpreter all fail; it takes about three.

## Move one peg

`experiments/peg-world` drops 32 marbles down a 32-by-16 pegboard. Each peg deflects a marble one column left or right.
A world starts with a set of pegs and moves one peg at a time. Each candidate is a hand-authored WebAssembly module that
updates the 32 landing columns after each move; `lab check` compares every move against a full recompute and an
independent oracle, then replays one key move in V8 and in zerolang's interpreter, which also counts WebAssembly steps.

| Candidate | `flat` (one row) | `two-row` (one bounce) | `cascade` (multi-bounce) |
| --- | --- | --- | --- |
| `full` (baseline, all 32 columns) | holds (14,904 steps) | holds (14,904 steps) | holds (14,904 steps) |
| `column`: only old and new columns | holds (941 steps) | refuted at move 0 | refuted at move 0 |
| `cone`: one neighbor each side | holds (1,906 steps) | holds (1,906 steps) | refuted at move 0 |
| `tracked`: per-cell 32-bit hit mask | holds (2,342 steps) | holds (4,650 steps) | holds (6,958 steps) |
| `grouped`: marbles that hit one peg move together | holds (220 steps) | holds (271 steps) | holds (264 steps) |

Candidates marked `"incremental": true` must also execute strictly fewer WebAssembly steps than `full` on the replayed
move (the move that changes the most outputs when a candidate holds). Copying `full` into an incremental candidate fails.
`test-worlds.mjs` checks wrong claims, full-work cheats, stale hit masks, broken oracles, bad worlds and a wrong
interpreter. It also compares `grouped` with the oracle on 1,000 random boards.

`grouped` is not cheaper on every possible move. When no marble hits the old or new cell, `tracked` stops after 31 steps
and `grouped` still takes over 100. On very crowded boards it can lose other moves too: we saw 1,195 against 1,188 with
500 pegs. Its `build` also indexes every peg, and the table counts only moves.

## Is this whole string hex?

`experiments/hex-string` checks a string instead of one number. A string passes if its length is even and it holds only
`0-9`, `A-F` and `a-f`, the same rule as zerolang's x86-64
[`codec/hex_is_valid`](https://github.com/vercel-labs/zerolang/tree/4780f00e/catalog/codec/hex_is_valid%400.0.0).
Each candidate gets an address and a length in one page of WebAssembly memory.

| Candidate | Even lengths up to 16 | Any length up to 16 |
| --- | --- | --- |
| `one-by-one`: refuse an odd length, then read each byte | proved | proved |
| `two-by-two`: read two bytes at a time | proved | refuted, reads one byte past an odd string |
| `stops-early`: never looks at the last byte | refuted, accepts `30 00` | refuted |

`two-by-two` still gives the right answer nearly everywhere. It fails only when an odd string ends at the last byte of
memory, where the extra read traps.

This kind of experiment (`"kind": "buffer"`) proves a candidate for every string of up to 16 bytes at every address where
it fits. The loop needs help: each candidate has a `.hints.json` file that says what is true each time round. Wrong hints
cannot make a wrong candidate pass, but weak ones can make a right candidate fail.

V8 cannot run every string, so `lab check` runs each one with at most one byte different from `fill`, at both ends of
memory, and compares it with the oracle. zerolang's counterexample names an address and a length but not the bytes, so
`lab check` looks for bytes that fail there and replays them in V8 and in zerolang's interpreter. It also asks
`zero spec-eval` whether the spec accepts the oracle's answers and refuses the opposite ones, on a sample of those strings.
`test-buffer.mjs` checks that wrong claims, candidates, hints, specs, oracles and interpreters all fail.

## Does this path go up a folder?

A program that joins a path from a stranger to a folder of its own must notice a `..` segment. zerolang's catalog has an x86-64
routine for it, [`path/has_dotdot`](https://github.com/vercel-labs/zerolang/tree/2f06b73c/catalog/path/has_dotdot%400.0.0).
`experiments/dotdot-path` follows its written rule in WebAssembly: `..` counts only as a whole segment, so `a/../b` has one and
`a/..b` does not.

| Candidate | Paths up to 2 bytes | Paths up to 16 bytes |
| --- | --- | --- |
| `last-four`: compare the last four bytes read with `/../`, as if a slash came before and after the path | proved | proved |
| `any-two-dots`: any two dots in a row | proved | refuted, `...` is a file name |
| `between-slashes`: look for `/../` only | refuted, misses `..` | refuted, also misses `../a` and `a/..` |

A path like `a/../b` has several unusual bytes, so the world lists some under `also`, and `lab check` runs those too. The
experiment also sets `"solver": "bitwuzla"`. With `last-four`, zerolang's own choice of solver gave no verdict in 60 seconds, and
Bitwuzla alone takes less than one. `test-dotdot.mjs` checks both settings, and that wrong claims, candidates and oracles fail.

A proof is only as good as its spec. `weak.spec.json`, in the same folder, asks only that the answer is 0 or 1, and 0 for an empty
path. That is true, but it leaves out the rule about `..`, and zerolang then proves both wrong candidates for paths up to 16 bytes:

| Candidate | `16.spec.json`, the whole rule | `weak.spec.json` | `lab check` with the weak spec |
| --- | --- | --- | --- |
| `last-four` | proved | proved | fails |
| `any-two-dots` | refuted | proved | fails |
| `between-slashes` | refuted | proved | fails |

`lab check` fails all three because, for a sample of strings, it asks the spec about the oracle's answer and its opposite, and
this spec accepts both. So a weak spec can be caught even when the candidate is right, but a gap that no sampled string shows
would be missed. To see it, fork the experiment and change `16.spec.json` to `weak.spec.json` in `experiment.json`.

## Does the time give the answer away?

If a check stops at the first byte that is not zero, its running time says where that byte is. That matters when the string is a
secret. zerolang's catalog has an x86-64 routine that avoids it,
[`crypto/ct_is_zero`](https://github.com/vercel-labs/zerolang/tree/e3f78cc1/catalog/crypto/ct_is_zero%400.0.0).
`experiments/zero-string` asks the same question in WebAssembly, for strings of up to 16 bytes. All three candidates give the right
answer, and the proof of the answer cannot tell them apart:

| Candidate | Right answer | Same steps for every string of one length tried | zerolang's constant-time check |
| --- | --- | --- | --- |
| `stops-at-first`: return at the first byte that is not zero | proved | no | refused, branches on the string |
| `or-all`: combine every byte, then look once | proved | yes | passes |
| `branch-each`: an `if` for each byte, equally long both ways | proved | yes | refused, branches on the string |

**Equal steps are not a proof of constant time.** A candidate can claim `"steps": "same"` or `"steps": "differ"`, and `lab check`
counts WebAssembly steps in zerolang's interpreter for a sample of strings of each length. When they differ, it names two strings
of one length and the steps for each. That finds a leak, but it cannot rule one out: `branch-each` takes equal steps, and a processor
can still run the two sides of a branch at different speeds. zerolang has a stricter check that follows the secret through the code:

```sh
cd experiments/zero-string
zero pack --file or-all.hex --out /tmp/or-all.wasm
zero --experimental=prove prove --target wasm32 --wasm /tmp/or-all.wasm --func is_zero --spec secret.spec.json --mode side-channel
```

`secret.spec.json` is `16.spec.json` with the string and the answer marked secret. This check accepts only some shapes of loop, and says
`unbounded-loop` for the others. It also covers the WebAssembly only, not the machine code an engine makes from it. `test-zero.mjs` checks every cell of the table, and that wrong claims and a wrong interpreter fail.

## Fork it

```sh
export ZERO=/path/to/zero
node lab.mjs fork experiments/frame-clock ../my-clock
cd ../my-clock
# change a candidate, add one to experiment.json, or change a world
node lab.mjs record .
```

The fork is a folder that needs nothing else from this repository. `record` checks a clean copy of it and writes
`result.json`: the verdicts, the hash of every file, the tools used, and which files changed since the fork. It writes
nothing if the check fails, so if your change alters a verdict on purpose, update `expect` too. A counterexample to an
existing candidate is as useful as a better candidate.

Send someone the folder. They check it with their own copy of the engine:

```sh
node lab.mjs replay path/to/my-clock
```

`replay` runs everything again and exits 1 if any verdict or count differs. If a file changed after recording, it says
which and runs nothing. A different `zero`, solver, Node or platform is listed but is not a failure. Markdown files are
not part of the result, so notes can change.

A matching replay means the result is reproducible, not that the experiment is safe or honest: whoever wrote the fork
also wrote its oracle. Read `oracle.mjs` before you replay a stranger's fork, and don't run the engine files inside it.

## Try the newest zerolang

`compare.mjs` runs the experiments with your `ZERO` and with another zerolang, and lists every verdict, count or step that
differs:

```sh
ZERO=/path/to/zero node compare.mjs main
ZERO=/path/to/zero node compare.mjs <commit> experiments/peg-world
```

A commit or branch is fetched from GitHub and run from source, so this needs git and a network connection, and it runs
that commit's code on your machine. A path to another `zero` works too. It exits 0 if nothing differs, 1 if something
does, and 2 if the comparison could not be made, for example because an experiment already fails with your `ZERO`. A
different counterexample is not listed, because a solver may pick another one. A step count can differ while every check
still passes, so `lab check` alone would not show it.

Open challenges:

- Find the longest world in which `short` is still correct, and prove it.
- Write a correct candidate with a smaller code section than `wide`.
- Add a third clock: 30 samples per second played at 24 frames per second.
- Beat `grouped`'s step counts in `experiments/peg-world`.
- Write a candidate that is proved for four products in `experiments/pixel-rounding` with a smaller code section than
  `multiply` (25 bytes). [Start here](https://github.com/kvnloo/reality-lab/issues/9).
- Write a candidate that is proved for every code point in `experiments/hex-digit` with a smaller code section than
  `two-checks` (30 bytes). To start, fork the experiment, copy `two-checks.hex`, and look at what the `if` costs.
- Write a candidate that is proved for paths up to 16 bytes in `experiments/dotdot-path` with a smaller code section than
  `last-four` (75 bytes). To start, fork the experiment, copy `last-four.hex` and its hints, and look at how the end of the path
  is handled. The hints name the byte offset of the loop, so change that if the loop moves.

Our own answers to the first three are in `solutions/`, kept apart so you can try them first.

## Limits

Proof experiments take one `i32` input and return one `i32`. The proof covers the sampling rule, not physical accuracy
or a whole renderer.

A buffer experiment has one read-only string of at most 256 bytes and one page of memory. A mistake that needs two unusual
bytes at once can be refuted by the proof while V8 finds nothing, and the check then fails instead of guessing. List strings that
show such a mistake under `also`.

The ocean and peg-world results are checked on their declared worlds, not proved for all possible inputs. Ocean covers
whole milliseconds of the 10-second loop at 1080 by 1080, from the default camera to each of the other two, and only the
nine declared outputs. Peg-world checks every move in its three sequences and counts WebAssembly steps on one replayed
move per world.

## Contributing and tests

See `CONTRIBUTING.md` for how to fork or add an experiment, the hand-authored WebAssembly rule, and how to run the full
test suite (`test-solutions.mjs`, `test-share.mjs`, `test-worlds.mjs`, `test-effects.mjs`, `test-pixels.mjs`,
`test-hex.mjs`, `test-buffer.mjs`, `test-dotdot.mjs`, `test-zero.mjs`, `test-coverage.mjs`, `test-compare.mjs`, `test-reasons.mjs`, `test-start.mjs`, `test-agent.mjs`, and `test-clone.mjs`). GitHub Actions runs all of them: `ci.mjs` finds them for `.github/workflows/ci.yml`.

## License

Apache License 2.0, in `LICENSE`. `experiments/ocean-effects/ocean.hex` is from zerolang, copyright Vercel, Inc., under
the same license; see the `LICENSE` and `SOURCE.md` in that folder.
