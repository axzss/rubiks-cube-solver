// Rubik's Cube solver — Kociemba two-phase search, written from scratch for
// make.fun's rubiks-cube-solver-01 bounty. Plain JavaScript in a .ts file
// (Node 22 strips types natively; this file uses erasable syntax only).
// No clock, no randomness: every search is cut off by a node budget, so two
// runs on the same input produce byte-identical output.
//
// Method: the cube is held in cubie form (corner/edge permutation and
// orientation). Phase 1 drives it into the subgroup where all cubies are
// oriented and the four middle-slice edges sit in the middle slice; phase 2
// finishes inside that subgroup. Both phases are IDA* over Kociemba
// coordinates with pruning tables built at startup by breadth-first search.
// The search is repeated over all 24 whole-cube rotations and over the
// inverse cube (NISS), and the shortest solution found within the node
// budget wins.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const FACE_IDX = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };

// ---------------------------------------------------------------- cubie model
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7); edges UR UF UL UB DR DF DL
// DB FR FL BL BR (0..11). A basic turn lists, for each destination position,
// which source cubie moves there, plus the orientation added at that spot.
// These six quarter-turn tables are the standard Kociemba cubie tables.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// A move number is face*3 + power (0 quarter, 1 half, 2 counter-quarter).
// Apply one basic quarter turn to cubie arrays in place (via temporaries).
function applyBasic(cp, co, ep, eo, face) {
  const b = BASIC[face];
  const ncp = new Array(8); const nco = new Array(8);
  const nep = new Array(12); const neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = cp[b.cp[i]]; nco[i] = (co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = ep[b.ep[i]]; neo[i] = (eo[b.ep[i]] + b.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
}
function applyMove(cp, co, ep, eo, m) {
  const face = (m / 3) | 0; const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(cp, co, ep, eo, face);
}

// ------------------------------------------------------- facelets (Kociemba)
// Facelet string: faces U R F D L B, nine facelets each, row by row as seen
// from outside with U up. Corner/edge facelet positions, in the order of
// the cubie lists above, each entry listing the facelet index of the
// cubie's first colour, then the second (and third for corners).
const fl = (face, n) => 9 * FACE_IDX[face] + n - 1;
const CORNER_FL = [
  [fl('U', 9), fl('R', 1), fl('F', 3)], [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)], [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)], [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)], [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FL = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeToFacelets(cp, co, ep, eo) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FL[i][(n + co[i]) % 3]] = CORNER_COL[cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FL[i][(n + eo[i]) % 2]] = EDGE_COL[ep[i]][n];
  return out.join('');
}
function faceletsToCube(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  const seenC = new Set(); const seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FL[i][ori]] !== 'U' && s[CORNER_FL[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c1 = s[CORNER_FL[i][(ori + 1) % 3]]; const c2 = s[CORNER_FL[i][(ori + 2) % 3]];
    const j = CORNER_COL.findIndex((cc) => cc[0] === s[CORNER_FL[i][ori]] && cc[1] === c1 && cc[2] === c2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FL[i][0]]; const b = s[EDGE_FL[i][1]];
    let j = EDGE_COL.findIndex((ec) => ec[0] === a && ec[1] === b); let o = 0;
    if (j < 0) { j = EDGE_COL.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  const c = { cp, co, ep, eo };
  if (cubeToFacelets(cp, co, ep, eo) !== s) return null;
  return c;
}
function invertCube(c) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let p = 0; p < 8; p++) { cp[c.cp[p]] = p; co[c.cp[p]] = (3 - c.co[p]) % 3; }
  for (let p = 0; p < 12; p++) { ep[c.ep[p]] = p; eo[c.ep[p]] = (2 - c.eo[p]) % 2; }
  return { cp, co, ep, eo };
}
function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

// ------------------------------------------------------------------ combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) { s *= (n - i); s /= (i + 1); }
  return s;
}
// Coordinate of a set of pieces (ids lo..hi) inside a permutation array:
// combination rank of their positions times factorial(m) plus the Lehmer
// rank of the order they appear in. `nPos` is how many positions count
// (12 for edges, 8 for corners, or 8 for the phase-2-only edge group).
function permCoord(perm, lo, hi, nPos) {
  const m = hi - lo + 1;
  const pos = []; const seq = [];
  for (let p = 0; p < nPos; p++) {
    const v = perm[p];
    if (v >= lo && v <= hi) { pos.push(p); seq.push(v); }
  }
  let a = 0;
  for (let i = 0; i < m; i++) a += cnk(pos[i], i + 1);
  let b = 0;
  for (let i = 0; i < m; i++) {
    let k = 0;
    for (let j = i + 1; j < m; j++) if (seq[j] < seq[i]) k++;
    b = b * (m - i) + k;
  }
  return a * FACT[m] + b;
}
// Inverse: fill `perm` (length nPos, prefilled with -1) with pieces lo..hi
// at the positions the coordinate names; other slots stay -1.
function permFromCoord(idx, lo, hi, nPos, perm) {
  const m = hi - lo + 1;
  let a = (idx / FACT[m]) | 0; let b = idx % FACT[m];
  // Lehmer decode of b into the piece order.
  const pool = [];
  for (let v = lo; v <= hi; v++) pool.push(v);
  const seq = [];
  for (let i = 0; i < m; i++) {
    const f = FACT[m - 1 - i];
    const k = (b / f) | 0; b %= f;
    seq.push(pool.splice(k, 1)[0]);
  }
  // Combinatorial decode of a into positions (largest first).
  const positions = [];
  let x = m;
  for (let p = nPos - 1; p >= 0 && x > 0; p--) {
    const c = cnk(p, x);
    if (a >= c) { positions.push(p); a -= c; x--; }
  }
  positions.reverse();
  for (let i = 0; i < m; i++) perm[positions[i]] = seq[i];
  return perm;
}
function twistCoord(co) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + co[i];
  return v;
}
function twistFromCoord(idx, co) {
  let parity = 0;
  for (let i = 6; i >= 0; i--) { co[i] = idx % 3; idx = (idx / 3) | 0; parity += co[i]; }
  co[7] = (3 - (parity % 3)) % 3;
  return co;
}
function flipCoord(eo) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + eo[i];
  return v;
}
function flipFromCoord(idx, eo) {
  let parity = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = idx % 2; idx = (idx / 2) | 0; parity += eo[i]; }
  eo[11] = parity % 2;
  return eo;
}
// Complete a partial cubie state (some slots -1) into a full cube by
// filling the missing pieces in increasing order. Orientations are left
// exactly as the caller set them (a coordinate setter defines all of
// them); only the permutation slots are filled. Any completion gives the
// same coordinate transition for the tracked pieces.
function completeCube(cp, co, ep, eo) {
  const usedC = new Set(cp.filter((v) => v >= 0));
  const usedE = new Set(ep.filter((v) => v >= 0));
  let nc = 0; let ne = 0;
  for (let i = 0; i < 8; i++) if (cp[i] < 0) { while (usedC.has(nc)) nc++; cp[i] = nc++; }
  for (let i = 0; i < 12; i++) if (ep[i] < 0) { while (usedE.has(ne)) ne++; ep[i] = ne++; }
}

// Full 18-move cubie tables (built from the six basic turns at startup):
// for move m, position i takes the cubie from MOVE_CP[m*8+i] and adds
// MOVE_CO[m*8+i] to its orientation (edges likewise). One table lookup
// per cubie per move, whatever the power.
const MOVE_CP = new Int8Array(18 * 8);
const MOVE_CO = new Int8Array(18 * 8);
const MOVE_EP = new Int8Array(18 * 12);
const MOVE_EO = new Int8Array(18 * 12);
function buildMoveCubieTables() {
  for (let m = 0; m < 18; m++) {
    const cp = [0, 1, 2, 3, 4, 5, 6, 7]; const co = [0, 0, 0, 0, 0, 0, 0, 0];
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]; const eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    applyMove(cp, co, ep, eo, m);
    for (let i = 0; i < 8; i++) { MOVE_CP[m * 8 + i] = cp[i]; MOVE_CO[m * 8 + i] = co[i]; }
    for (let i = 0; i < 12; i++) { MOVE_EP[m * 12 + i] = ep[i]; MOVE_EO[m * 12 + i] = eo[i]; }
  }
}
// Sizes: twist 3^7, flip 2^11, FRtoBR = C(12,4)*4! (slice edges among the
// edges), corner-six and edge-six = C(8,6)*6! (valid once phase 1 holds).
const N_TWIST = 2187, N_FLIP = 2048, N_FRBR = 11880, N_SLICE = 495;
const N_C6 = 20160, N_E6 = 20160, N_URUL = 1320, N_UBDF = 1320;
// Phase 2 moves: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
// A quarter turn flips corner parity; a half turn does not.
const PARITY_FLIP = new Uint8Array(18);
for (let m = 0; m < 18; m++) PARITY_FLIP[m] = (m % 3 === 1) ? 0 : 1;

const T = {};
// Move tables: T.twist[coord*18+m], T.flip, T.frbr, T.slice (slice only),
// T.c6 / T.e6 (phase-2 moves only; other entries stay 0 and are never read).
function buildMoveTables() {
  T.twist = new Int32Array(N_TWIST * 18);
  T.flip = new Int32Array(N_FLIP * 18);
  T.frbr = new Int32Array(N_FRBR * 18);
  T.slice = new Int32Array(N_SLICE * 18);
  T.c6 = new Int32Array(N_C6 * 18);
  T.e6 = new Int32Array(N_E6 * 18);
  let cp, co, ep, eo;
  const rep = () => {
    cp = [-1, -1, -1, -1, -1, -1, -1, -1]; co = [0, 0, 0, 0, 0, 0, 0, 0];
    ep = [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1]; eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  };
  for (let i = 0; i < N_TWIST; i++) {
    rep(); twistFromCoord(i, co); completeCube(cp, co, ep, eo);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        applyBasic(cp, co, ep, eo, f);
        T.twist[i * 18 + f * 3 + k] = twistCoord(co);
      }
      applyBasic(cp, co, ep, eo, f);
    }
  }
  for (let i = 0; i < N_FLIP; i++) {
    rep(); flipFromCoord(i, eo); completeCube(cp, co, ep, eo);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        applyBasic(cp, co, ep, eo, f);
        T.flip[i * 18 + f * 3 + k] = flipCoord(eo);
      }
      applyBasic(cp, co, ep, eo, f);
    }
  }
  for (let i = 0; i < N_FRBR; i++) {
    rep(); permFromCoord(i, 8, 11, 12, ep); completeCube(cp, co, ep, eo);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        applyBasic(cp, co, ep, eo, f);
        T.frbr[i * 18 + f * 3 + k] = permCoord(ep, 8, 11, 12);
      }
      applyBasic(cp, co, ep, eo, f);
    }
  }
  for (let i = 0; i < N_SLICE; i++) {
    // Slice transition depends only on the slice coordinate, so use any
    // ordering of the slice edges (permutation 0) as the representative.
    rep(); permFromCoord(i * 24, 8, 11, 12, ep); completeCube(cp, co, ep, eo);
    for (let f = 0; f < 6; f++) {
      for (let k = 0; k < 3; k++) {
        applyBasic(cp, co, ep, eo, f);
        T.slice[i * 18 + f * 3 + k] = (permCoord(ep, 8, 11, 12) / 24) | 0;
      }
      applyBasic(cp, co, ep, eo, f);
    }
  }
  // Corner-six / edge-six: representatives live inside the phase-1 subgroup
  // (pieces within the first 8 positions), and only phase-2 moves are used.
  for (let i = 0; i < N_C6; i++) {
    rep(); permFromCoord(i, 0, 5, 8, cp); completeCube(cp, co, ep, eo);
    for (const m of MOVES2) {
      const c2 = cp.slice(); const o2 = co.slice(); const e2 = ep.slice(); const f2 = eo.slice();
      applyMove(c2, o2, e2, f2, m);
      T.c6[i * 18 + m] = permCoord(c2, 0, 5, 8);
    }
  }
  for (let i = 0; i < N_E6; i++) {
    rep(); permFromCoord(i, 0, 5, 8, ep); completeCube(cp, co, ep, eo);
    for (const m of MOVES2) {
      const c2 = cp.slice(); const o2 = co.slice(); const e2 = ep.slice(); const f2 = eo.slice();
      applyMove(c2, o2, e2, f2, m);
      T.e6[i * 18 + m] = permCoord(e2, 0, 5, 8);
    }
  }
}
// Breadth-first distances from `start` over a state space, given the move
// list and a transition function. Queue-based BFS (no full-array rescans).
// Moves are reversible, so distance from the goal equals distance to it.
function bfsDist(size, moves, next, start = 0) {
  const dist = new Uint8Array(size).fill(255);
  dist[start] = 0;
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const d = dist[s] + 1;
    for (const m of moves) {
      const j = next(s, m);
      if (dist[j] === 255) { dist[j] = d; queue[tail++] = j; }
    }
  }
  return dist;
}
function buildPruningTables() {
  const all18 = Array.from({ length: 18 }, (_, m) => m);
  // Phase 1: combined slice+twist and slice+flip distances. The goal state
  // is twist/flip 0 with the slice edges in the middle slice, which in this
  // combination ranking is slice 494, so BFS starts there.
  const GOAL_SLICE = N_SLICE - 1;
  T.pSliceTwist = bfsDist(N_SLICE * N_TWIST, all18, (i, m) => {
    const slice = i % N_SLICE; const twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  }, GOAL_SLICE);
  T.pSliceFlip = bfsDist(N_SLICE * N_FLIP, all18, (i, m) => {
    const slice = i % N_SLICE; const flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  }, GOAL_SLICE);
  // Phase 2: combined six-perm + slice-perm + parity distances.
  // Index: ((coord6 * 24 + slicePerm) * 2 + parity). Phase-2 moves keep the
  // slice edges inside the middle slice, so the FRtoBR coordinate with
  // slice part 494 stays inside 494*24..494*24+23 and its transition
  // depends only on the slice permutation itself.
  const FRBR_SOLVED_SLICE = (N_SLICE - 1) * 24;
  const next2 = (isCorner) => (i, m) => {
    const parity = i % 2; const rest = (i / 2) | 0;
    const slicePerm = rest % 24; const c6 = (rest / 24) | 0;
    const c6n = isCorner ? T.c6[c6 * 18 + m] : T.e6[c6 * 18 + m];
    const spn = T.frbr[(FRBR_SOLVED_SLICE + slicePerm) * 18 + m] % 24;
    return (c6n * 24 + spn) * 2 + (parity ^ PARITY_FLIP[m]);
  };
  T.pC6 = bfsDist(N_C6 * 24 * 2, MOVES2, next2(true));
  T.pE6 = bfsDist(N_E6 * 24 * 2, MOVES2, next2(false));
}
let tablesReady = false;
function initTables() {
  if (tablesReady) return;
  buildMoveCubieTables();
  buildMoveTables();
  buildPruningTables();
  tablesReady = true;
}


// -------------------------------------------------------------------- search
// Move lists after a move of face `last` (6 = none): never the same face
// twice running, and never the opposite face right after its partner in
// the reverse order (U then D is allowed, D then U is not — the two orders
// describe the same sequences, so one of them is dropped).
function facesAfter(last) {
  const out = [];
  for (let f = 0; f < 6; f++) {
    if (f === last) continue;
    if (last < 6 && last >= 3 && f === last - 3) continue;
    out.push(f);
  }
  return out;
}
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (const f of facesAfter(last)) for (let p = 0; p < 3; p++) out.push(f * 3 + p);
  return out;
});
const NEXT2 = Array.from({ length: 7 }, (_, last) =>
  MOVES2.filter((m) => { const f = (m / 3) | 0; return f !== last && !(last < 6 && last >= 3 && f === last - 3); }));
const INV_MOVE = new Uint8Array(18);
for (let m = 0; m < 18; m++) INV_MOVE[m] = (m % 3 === 1) ? m : ((m / 3) | 0) * 3 + (2 - (m % 3));

// Scratch buffers for in-place cubie moves (shared: a move is fully
// applied before any recursion, so one set of buffers is enough).
const _cp = new Array(8); const _co = new Array(8);
const _ep = new Array(12); const _eo = new Array(12);
function doMove(cp, co, ep, eo, m) {
  const o8 = m * 8; const o12 = m * 12;
  for (let i = 0; i < 8; i++) { _cp[i] = cp[MOVE_CP[o8 + i]]; _co[i] = (co[MOVE_CP[o8 + i]] + MOVE_CO[o8 + i]) % 3; }
  for (let i = 0; i < 12; i++) { _ep[i] = ep[MOVE_EP[o12 + i]]; _eo[i] = (eo[MOVE_EP[o12 + i]] + MOVE_EO[o12 + i]) % 2; }
  for (let i = 0; i < 8; i++) { cp[i] = _cp[i]; co[i] = _co[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = _ep[i]; eo[i] = _eo[i]; }
}
function cornerParity(cp) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
}

// Search one cube (one view) for the shortest solution under a node
// budget. `cap` is an exclusive upper bound on the length we accept
// (only solutions shorter than `cap` replace the incumbent, which lets a
// caller pass the best length found on another view). `d2max` caps the
// phase-2 depth: with a tight cap it keeps the per-leaf phase-2 search
// cheap, so the search enumerates many more phase-1 leaves instead of
// sinking its budget into deep phase-2 subtrees of early leaves. Returns
// {moves|null, nodes, firstAt}.
function solveView(cube, budget, cap, d2max = 99) {
  const flip0 = flipCoord(cube.eo);
  const twist0 = twistCoord(cube.co);
  const frbr0 = permCoord(cube.ep, 8, 11, 12);
  const slice0 = (frbr0 / 24) | 0;
  const cp = cube.cp.slice(); const co = cube.co.slice();
  const ep = cube.ep.slice(); const eo = cube.eo.slice();
  const path = new Int8Array(32);
  let best = null;
  let bestLen = cap;
  let spent = 0;
  let firstAt = -1;
  let leaves = 0;
  let goodLeaves = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) => Math.max(
    T.pSliceFlip[flip * N_SLICE + slice],
    T.pSliceTwist[twist * N_SLICE + slice]);
  const dist2 = (c6, e6, slicePerm, parity) => Math.max(
    T.pC6[((c6 * 24 + slicePerm) * 2) + parity],
    T.pE6[((e6 * 24 + slicePerm) * 2) + parity]);

  function phase2(depth, togo, c6, e6, slicePerm, parity, last) {
    if (++spent > budget) { stop = true; return false; }
    if (togo === 0) return dist2(c6, e6, slicePerm, parity) === 0;
    if (dist2(c6, e6, slicePerm, parity) > togo) return false;
    for (const m of NEXT2[last]) {
      path[depth] = m;
      if (phase2(depth + 1, togo - 1,
        T.c6[c6 * 18 + m], T.e6[e6 * 18 + m],
        T.frbr[((N_SLICE - 1) * 24 + slicePerm) * 18 + m] % 24,
        parity ^ PARITY_FLIP[m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    leaves++;
    // Recompute the cubie state at this leaf by replaying the phase-1
    // path (leaves are rare, so replaying beats maintaining the cubies
    // through every internal node of the phase-1 tree).
    const lcp = cube.cp.slice(); const lco = cube.co.slice();
    const lep = cube.ep.slice(); const leo = cube.eo.slice();
    for (let i = 0; i < d1; i++) doMove(lcp, lco, lep, leo, path[i]);
    const c6 = permCoord(lcp, 0, 5, 8);
    const e6 = permCoord(lep, 0, 5, 8);
    const frbr = permCoord(lep, 8, 11, 12);
    const slicePerm = frbr % 24;
    const parity = cornerParity(lcp);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(c6, e6, slicePerm, parity);
    if (d2min <= 7) goodLeaves++;
    for (let d2 = d2min; d1 + d2 < bestLen && d2 <= d2max; d2++) {
      if (phase2(d1, d2, c6, e6, slicePerm, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (firstAt < 0) firstAt = spent;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > budget) { stop = true; return; }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    for (const m of NEXT1[last]) {
      path[depth] = m;
      phase1(depth + 1, togo - 1,
        T.flip[flip * 18 + m], T.twist[twist * 18 + m],
        T.slice[slice * 18 + m], (m / 3) | 0);
      if (stop) return;
    }
  }

  const d1min = dist1(flip0, twist0, slice0);
  for (let d1 = d1min; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, slice0, 6);
  }
  return { moves: best, nodes: spent, firstAt, leaves, goodLeaves };
}

// ------------------------------------------------------------- whole-cube views
// A facelet's 3-D point (x toward R, y toward U, z toward F), from its face
// and its row/column inside the face as drawn in the net.
function faceletPoint(idx) {
  const face = (idx / 9) | 0; const r = ((idx % 9) / 3) | 0; const c = idx % 3;
  switch (face) {
    case 0: return [c - 1, 1, r - 1];       // U
    case 1: return [1, 1 - r, 1 - c];       // R
    case 2: return [c - 1, 1 - r, 1];       // F
    case 3: return [c - 1, -1, 1 - r];      // D
    case 4: return [-1, 1 - r, c - 1];      // L
    default: return [1 - c, 1 - r, -1];     // B
  }
}
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function matVec(m, v) {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}
function matMul(a, b) { // apply b first, then a
  const out = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let s = 0;
    for (let k = 0; k < 3; k++) s += a[i][k] * b[k][j];
    out[i][j] = s;
  }
  return out;
}
const ROT_MATS = (() => {
  const I = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const RX = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];   // +90 deg about x
  const RY = [[0, 0, 1], [0, 1, 0], [-1, 0, 0]];   // +90 deg about y
  const seen = new Map();
  const list = [I];
  seen.set(JSON.stringify(I), 0);
  for (let i = 0; i < list.length; i++) {
    for (const g of [RX, RY]) {
      const m = matMul(g, list[i]);
      const key = JSON.stringify(m);
      if (!seen.has(key)) { seen.set(key, list.length); list.push(m); }
    }
  }
  return list; // 24 rotations
})();
const POINT_INDEX = (() => {
  // A facelet is its 3-D point plus its outward normal: the three facelets
  // of one corner share a point but face different ways.
  const map = new Map();
  for (let i = 0; i < 54; i++) {
    const face = (i / 9) | 0;
    map.set(faceletPoint(i).join(',') + '|' + FACE_NORMAL[face].join(','), i);
  }
  return map;
})();
// For one rotation: perm[newIdx] = oldIdx (facelet string of the rotated
// cube), rename[f] = the face the old face f becomes under the rotation
// (a view relabels colours: the face that was F is now called U, so its
// stickers are renamed F -> U), and faceMap[face] = the original face a
// move of `face` on the rotated cube corresponds to.
function rotationMaps(mat) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const face = (i / 9) | 0;
    perm[POINT_INDEX.get(matVec(mat, faceletPoint(i)).join(',') + '|' + matVec(mat, FACE_NORMAL[face]).join(','))] = i;
  }
  const rename = new Array(6);
  for (let f = 0; f < 6; f++) {
    const n = matVec(mat, FACE_NORMAL[f]);
    rename[f] = FACE_NORMAL.findIndex((v) => v[0] === n[0] && v[1] === n[1] && v[2] === n[2]);
  }
  const inv = [[mat[0][0], mat[1][0], mat[2][0]], [mat[0][1], mat[1][1], mat[2][1]], [mat[0][2], mat[1][2], mat[2][2]]];
  const faceMap = new Array(6);
  for (let f = 0; f < 6; f++) {
    const n = matVec(inv, FACE_NORMAL[f]);
    faceMap[f] = FACE_NORMAL.findIndex((v) => v[0] === n[0] && v[1] === n[1] && v[2] === n[2]);
  }
  return { perm, rename, faceMap };
}
const ROTATIONS = ROT_MATS.map(rotationMaps);
function rotateCube(cube, rot) {
  const s = cubeToFacelets(cube.cp, cube.co, cube.ep, cube.eo);
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = FACES[rot.rename[FACE_IDX[s[rot.perm[i]]]]];
  return faceletsToCube(out.join(''));
}
function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i];
    out.push((m % 3 === 1) ? m : ((m / 3) | 0) * 3 + (2 - (m % 3)));
  }
  return out;
}
// Solve one cube across all views. Budgets are node counts (deterministic);
// the environment may override them for tuning, the defaults are tuned so
// a full 10-cube run fits well inside the 60 s wall on one CPU.
const ENV = (name, dflt) => {
  const v = process.env[name];
  return v === undefined ? dflt : parseInt(v, 10);
};
function solveCube(cube) {
  const pass1Nodes = ENV('RUBIK_P1', 250000);
  const pass2Nodes = ENV('RUBIK_P2', 5000000);
  const pass2Views = ENV('RUBIK_P2V', 4);
  const targetLen = ENV('RUBIK_TARGET', 15);
  let best = null;
  let bestLen = 23;
  let totalNodes = 0;
  const viewResults = [];
  for (let r = 0; r < 24; r++) {
    for (let inv = 0; inv < 2; inv++) {
      const base = inv === 1 ? invertCube(cube) : cube;
      const view = rotateCube(base, ROTATIONS[r]);
      const res = solveView(view, pass1Nodes, bestLen);
      totalNodes += res.nodes;
      let len = 99;
      if (res.moves) {
        let mapped = res.moves.map((m) => ROTATIONS[r].faceMap[(m / 3) | 0] * 3 + (m % 3));
        if (inv === 1) mapped = invertMoves(mapped);
        len = mapped.length;
        if (len < bestLen) { best = mapped; bestLen = len; }
      }
      viewResults.push({ r, inv, len });
      if (bestLen <= targetLen) return { moves: best, nodes: totalNodes };
    }
  }
  viewResults.sort((a, b) => (a.len - b.len) || (a.r - b.r) || (a.inv - b.inv));
  for (let k = 0; k < Math.min(pass2Views, viewResults.length); k++) {
    const v = viewResults[k];
    const base = v.inv === 1 ? invertCube(cube) : cube;
    const view = rotateCube(base, ROTATIONS[v.r]);
    const res = solveView(view, pass2Nodes, bestLen);
    totalNodes += res.nodes;
    if (res.moves) {
      let mapped = res.moves.map((m) => ROTATIONS[v.r].faceMap[(m / 3) | 0] * 3 + (m % 3));
      if (v.inv === 1) mapped = invertMoves(mapped);
      if (mapped.length < bestLen) { best = mapped; bestLen = mapped.length; }
    }
    if (bestLen <= targetLen) break;
  }
  return { moves: best, nodes: totalNodes };
}

// ---------------------------------------------------------------------- driver
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
initTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = faceletsToCube(text);
  let moves = null;
  let nodes = 0;
  if (cube !== null) {
    const res = solveCube(cube);
    moves = res.moves; nodes = res.nodes;
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'),
    (moves ?? []).map(moveName).join(' ') + '\n');
  console.error(`${id}: ${moves ? moves.length : 'none'} moves, ${nodes} nodes`);
}
