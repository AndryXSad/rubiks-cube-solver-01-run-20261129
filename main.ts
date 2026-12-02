// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261129.
//
// Design (written from the algorithm's description, own code throughout):
// Kociemba two-phase search over cubie coordinates, with pruning tables built
// at runtime by breadth-first search and iterative-deepening A* in both phases.
// Phase 1 reaches the subgroup G1 (oriented edges/corners, middle edges in the
// middle slice); phase 2 solves inside G1. Several phase-1 solutions are tried
// and the shortest total is kept. The search is repeated under four cube
// symmetries (three choices of vertical axis, plus one reflection) and on the
// inverse cube, keeping the shortest solution of all views. All work budgets
// are counted in search nodes, never in wall-clock time, so two runs write
// identical bytes.
//
// Cube model (facelet order U,R,F,D,L,B; move numbering face*3+power) follows
// the competition kit's cube definition, which the checker and generator share.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB (0..7); edges
// UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR (0..11). The six face turns as cubie
// permutations and orientation changes (the kit's cube definition).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Facelet tables for parsing a 54-letter facelet string (kit definition).
const _f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [_f('U', 9), _f('R', 1), _f('F', 3)], [_f('U', 7), _f('F', 1), _f('L', 3)],
  [_f('U', 1), _f('L', 1), _f('B', 3)], [_f('U', 3), _f('B', 1), _f('R', 3)],
  [_f('D', 3), _f('F', 9), _f('R', 7)], [_f('D', 1), _f('L', 9), _f('F', 7)],
  [_f('D', 7), _f('B', 9), _f('L', 7)], [_f('D', 9), _f('R', 9), _f('B', 7)],
];
const EDGE_FACELET = [
  [_f('U', 6), _f('R', 2)], [_f('U', 8), _f('F', 2)], [_f('U', 4), _f('L', 2)], [_f('U', 2), _f('B', 2)],
  [_f('D', 6), _f('R', 8)], [_f('D', 2), _f('F', 8)], [_f('D', 4), _f('L', 8)], [_f('D', 8), _f('B', 8)],
  [_f('F', 6), _f('R', 4)], [_f('F', 4), _f('L', 6)], [_f('B', 6), _f('L', 4)], [_f('B', 4), _f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// Apply one move (number face*3+power) to a cubie state, in place on copies.
function applyMoveTo(cp, co, ep, eo, m) {
  const face = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) {
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let to = 0; to < 8; to++) { const from = face.cp[to]; ncp[to] = cp[from]; nco[to] = (co[from] + face.co[to]) % 3; }
    for (let to = 0; to < 12; to++) { const from = face.ep[to]; nep[to] = ep[from]; neo[to] = (eo[from] + face.eo[to]) % 2; }
    for (let i = 0; i < 8; i++) { cp[i] = ncp[i]; co[i] = nco[i]; }
    for (let i = 0; i < 12; i++) { ep[i] = nep[i]; eo[i] = neo[i]; }
  }
}

// ---------- small combinatorics ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const POW3 = [1, 3, 9, 27, 81, 243, 729];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 4; k++) {
    if (k === 0) BINOM[n][k] = 1;
    else if (k > n) BINOM[n][k] = 0;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}
const Cnk = (n, k) => (k < 0 || k > n || n < 0 ? 0 : BINOM[n][k]);

// Permutation <-> Lehmer index (n elements, values 0..n-1).
function permToIndex(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function indexToPerm(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p[i] = avail.splice(q, 1)[0];
  }
  return p;
}

// ---------- coordinates ----------
// twist: base-3 digits of co[0..6] (co[7] fixed by sum mod 3). flip: bits eo[0..10].
// slice: combination rank of the 4 middle-slice edges (8..11) among 12 slots,
// mapped so the solved state is 0. cp: corner permutation index (0..40319).
// ep8: permutation of the 8 U/D edges among the 8 U/D slots. sp: permutation
// of the 4 middle edges among the 4 middle slots (0..23).
function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t += co[i] * POW3[i]; return t; }
function coOfTwist(t) {
  const co = new Array(8);
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = t % 3; sum += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f += eo[i] << i; return f; }
function eoOfFlip(f) {
  const eo = new Array(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = (f >> i) & 1; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
function sliceOf(ep) {
  const q = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) q.push(i);
  const raw = Cnk(q[3], 4) + Cnk(q[2], 3) + Cnk(q[1], 2) + Cnk(q[0], 1);
  return 494 - raw;
}
function epOfSlice(idx) {
  let raw = 494 - idx;
  const q = new Array(4);
  q[3] = 0; while (Cnk(q[3] + 1, 4) <= raw) q[3]++;
  raw -= Cnk(q[3], 4);
  q[2] = 0; while (q[2] + 1 < q[3] && Cnk(q[2] + 1, 3) <= raw) q[2]++;
  raw -= Cnk(q[2], 3);
  q[1] = 0; while (q[1] + 1 < q[2] && Cnk(q[1] + 1, 2) <= raw) q[1]++;
  raw -= Cnk(q[1], 2);
  q[0] = raw; // C(q0,1) = q0
  const ep = new Array(12);
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let ri = 0, si = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && q[si] === i) { ep[i] = 8 + si; si++; }
    else ep[i] = rest[ri++];
  }
  return ep;
}

// ---------- move tables (derived from BASIC by applying moves to coordinates) ----------
function buildMoveTables() {
  const twistMove = new Int32Array(2187 * 18);
  const flipMove = new Int32Array(2048 * 18);
  const sliceMove = new Int32Array(495 * 18);
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let t = 0; t < 2187; t++) {
    const c0 = coOfTwist(t);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) { cp[i] = i; co[i] = c0[i]; }
      for (let i = 0; i < 12; i++) { ep[i] = i; eo[i] = 0; }
      applyMoveTo(cp, co, ep, eo, m);
      twistMove[t * 18 + m] = twistOf(co);
    }
  }
  for (let fl = 0; fl < 2048; fl++) {
    const e0 = eoOfFlip(fl);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) { cp[i] = i; co[i] = 0; }
      for (let i = 0; i < 12; i++) { ep[i] = i; eo[i] = e0[i]; }
      applyMoveTo(cp, co, ep, eo, m);
      flipMove[fl * 18 + m] = flipOf(eo);
    }
  }
  for (let s = 0; s < 495; s++) {
    const e0 = epOfSlice(s);
    for (let m = 0; m < 18; m++) {
      for (let i = 0; i < 8; i++) { cp[i] = i; co[i] = 0; }
      for (let i = 0; i < 12; i++) { ep[i] = e0[i]; eo[i] = 0; }
      applyMoveTo(cp, co, ep, eo, m);
      sliceMove[s * 18 + m] = sliceOf(ep);
    }
  }
  // Phase-2 move tables: G1 moves U,U2,U',D,D2,D',R2,L2,F2,B2.
  const G1 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
  const cpMove = new Int32Array(40320 * 10);
  const epMove = new Int32Array(40320 * 10);
  const spMove = new Int32Array(24 * 10);
  for (let c = 0; c < 40320; c++) {
    const p0 = indexToPerm(c, 8);
    for (let k = 0; k < 10; k++) {
      const m = G1[k];
      for (let i = 0; i < 8; i++) { cp[i] = p0[i]; co[i] = 0; }
      for (let i = 0; i < 12; i++) { ep[i] = i; eo[i] = 0; }
      applyMoveTo(cp, co, ep, eo, m);
      cpMove[c * 10 + k] = permToIndex(cp);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const p0 = indexToPerm(e, 8);
    for (let k = 0; k < 10; k++) {
      const m = G1[k];
      for (let i = 0; i < 8; i++) { cp[i] = i; co[i] = 0; }
      for (let i = 0; i < 12; i++) { ep[i] = i < 8 ? p0[i] : i; eo[i] = 0; }
      applyMoveTo(cp, co, ep, eo, m);
      epMove[e * 10 + k] = permToIndex(ep.slice(0, 8));
    }
  }
  for (let s = 0; s < 24; s++) {
    const p0 = indexToPerm(s, 4);
    for (let k = 0; k < 10; k++) {
      const m = G1[k];
      for (let i = 0; i < 8; i++) { cp[i] = i; co[i] = 0; }
      for (let i = 0; i < 12; i++) { ep[i] = i < 8 ? i : 8 + p0[i - 8]; eo[i] = 0; }
      applyMoveTo(cp, co, ep, eo, m);
      spMove[s * 10 + k] = permToIndex(ep.slice(8, 12).map((v) => v - 8));
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove, G1 };
}

// ---------- pruning tables (BFS over projected coordinates) ----------
function bfsTable(nStates, nMoves, next) {
  const depth = new Int8Array(nStates);
  depth.fill(-1);
  const queue = new Int32Array(nStates);
  depth[0] = 0;
  queue[0] = 0;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = depth[s];
    for (let m = 0; m < nMoves; m++) {
      const ns = next(s, m);
      if (depth[ns] < 0) {
        depth[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  return { depth };
}

function buildPruningTables(T) {
  const prunTS = bfsTable(495 * 2187, 18, (s, m) => {
    const sl = (s / 2187) | 0, t = s % 2187;
    return T.sliceMove[sl * 18 + m] * 2187 + T.twistMove[t * 18 + m];
  });
  const prunFS = bfsTable(495 * 2048, 18, (s, m) => {
    const sl = (s / 2048) | 0, f = s % 2048;
    return T.sliceMove[sl * 18 + m] * 2048 + T.flipMove[f * 18 + m];
  });
  const prunCP = bfsTable(40320 * 24, 10, (s, m) => {
    const c = (s / 24) | 0, sp = s % 24;
    return T.cpMove[c * 10 + m] * 24 + T.spMove[sp * 10 + m];
  });
  const prunEP = bfsTable(40320 * 24, 10, (s, m) => {
    const e = (s / 24) | 0, sp = s % 24;
    return T.epMove[e * 10 + m] * 24 + T.spMove[sp * 10 + m];
  });
  // Twist-flip combined phase-1 table: state = twist*2048+flip (4,478,976
  // states, diameter 9). It tightens the phase-1 heuristic beyond the two
  // slice tables, so enumerating phase-1 solutions costs fewer nodes.
  const prunTF = bfsTable(2187 * 2048, 18, (s, m) => {
    const t = (s / 2048) | 0, f = s % 2048;
    return T.twistMove[t * 18 + m] * 2048 + T.flipMove[f * 18 + m];
  });
  return { prunTS, prunFS, prunCP, prunEP, prunTF };
}

// ---------- search ----------
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U,R,F,D,L,B
const G1FACE = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5]; // face of each G1 move index

// Work budget shared by every search, counted in expanded nodes.
const budget = { nodes: 0, limit: 0 };
function nodesLeft() { return budget.nodes < budget.limit; }

// Phase-1 IDA* enumeration: calls onSolution(path) for each solution found at
// depth <= bound; stops early when onSolution returns true or budget ends.
function searchPhase1(T, P, t0, f0, s0, bound, onSolution) {
  const path = [];
  let stop = false;
  function dfs(t, f, s, depth, prevFace) {
    if (stop) return;
    if (t === 0 && f === 0 && s === 0) {
      if (onSolution(path.slice())) stop = true;
      return;
    }
    if (depth === bound) return;
    const rem = bound - depth;
    const h = Math.max(P.prunTS.depth[s * 2187 + t], P.prunFS.depth[s * 2048 + f], P.prunTF.depth[t * 2048 + f]);
    if (h > rem) return;
    budget.nodes++;
    if (!nodesLeft()) { stop = true; return; }
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (prevFace >= 0 && OPP[face] === prevFace && face < prevFace) continue;
      path.push(m);
      dfs(T.twistMove[t * 18 + m], T.flipMove[f * 18 + m], T.sliceMove[s * 18 + m], depth + 1, face);
      path.pop();
      if (stop) return;
    }
  }
  dfs(t0, f0, s0, 0, -1);
  return stop; // true when the budget ran out
}

// Phase-2 IDA*: first (shortest) solution up to maxDepth, or null.
function searchPhase2(T, P, c0, e0, sp0, maxDepth) {
  const path = [];
  let found = null;
  function dfs(c, e, sp, depth, bound, prevFace) {
    if (found) return true;
    if (c === 0 && e === 0 && sp === 0) { found = path.slice(); return true; }
    if (depth === bound) return false;
    const rem = bound - depth;
    const h = Math.max(P.prunCP.depth[c * 24 + sp], P.prunEP.depth[e * 24 + sp]);
    if (h > rem) return false;
    budget.nodes++;
    if (!nodesLeft()) return true; // abort flag (found stays null)
    for (let k = 0; k < 10; k++) {
      const face = G1FACE[k];
      if (face === prevFace) continue;
      if (prevFace >= 0 && OPP[face] === prevFace && face < prevFace) continue;
      path.push(T.G1[k]);
      if (dfs(T.cpMove[c * 10 + k], T.epMove[e * 10 + k], T.spMove[sp * 10 + k], depth + 1, bound, face)) return true;
      path.pop();
      if (found) return true;
      if (!nodesLeft()) return true;
    }
    return false;
  }
  const h0 = Math.max(P.prunCP.depth[c0 * 24 + sp0], P.prunEP.depth[e0 * 24 + sp0]);
  for (let bound = h0; bound <= maxDepth; bound++) {
    path.length = 0;
    dfs(c0, e0, sp0, 0, bound, -1);
    if (found) return found;
    if (!nodesLeft()) return null;
  }
  return null;
}

// Solve one cube (one view). bestLenInit is the best total already known for
// this cube from another view (Infinity when none): it tightens the phase-2
// bound from the start. Returns the move list, or null when the view's node
// allowance ran out before any solution was found.
function solveCube(T, P, cube, opts, bestLenInit) {
  const t0 = twistOf(cube.co), f0 = flipOf(cube.eo), s0 = sliceOf(cube.ep);
  let bestLen = bestLenInit !== undefined ? bestLenInit : Infinity, bestMoves = null;
  const h0 = Math.max(P.prunTS.depth[s0 * 2187 + t0], P.prunFS.depth[s0 * 2048 + f0], P.prunTF.depth[t0 * 2048 + f0]);
  const startNodes = budget.nodes;
  for (let bound = h0; bound <= 13; bound++) {
    if (bound >= bestLen) break;
    if (budget.nodes - startNodes > opts.perCubeNodes) break;
    const sols = [];
    const out = searchPhase1(T, P, t0, f0, s0, bound, (path) => {
      sols.push(path);
      return sols.length >= opts.p1PerDepth;
    });
    // Rank phase-1 solutions by their phase-2 lower bound, try best first.
    const ranked = sols.map((p1) => {
      const cp = cube.cp.slice(), co = cube.co.slice(), ep = cube.ep.slice(), eo = cube.eo.slice();
      for (const m of p1) applyMoveTo(cp, co, ep, eo, m);
      const c = permToIndex(cp), e = permToIndex(ep.slice(0, 8)), sp = permToIndex(ep.slice(8, 12).map((v) => v - 8));
      const p2h = Math.max(P.prunCP.depth[c * 24 + sp], P.prunEP.depth[e * 24 + sp]);
      return { p1, c, e, sp, p2h };
    }).filter((r) => bound + r.p2h < bestLen)
      .sort((a, b) => (a.p2h - b.p2h) || (a.p1.join(',') < b.p1.join(',') ? -1 : 1));
    for (const r of ranked) {
      if (budget.nodes - startNodes > opts.perCubeNodes) break;
      const p2 = searchPhase2(T, P, r.c, r.e, r.sp, bestLen - bound - 1);
      if (p2) {
        bestLen = bound + p2.length;
        bestMoves = r.p1.concat(p2);
      }
      if (!nodesLeft()) break;
    }
    if (out) break; // budget ran out inside phase-1 enumeration
    if (!nodesLeft()) break;
  }
  return bestMoves;
}

// ---------- cube symmetries (relabelings of the faces) ----------
// A symmetry is a 3x3 signed permutation matrix. It relabels the faces: the
// facelet string is permuted and its face letters renamed by the face map, so
// the result still parses as a cube. Solving the relabeled cube and mapping
// the moves back (inverse face map, power flipped for reflections) solves the
// original. The four views used: identity, U->R axis, U->F axis, one reflection.
const FACE_POS = [
  (r, c) => [c - 1, 1, r - 1], (r, c) => [1, 1 - r, 1 - c], (r, c) => [c - 1, 1 - r, 1],
  (r, c) => [c - 1, -1, 1 - r], (r, c) => [-1, 1 - r, c - 1], (r, c) => [1 - c, 1 - r, -1],
];
const FACE_N = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FACELET = [];
for (let f = 0; f < 6; f++) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++)
  FACELET.push([FACE_POS[f](r, c), FACE_N[f]]);
const FACELET_INDEX = new Map(FACELET.map((fn, i) => [fn[0].join(',') + '|' + fn[1].join(','), i]));

function matVec(M, v) {
  return [M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2], M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2], M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2]];
}
function matDet(M) {
  return M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1]) - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0]) + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0]);
}
function allSymmetries() {
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  const out = [];
  for (const p of perms) for (let sa = -1; sa <= 1; sa += 2) for (let sb = -1; sb <= 1; sb += 2) for (let sc = -1; sc <= 1; sc += 2) {
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    M[0][p[0]] = sa; M[1][p[1]] = sb; M[2][p[2]] = sc;
    const d = matDet(M);
    if (d !== 1 && d !== -1) continue;
    const perm = new Array(54), faceMap = new Array(6);
    for (let i = 0; i < 54; i++) {
      const np = matVec(M, FACELET[i][0]), nn = matVec(M, FACELET[i][1]);
      perm[i] = FACELET_INDEX.get(np.join(',') + '|' + nn.join(','));
    }
    for (let f = 0; f < 6; f++) {
      const nn = matVec(M, FACE_N[f]);
      faceMap[f] = FACE_N.findIndex((n) => n[0] === nn[0] && n[1] === nn[1] && n[2] === nn[2]);
    }
    const invPerm = new Array(54);
    for (let i = 0; i < 54; i++) invPerm[perm[i]] = i;
    out.push({ det: d, invPerm, faceMap });
  }
  return out;
}
function transformString(s, sym) {
  const out = new Array(54);
  for (let j = 0; j < 54; j++) out[j] = FACES[sym.faceMap[FACES.indexOf(s[sym.invPerm[j]])]];
  return out.join('');
}
function mapMovesBack(moves, sym) {
  const inv = new Array(6);
  for (let f = 0; f < 6; f++) inv[sym.faceMap[f]] = f;
  return moves.map((mv) => {
    const f = (mv / 3) | 0, p = mv % 3;
    const p2 = sym.det === 1 ? p : (p === 0 ? 2 : p === 2 ? 0 : 1);
    return inv[f] * 3 + p2;
  });
}
function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
function invertMoves(moves) {
  return moves.slice().reverse().map((mv) => {
    const f = (mv / 3) | 0, p = mv % 3;
    return f * 3 + (p === 0 ? 2 : p === 2 ? 0 : 1);
  });
}

// ---------- main ----------
// Twelve deep searches per cube: six structurally distinct symmetries —
// one rotation and one reflection for each of the three choices of vertical
// axis (the axis fixes the G1 subgroup; rotations about it only relabel
// moves) — each solved forward and inverse, sharing the best total found
// so far so later views only search for strictly shorter solutions. The
// node budget is split evenly over the cubes still left, so no cube can
// starve the ones after it, and unused budget rolls over.
const TOTAL_NODE_LIMIT = 24000000;
const PER_VIEW_NODES = 2000000;

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const T = buildMoveTables();
  const P = buildPruningTables(T);
  const SYMS = allSymmetries();
  // One rotation (det 1) and one reflection (det -1) per vertical axis.
  const VIEWS = [];
  for (const axis of [0, 1, 2]) {
    for (const det of [1, -1]) {
      const sym = SYMS.find((s) => s.faceMap[0] === axis && s.det === det);
      if (sym) VIEWS.push(sym);
    }
  }
  budget.limit = TOTAL_NODE_LIMIT;
  const ids = readdirSync(I).sort();
  const lengths = [];
  for (let ci = 0; ci < ids.length; ci++) {
    const id = ids[ci];
    const s = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = fromFacelets(s);
    let moves = null;
    let bestLen = Infinity;
    if (cube) {
      const cubesLeft = ids.length - ci;
      const cubeEnd = budget.nodes + (TOTAL_NODE_LIMIT - budget.nodes) / cubesLeft;
      for (const sym of VIEWS) {
        if (budget.nodes >= cubeEnd) break;
        const s2 = transformString(s, sym);
        const cube2 = fromFacelets(s2);
        if (!cube2) continue;
        for (const inv of [false, true]) {
          if (budget.nodes >= cubeEnd) break;
          const c2 = inv ? invertCube(cube2) : cube2;
          let mv = solveCube(T, P, c2, { perCubeNodes: PER_VIEW_NODES, p1PerDepth: 500 }, bestLen);
          if (mv) {
            mv = mapMovesBack(inv ? invertMoves(mv) : mv, sym);
            if (mv.length < bestLen) { bestLen = mv.length; moves = mv; }
          }
          if (!nodesLeft()) break;
        }
        if (!nodesLeft()) break;
      }
      // Fallback (only when no view found anything): first phase-1 solution
      // of the identity view, phase 2 to depth 18, within the global budget.
      if (!moves) {
        const sols = [];
        searchPhase1(T, P, twistOf(cube.co), flipOf(cube.eo), sliceOf(cube.ep), 12,
          (path) => { sols.push(path); return true; });
        if (sols.length > 0) {
          const p1 = sols[0];
          const cp = cube.cp.slice(), co = cube.co.slice(), ep = cube.ep.slice(), eo = cube.eo.slice();
          for (const m of p1) applyMoveTo(cp, co, ep, eo, m);
          const c = permToIndex(cp), e = permToIndex(ep.slice(0, 8)), sp = permToIndex(ep.slice(8, 12).map((v) => v - 8));
          const p2 = searchPhase2(T, P, c, e, sp, 18);
          if (p2) { moves = p1.concat(p2); bestLen = moves.length; }
        }
      }
    }
    lengths.push(moves ? moves.length : 0);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves ? moves.map(moveName).join(' ') + '\n' : '\n');
  }
  console.log('lengths: ' + lengths.join(' ') + ' nodes: ' + budget.nodes);
}

main();
