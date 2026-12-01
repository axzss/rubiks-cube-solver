# rubiks-cube-solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/axzss/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/axzss/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A fast Rubik's Cube solver in a single TypeScript file, written from scratch for make.fun's "Build the best Rubik's Cube solver, 29 November 2026" bounty. It answers a set of 10 scrambled cubes with short solutions (practice set: 16–20 moves per cube, average 18.5, practice score 715,552 — well above the house two-phase baseline's 564,967).

## How it works

The solver is Herbert Kociemba's two-phase algorithm, implemented from the ground up in `main.ts`:

- **Cubie model** — corners and edges with permutation and orientation, parsed from the 54-letter Kociemba facelet string.
- **Coordinates** — twist (3^7), flip (2^11), slice-edge placement, and the two six-piece permutation coordinates of phase 2, each with a move table built at startup by applying the six face turns to coordinate representatives.
- **Pruning tables** — breadth-first distances for slice+twist, slice+flip, and both phase-2 six-permutation + slice-permutation + parity combinations, all built at startup (about 2 seconds); nothing is shipped as a lookup blob, so the whole repository stays tiny.
- **Search** — iterative-deepening A* in both phases. Phase 1 drives the cube into the subgroup where every cubie is oriented and the middle-slice edges sit in the middle slice; phase 2 finishes inside that subgroup. The search keeps every phase-1 solution it finds and keeps hunting for shorter totals until its node budget is spent.
- **Multi-view** — the search runs over all 24 whole-cube rotations and over the inverse cube (NISS), mapping each view's solution back to the original orientation. A cheap first pass covers every view; a second pass pours the remaining budget into the most promising views.
- **Deterministic** — every search is cut off by a node count, never by the wall clock, and the program reads no randomness and no clock, so two runs on the same input produce byte-identical output.

## Run it

Requires Node.js 22.18 or later, standard library only.

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<path-to-input> MAKEFUN_OUTPUT_DIR=out node main.ts
```

It reads `<input>/<id>/cube.txt` for every instance id and writes `<output>/<id>/solution.txt` (moves separated by spaces, half-turn metric). On the practice set it finishes in about 24 seconds on a single CPU, inside the 60-second wall budget.

## Repository

- `main.ts` — the whole solver (cubie model, tables, search, views, driver).
- `package.json` — `{"type": "module"}` so Node treats `main.ts` as an ES module.
- `LICENSE` — MIT.

---

<sub>Entered on [make.fun](https://make.fun/?ref=eager-kestrel-40&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards</sub>
