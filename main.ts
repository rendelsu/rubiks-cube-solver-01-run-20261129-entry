// Rubik's Cube solver: Kociemba two-phase search driven toward optimal-length
// solutions. Phase 1 brings the cube into the subgroup G1 (oriented corners and
// edges, slice edges in the slice); phase 2 solves inside G1. Phase-1 depths
// are enumerated in increasing order and every phase-1 solution is finished
// with an optimal phase-2 search, keeping the shortest total found. The search
// budget counts visited nodes, never the clock, so two runs write the same
// bytes. All move and pruning tables are generated here at startup from the
// cubie move definitions below; nothing is read from outside /input.
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
// The six quarter turns U R F D L B as cubie permutations with orientation deltas.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function applyMove(c, m) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[m.cp[i]]; co[i] = (c.co[m.cp[i]] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[m.ep[i]]; eo[i] = (c.eo[m.ep[i]] + m.eo[i]) % 2; }
  return { cp: cp, co: co, ep: ep, eo: eo };
}

// The 18 moves: index = face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
const MOVES = [];
for (let f = 0; f < 6; f++) {
  let m = BASIC[f];
  MOVES.push(m);
  m = applyMove(m, BASIC[f]);
  MOVES.push(m);
  m = applyMove(m, BASIC[f]);
  MOVES.push(m);
}
const FACE_OF = [];
const AXIS_OF = [0, 1, 2, 0, 1, 2];
for (let m = 0; m < 18; m++) FACE_OF.push(Math.floor(m / 3));
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

// Facelet positions per cubie (Kociemba order U R F D L B, nine each).
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseCube(s) {
  const c = solvedCube();
  for (let i = 0; i < 8; i++) {
    const cols = CORNER_FACELET[i].map((p) => s[p]);
    let ori = 0;
    while (ori < 3 && cols[ori] !== 'U' && cols[ori] !== 'D') ori++;
    const key = cols[ori] + cols[(ori + 1) % 3] + cols[(ori + 2) % 3];
    c.cp[i] = CORNER_COLOR.indexOf(key);
    c.co[i] = ori % 3;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let idx = EDGE_COLOR.indexOf(a + b);
    if (idx >= 0) { c.ep[i] = idx; c.eo[i] = 0; } else { c.ep[i] = EDGE_COLOR.indexOf(b + a); c.eo[i] = 1; }
  }
  return c;
}

// Coordinates.
function twistOf(c) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + c.co[i]; return t; }
function flipOf(c) { let t = 0; for (let i = 0; i < 11; i++) t = t * 2 + c.eo[i]; return t; }
const BINOM = [];
for (let n = 0; n < 13; n++) { BINOM.push([1]); for (let k = 1; k <= n; k++) BINOM[n].push((BINOM[n - 1][k - 1] || 0) + (BINOM[n - 1][k] || 0)); }
function sliceOf(c) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  let r = 0;
  for (let i = 0; i < 4; i++) r += BINOM[pos[i]][i + 1] || 0;
  return r;
}
const SLICE_SOLVED = BINOM[8][1] + BINOM[9][2] + BINOM[10][3] + BINOM[11][4];
function permRank(p) {
  let r = 0;
  for (let i = 0; i < p.length; i++) {
    let cnt = 0;
    for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) cnt++;
    r = r * (p.length - i) + cnt;
  }
  return r;
}
function permUnrank(r, n) {
  const p = [];
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let f = 1;
    for (let k = 2; k < n - i; k++) f *= k;
    let idx = Math.floor(r / f);
    r = r % f;
    let v = -1;
    for (let j = 0; j < n; j++) { if (!used[j]) { idx--; if (idx < 0) { v = j; break; } } }
    used[v] = true;
    p.push(v);
  }
  return p;
}
function cornerPermOf(c) { return permRank(c.cp); }
function udEdgePermOf(c) { return permRank(c.ep.slice(0, 8)); }
function slicePermOf(c) { return permRank(c.ep.slice(8, 12).map((e) => e - 8)); }

// Representative cubies per coordinate value, to build move tables.
function cubeFromTwist(t) {
  const c = solvedCube();
  let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; sum += c.co[i]; t = Math.floor(t / 3); }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function cubeFromFlip(t) {
  const c = solvedCube();
  let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = t % 2; sum += c.eo[i]; t = Math.floor(t / 2); }
  c.eo[11] = sum % 2;
  return c;
}
function cubeFromSlice(s) {
  const c = solvedCube();
  const pos = [];
  let r = s;
  for (let i = 3; i >= 0; i--) {
    let p = i;
    while (BINOM[p + 1][i + 1] <= r) p++;
    pos[i] = p;
    r -= BINOM[p][i + 1];
  }
  const inSlice = new Array(12).fill(false);
  for (const p of pos) inSlice[p] = true;
  let a = 0;
  let b = 8;
  for (let i = 0; i < 12; i++) c.ep[i] = inSlice[i] ? b++ : a++;
  return c;
}
function cubeFromCornerPerm(r) { const c = solvedCube(); c.cp = permUnrank(r, 8); return c; }
function cubeFromUdEdgePerm(r) { const c = solvedCube(); const p = permUnrank(r, 8); for (let i = 0; i < 8; i++) c.ep[i] = p[i]; return c; }
function cubeFromSlicePerm(r) { const c = solvedCube(); const p = permUnrank(r, 4); for (let i = 0; i < 4; i++) c.ep[8 + i] = p[i] + 8; return c; }

function buildMoveTable(size, fromCoord, coordOf, moveIdx) {
  const table = new Int32Array(size * moveIdx.length);
  for (let v = 0; v < size; v++) {
    const c = fromCoord(v);
    for (let k = 0; k < moveIdx.length; k++) table[v * moveIdx.length + k] = coordOf(applyMove(c, MOVES[moveIdx[k]]));
  }
  return table;
}

const ALL18 = [];
for (let m = 0; m < 18; m++) ALL18.push(m);

const twistMove = buildMoveTable(2187, cubeFromTwist, twistOf, ALL18);
const flipMove = buildMoveTable(2048, cubeFromFlip, flipOf, ALL18);
const sliceMove = buildMoveTable(495, cubeFromSlice, sliceOf, ALL18);
const cornerMove = buildMoveTable(40320, cubeFromCornerPerm, cornerPermOf, PHASE2_MOVES);
const udEdgeMove = buildMoveTable(40320, cubeFromUdEdgePerm, udEdgePermOf, PHASE2_MOVES);
const slicePermMove = buildMoveTable(24, cubeFromSlicePerm, slicePermOf, PHASE2_MOVES);

// Pruning tables by breadth-first search from the solved coordinate pair.
function buildPrune(sizeA, sizeB, moveA, moveB, nMoves, startA, startB) {
  const table = new Int8Array(sizeA * sizeB).fill(-1);
  let frontier = [startA * sizeB + startB];
  table[frontier[0]] = 0;
  let depth = 0;
  while (frontier.length > 0) {
    depth++;
    const next = [];
    for (const cell of frontier) {
      const a = Math.floor(cell / sizeB);
      const b = cell % sizeB;
      for (let k = 0; k < nMoves; k++) {
        const nc = moveA[a * nMoves + k] * sizeB + moveB[b * nMoves + k];
        if (table[nc] < 0) { table[nc] = depth; next.push(nc); }
      }
    }
    frontier = next;
  }
  return table;
}

const pruneTwistSlice = buildPrune(2187, 495, twistMove, sliceMove, 18, 0, SLICE_SOLVED);
const pruneFlipSlice = buildPrune(2048, 495, flipMove, sliceMove, 18, 0, SLICE_SOLVED);
const pruneTwistFlip = buildPrune(2187, 2048, twistMove, flipMove, 18, 0, 0);
const pruneCornerSlice = buildPrune(40320, 24, cornerMove, slicePermMove, 10, 0, 0);
const pruneUdSlice = buildPrune(40320, 24, udEdgeMove, slicePermMove, 10, 0, 0);

function h1(twist, flip, slice) {
  const a = pruneTwistSlice[twist * 495 + slice];
  const b = pruneFlipSlice[flip * 495 + slice];
  const c = pruneTwistFlip[twist * 2048 + flip];
  const m = a > b ? a : b;
  return m > c ? m : c;
}
// Exact phase-1 distances up to depth 7, by BFS from the goal coordinate
// triple over the joint (twist, flip, slice) space, stored in an
// open-addressing hash. A state absent from the table is at distance >= 8.
const PARTIAL_CAP = 1 << 25;
const PARTIAL_MASK = PARTIAL_CAP - 1;
const PARTIAL_EMPTY = 0xffffffff;
const partialKeys = new Uint32Array(PARTIAL_CAP).fill(PARTIAL_EMPTY);
const partialDists = new Int8Array(PARTIAL_CAP);
function partialHash(key) { return (Math.imul(key, 2654435761) >>> 7) & PARTIAL_MASK; }
function partialInsert(key, dist) {
  let i = partialHash(key);
  while (partialKeys[i] !== PARTIAL_EMPTY) i = (i + 1) & PARTIAL_MASK;
  partialKeys[i] = key;
  partialDists[i] = dist;
}
function partialLookup(key) {
  let i = partialHash(key);
  while (true) {
    const k = partialKeys[i];
    if (k === key) return partialDists[i];
    if (k === PARTIAL_EMPTY) return -1;
    i = (i + 1) & PARTIAL_MASK;
  }
}
{
  const encode = (t, f, s) => (t * 2048 + f) * 495 + s;
  const goal = encode(0, 0, SLICE_SOLVED);
  partialInsert(goal, 0);
  let frontier = [goal];
  for (let d = 1; d <= 7; d++) {
    const next = [];
    for (const code of frontier) {
      const s = code % 495;
      const tf = Math.floor(code / 495);
      const f = tf % 2048;
      const t = Math.floor(tf / 2048);
      for (let m = 0; m < 18; m++) {
        const nc = encode(twistMove[t * 18 + m], flipMove[f * 18 + m], sliceMove[s * 18 + m]);
        if (partialLookup(nc) < 0) { partialInsert(nc, d); next.push(nc); }
      }
    }
    frontier = next;
  }
}
function hFull(twist, flip, slice) {
  const d = partialLookup((twist * 2048 + flip) * 495 + slice);
  if (d >= 0) return d;
  const h = h1(twist, flip, slice);
  return h > 8 ? h : 8;
}
function h2(cp, udep, sp) {
  const a = pruneCornerSlice[cp * 24 + sp];
  const b = pruneUdSlice[udep * 24 + sp];
  return a > b ? a : b;
}

// Search state shared across the two phases.
let nodes = 0;
let nodeBudget = 0;
let bestTotal = 0;
let bestSolution = null;
const sol1 = [];
const sol2 = [];
let cube0 = null;
let cubeSeed = 0;
const phase2Cache = new Map();

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function phase2Search(cp, udep, sp, depthLeft, prevFace) {
  nodes++;
  if (nodes > nodeBudget) return false;
  if (depthLeft === 0) return cp === 0 && udep === 0 && sp === 0;
  if (h2(cp, udep, sp) > depthLeft) return false;
  for (let k = 0; k < 10; k++) {
    const m = PHASE2_MOVES[k];
    const face = FACE_OF[m];
    if (face === prevFace) continue;
    if (prevFace >= 0 && AXIS_OF[face] === AXIS_OF[prevFace] && face < prevFace) continue;
    sol2.push(m);
    if (phase2Search(cornerMove[cp * 10 + k], udEdgeMove[udep * 10 + k], slicePermMove[sp * 10 + k], depthLeft - 1, face)) return true;
    sol2.pop();
    if (nodes > nodeBudget) return false;
  }
  return false;
}

const scratchCp = new Int8Array(8);
const scratchCo = new Int8Array(8);
const scratchEp = new Int8Array(12);
const scratchEo = new Int8Array(12);
const tmpCp = new Int8Array(8);
const tmpCo = new Int8Array(8);
const tmpEp = new Int8Array(12);
const tmpEo = new Int8Array(12);
const phase2LbCache = new Map();

function finishPhase1() {
  nodes += 20;
  for (let i = 0; i < 8; i++) { scratchCp[i] = cube0.cp[i]; scratchCo[i] = cube0.co[i]; }
  for (let i = 0; i < 12; i++) { scratchEp[i] = cube0.ep[i]; scratchEo[i] = cube0.eo[i]; }
  for (const mi of sol1) {
    const m = MOVES[mi];
    for (let i = 0; i < 8; i++) { tmpCp[i] = scratchCp[m.cp[i]]; tmpCo[i] = (scratchCo[m.cp[i]] + m.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { tmpEp[i] = scratchEp[m.ep[i]]; tmpEo[i] = (scratchEo[m.ep[i]] + m.eo[i]) % 2; }
    scratchCp.set(tmpCp); scratchCo.set(tmpCo); scratchEp.set(tmpEp); scratchEo.set(tmpEo);
  }
  const cp = permRank(Array.from(scratchCp));
  const udep = permRank(Array.from(scratchEp.slice(0, 8)));
  const sp = permRank(Array.from(scratchEp.slice(8, 12)).map((e) => e - 8));
  const key = (cp * 40320 + udep) * 24 + sp;
  const cached = phase2Cache.get(key);
  if (cached !== undefined) {
    if (sol1.length + cached.length < bestTotal) {
      bestTotal = sol1.length + cached.length;
      bestSolution = sol1.concat(cached);
    }
    return;
  }
  const lb = Math.max(h2(cp, udep, sp), phase2LbCache.get(key) || 0);
  const maxDepth = bestTotal - sol1.length - 1;
  for (let d = lb; d <= maxDepth; d++) {
    sol2.length = 0;
    if (phase2Search(cp, udep, sp, d, -1)) {
      const sol = sol2.slice();
      phase2Cache.set(key, sol);
      bestTotal = sol1.length + d;
      bestSolution = sol1.concat(sol);
      return;
    }
    if (nodes > nodeBudget) return;
  }
  if (maxDepth >= lb) phase2LbCache.set(key, maxDepth + 1);
}

// Systematic phase-1 enumeration with incumbent pruning.
function phase1Search(twist, flip, slice, depthLeft, prevFace) {
  nodes++;
  if (nodes > nodeBudget) return;
  if (depthLeft === 0) {
    if (twist === 0 && flip === 0 && slice === SLICE_SOLVED) finishPhase1();
    return;
  }
  const h = h1(twist, flip, slice);
  if (h > depthLeft) return;
  if (depthLeft <= 7) {
    const d = partialLookup((twist * 2048 + flip) * 495 + slice);
    if (d < 0 || d > depthLeft) return;
  }
  if (sol1.length + h >= bestTotal) return;
  for (let m = 0; m < 18; m++) {
    const face = FACE_OF[m];
    if (face === prevFace) continue;
    if (prevFace >= 0 && AXIS_OF[face] === AXIS_OF[prevFace] && face < prevFace) continue;
    sol1.push(m);
    phase1Search(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m], depthLeft - 1, face);
    sol1.pop();
    if (nodes > nodeBudget) return;
    if (bestTotal <= 14) return;
  }
}

function solveCube(c, budget, seed) {
  cube0 = c;
  cubeSeed = seed;
  nodes = 0;
  nodeBudget = budget;
  bestTotal = 31;
  bestSolution = null;
  phase2Cache.clear();
  phase2LbCache.clear();
  const twist = twistOf(c);
  const flip = flipOf(c);
  const slice = sliceOf(c);
  if (twist === 0 && flip === 0 && slice === SLICE_SOLVED) {
    finishPhase1();
    return bestSolution;
  }
  const lb = hFull(twist, flip, slice);
  for (let d1 = lb; d1 <= 18; d1++) {
    if (d1 >= bestTotal) break;
    sol1.length = 0;
    phase1Search(twist, flip, slice, d1, -1);
    if (bestTotal <= 14) break;
    if (nodes > nodeBudget) break;
  }
  return bestSolution;
}

// The inverse cube state: position cp[i] holds cubie i, twisted back by co[i].
function inverseCube(c) {
  const inv = solvedCube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}

// A solution of the inverse cube, turned into a solution of the original:
// reverse the moves and invert each (quarter <-> counter-quarter).
function invertSolution(sol) {
  const out = [];
  for (let i = sol.length - 1; i >= 0; i--) {
    const m = sol[i];
    const power = m % 3;
    out.push(m - power + (power === 1 ? 1 : power === 0 ? 2 : 0));
  }
  return out;
}

const MOVE_NAMES = [];
for (const f of 'URFDLB') { MOVE_NAMES.push(f); MOVE_NAMES.push(f + '2'); MOVE_NAMES.push(f + "'"); }

const NODE_BUDGET = 24000000;

const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
for (const id of readdirSync(inputDir).sort()) {
  const text = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
  const cube = parseCube(text);
  let seed = 2166136261;
  for (let i = 0; i < text.length; i++) { seed ^= text.charCodeAt(i); seed = Math.imul(seed, 16777619); }
  let solution = solveCube(cube, NODE_BUDGET / 2, seed);
  const invSolution = solveCube(inverseCube(cube), NODE_BUDGET / 2, seed);
  if (invSolution !== null) {
    const flipped = invertSolution(invSolution);
    if (solution === null || flipped.length < solution.length) solution = flipped;
  }
  const out = solution === null ? '' : solution.map((m) => MOVE_NAMES[m]).join(' ');
  mkdirSync(join(outputDir, id), { recursive: true });
  const outFile = join(outputDir, id, 'solution.txt');
  writeFileSync(outFile, out + '\n');
  chmodSync(outFile, 0o644);
}
