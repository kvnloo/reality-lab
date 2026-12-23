# Solutions (spoilers)

Our answers to the open challenges in the main README. Try them yourself first. Each folder is an ordinary experiment:

```sh
ZERO=/path/to/zero node lab.mjs check solutions/longest-short
ZERO=/path/to/zero node lab.mjs check solutions/clock-30-24
```

## Longest world for `short`

527 frames, numbered 0 to 526. `short` is proved for that world. One more frame adds frame 527, where it returns 549
instead of 548. Every longer world that starts at frame 0 also contains frame 527, so none can be correct.

## A third clock, 30 to 24

`quarter`: `f + (f >> 2)`, because 30/24 is 1 + 1/4. It is proved for the 288-frame and 576-frame worlds. `wide-25` is
the 25-to-24 answer reused unchanged, and is first wrong at frame 4.

`test-solutions.mjs` checks that a longer world, a wrong claim, a wrong shift and a wrong oracle all fail.
