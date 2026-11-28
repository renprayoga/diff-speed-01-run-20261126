# Diff Speed — faster drop-in for makefun-diff 1.0.0

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/renprayoga/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/renprayoga/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: `solve.js` answers every case with
byte-identical patches, but without the reference's per-step object
allocations. `main.ts` is the program the harness runs (`node /bot/main.ts`,
Node 22); it reads every case from `/input/cases.json`, answers each one
alone with `run()`, and writes `/output/answers.json`.

## How it is faster

The reference runs Myers's search while allocating one linked-list node per
step and per path, so the garbage collector does most of the work. This entry
keeps the exact same search — the same diagonals, the same deletion-wins
tie-break, the same snake following, the same first path to reach both ends —
but changes what the search runs on and what it stores:

1. **Lines are interned to integer ids** (one `Map`, one pass over the middle
   region only). Comparing two lines is then one integer compare, and the
   repeated lines the cases are full of (blank lines, closing braces,
   boilerplate — about one line in four) intern once.
2. **V arrays are `Int32Array`s**, one per edit distance `d`, holding the
   furthest old-lines-consumed count per diagonal (`-1` for no path). No
   object is allocated per step or per path, so the search is a tight loop
   over typed arrays.
3. **The script is recovered by walking those V arrays backwards** from the
   first `(d, k)` that reaches both ends, replaying the same tie-break the
   forward search used — so the recovered script is the forward search's own
   first path.
4. **The common prefix and suffix are trimmed on the raw line strings**
   before interning**, so the search only ever sees the lines that can
   change. The patch writer is the reference's own hunk rule: 3 kept lines
   of context, runs at most 6 kept lines apart share a hunk, deletions
   before insertions, `%` after a line with no trailing newline.

Nothing is cached between cases: every call rebuilds its tables from its own
two texts, and the result is deterministic, so two runs agree byte for byte.

## Files

- `solve.js` — the entry: `run({ old, new })` returns makefun-diff's patch
  as one string. Dependency-free ES module.
- `main.ts` — the harness driver (reads cases, writes answers).
- `package.json` — `{"type": "module"}`.

## Entry

Built for the [make.fun bounty](https://make.fun/bounty/diff-speed-01-run-20261126):
a faster drop-in for makefun-diff 1.0.0 that answers exactly as it does on
every case.
