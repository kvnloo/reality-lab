# Solutions (spoilers)

Our answers to the open challenges in the main README. Try them yourself first. Each folder is an ordinary experiment:

```sh
ZERO=/path/to/zero node lab.mjs check solutions/longest-short
ZERO=/path/to/zero node lab.mjs check solutions/clock-30-24
```

## Longest world for `short`

527 frames, numbered 0 to 526. `short` is proved for that world. One more frame adds frame 527, where it returns 549
instead of 548. Every longer world that starts at frame 0 also contains frame 527, so none can be correct.

## Smaller code than `wide`

`single`: `f * 68267 >> 16`, in `longest-short` beside `short`. Its code section is 14 bytes; `wide`'s is 16. It is proved
for 288, 527, 528 and 576 frames. `wide` multiplies by 1/24 and adds the frame back; `single` multiplies by 25/24 once, so
it needs no second `local.get` and no `i32.add`. The constant is one byte longer, which leaves two bytes saved.

What we tried below 14 bytes:

- `f + f / 24` with `i32.div_u` is 12 bytes and right on all 576 frames, but zero 0.17.0 cannot prove it: the verdict is
  `UNMODELED` for `i32.div_u`.
- `f * k >> s` with a two-byte constant would be 13 bytes. We ran every such constant with every shift, signed and
  unsigned, and both rotates. None is right for 576 frames; the best, `f * 4267 >> 12`, is first wrong at frame 527.
- Moving the constant into a global shrinks the code section (12 bytes for `single`, 11 for an `f32` multiply) but makes the
  whole module bigger, 62 bytes against 56. Both are `UNMODELED` too, for `global.get` and `f32.convert_i32_u`.

Other forms are untried, so a smaller one may exist.

## A third clock, 30 to 24

`quarter`: `f + (f >> 2)`, because 30/24 is 1 + 1/4. It is proved for the 288-frame and 576-frame worlds. `wide-25` is
the 25-to-24 answer reused unchanged, and is first wrong at frame 4.

`test-solutions.mjs` checks that a longer world, a wrong claim, a wrong shift and a wrong oracle all fail.
