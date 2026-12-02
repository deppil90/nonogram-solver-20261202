// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
//
// One program answers all ten instances of a set in a single run. Each
// instance is one nonogram: puzzle.txt holds "<width> <height>", then one
// line of block lengths per row, then one per column ("0" for an empty
// line). The answer is /output/<id>/solution.txt: '#' filled, '.' empty.
//
// Method: exact line solving (forward/backward dynamic programming over
// block placements, so every cell forced by a single line is settled),
// propagated to a fixed point across rows and columns; probing (trying
// each unknown cell both ways and keeping what is forced); then
// depth-first search branching on whole-line placements (the line with
// the fewest consistent placements first). Every puzzle drawn by the
// generator has at least one solution, and any grid satisfying every
// clue scores, so the search stops at the first solution found.
//
// Determinism: the search is budgeted in units of work (line solves and
// placements generated), never by the wall clock, so two runs on the
// same set write identical bytes. No randomness, no clock reads.
//
// Written from scratch for this entry. Plain JavaScript in a .ts file
// (erasable syntax only), Node 22 built-ins only, no dependencies.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Total work budget for the whole set, in line solves (plus one unit per
// placement generated while choosing a branch). The puzzles that solve
// need under 100,000 units between them; the rest of the budget is
// spread over the puzzles that do not, each capped, so a full run stays
// well inside the 60 s wall even on a slower sandbox.
const TOTAL_WORK = 400000;

// ---------------------------------------------------------------- parsing

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (s) => (s.trim() === '0' ? [] : s.trim().split(/\s+/).map(Number));
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

function lineClueOf(cells) {
  const out = [];
  let run = 0;
  for (const c of cells) {
    if (c === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function verifyGrid(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    if (!same(lineClueOf(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = [];
    for (let y = 0; y < H; y++) col.push(grid[y * W + x]);
    if (!same(lineClueOf(col), cols[x])) return false;
  }
  return true;
}

// ------------------------------------------------------- exact line solver
//
// solveLine settles, for one line, every cell that is the same in all
// placements of its blocks consistent with what is already known.
// Returns false when no placement fits (a contradiction).
//
// fwd[j][i]: the first j blocks fit inside cells [0, i).
// bwd[j][i]: blocks j..k-1 fit inside cells [i, L).
// A cell may stay empty when some split of the blocks fits around it;
// a cell must be filled when some block placed over it fits on both sides.
function solveLine(cells, blocks, out) {
  const L = cells.length;
  const k = blocks.length;
  const filledBefore = new Int32Array(L + 1);
  const emptyBefore = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    filledBefore[i + 1] = filledBefore[i] + (cells[i] === FILLED ? 1 : 0);
    emptyBefore[i + 1] = emptyBefore[i] + (cells[i] === EMPTY ? 1 : 0);
  }
  const hasFilled = (a, b) => filledBefore[b] - filledBefore[a] > 0;
  const hasEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] > 0;

  const fwd = [];
  for (let j = 0; j <= k; j++) fwd.push(new Uint8Array(L + 1));
  for (let i = 0; i <= L; i++) fwd[0][i] = hasFilled(0, i) ? 0 : 1;
  for (let j = 1; j <= k; j++) {
    const len = blocks[j - 1];
    for (let i = 0; i <= L; i++) {
      let ok = 0;
      if (i > 0 && fwd[j][i - 1] && cells[i - 1] !== FILLED) ok = 1;
      if (!ok) {
        const s = i - len;
        if (s >= 0 && !hasEmpty(s, i)) {
          if (j === 1) ok = fwd[0][s] ? 1 : 0;
          else if (s > 0 && cells[s - 1] !== FILLED && fwd[j - 1][s - 1]) ok = 1;
        }
      }
      fwd[j][i] = ok;
    }
  }
  if (!fwd[k][L]) return false;

  const bwd = [];
  for (let j = 0; j <= k; j++) bwd.push(new Uint8Array(L + 1));
  for (let i = 0; i <= L; i++) bwd[k][i] = hasFilled(i, L) ? 0 : 1;
  for (let j = k - 1; j >= 0; j--) {
    const len = blocks[j];
    for (let i = L; i >= 0; i--) {
      let ok = 0;
      if (i < L && cells[i] !== FILLED && bwd[j][i + 1]) ok = 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && !hasEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k][e] ? 1 : 0;
          else if (e < L && cells[e] !== FILLED && bwd[j + 1][e + 1]) ok = 1;
        }
      }
      bwd[j][i] = ok;
    }
  }

  const mustFill = new Uint8Array(L);
  const canEmpty = new Uint8Array(L);
  for (let c = 0; c < L; c++) {
    if (cells[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j][c] && bwd[j][c + 1]) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  for (let j = 0; j < k; j++) {
    const len = blocks[j];
    for (let s = 0; s + len <= L; s++) {
      const e = s + len;
      if (hasEmpty(s, e)) continue;
      const left = j === 0 ? fwd[0][s] : s > 0 && cells[s - 1] !== FILLED && fwd[j][s - 1];
      if (!left) continue;
      const right = j === k - 1 ? bwd[k][e] : e < L && cells[e] !== FILLED && bwd[j + 1][e + 1];
      if (!right) continue;
      for (let c = s; c < e; c++) mustFill[c] = 1;
    }
  }
  for (let c = 0; c < L; c++) {
    if (cells[c] !== UNKNOWN) {
      out[c] = cells[c];
      continue;
    }
    if (mustFill[c] && canEmpty[c]) out[c] = UNKNOWN;
    else if (mustFill[c]) out[c] = FILLED;
    else if (canEmpty[c]) out[c] = EMPTY;
    else return false;
  }
  return true;
}

// ------------------------------------------------------------ propagation
//
// Line solving to a fixed point over the whole grid. Only lines marked
// dirty are solved; a line becomes dirty when one of its cells changes,
// so a call that starts from a grid already at a fixed point only
// re-solves what a fresh change touches. With no dirty arrays given,
// every line starts dirty. Returns 'solved', 'stuck', 'contradiction',
// or 'over' (work budget spent).
function propagate(puzzle, grid, budget, dirtyRows = null, dirtyCols = null) {
  const { width: W, height: H, rows, cols } = puzzle;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  const line = new Int8Array(Math.max(W, H));
  const out = new Int8Array(Math.max(W, H));
  let changed = true;
  while (changed) {
    changed = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unk = 0;
      for (let x = 0; x < W; x++) {
        line[x] = grid[y * W + x];
        if (line[x] === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++budget.used > budget.max) return 'over';
      if (!solveLine(line.subarray(0, W), rows[y], out)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (out[x] !== line[x]) {
          grid[y * W + x] = out[x];
          colDirty[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) {
        line[y] = grid[y * W + x];
        if (line[y] === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++budget.used > budget.max) return 'over';
      if (!solveLine(line.subarray(0, H), cols[x], out)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (out[y] !== line[y]) {
          grid[y * W + x] = out[y];
          rowDirty[y] = 1;
          changed = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifyGrid(puzzle, grid) ? 'solved' : 'contradiction';
}

// ------------------------------------------------- placement enumeration
//
// All placements of a line's blocks consistent with its known cells,
// as arrays of block start positions, in increasing order. Stops once
// `cap` placements are found (so a caller can tell "at least cap").
// A placement is valid when every filled cell it skips over is covered
// by an earlier block, no block covers an empty cell, and the gaps
// between blocks hold no filled cell.
function enumeratePlacements(cells, blocks, cap, budget) {
  const L = cells.length;
  const k = blocks.length;
  const found = [];
  const starts = new Array(k);
  const minTail = new Array(k + 1).fill(0);
  for (let j = k - 1; j >= 0; j--) minTail[j] = minTail[j + 1] + blocks[j] + (j < k - 1 ? 1 : 0);
  const place = (j, lo) => {
    if (found.length >= cap) return;
    if (j === k) {
      for (let c = lo; c < L; c++) if (cells[c] === FILLED) return;
      found.push(starts.slice());
      budget.used += 1;
      return;
    }
    const len = blocks[j];
    const last = L - minTail[j];
    for (let s = lo; s <= last; s++) {
      let uncovered = false;
      for (let c = lo; c < s; c++) {
        if (cells[c] === FILLED) {
          uncovered = true;
          break;
        }
      }
      if (uncovered) break;
      let blocked = false;
      for (let c = s; c < s + len; c++) {
        if (cells[c] === EMPTY) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const e = s + len;
      if (e < L && cells[e] === FILLED) continue;
      starts[j] = s;
      place(j + 1, e + 1);
      if (found.length >= cap) return;
    }
  };
  place(0, 0);
  return found;
}

// Pick the branch: the unfinished line with the fewest consistent
// placements. Returns { kind: 'line', isRow, index, placements } when
// that count is small, otherwise { kind: 'cell', cell } for the first
// unknown cell of that line, so the search still makes progress.
function chooseBranch(puzzle, grid, budget) {
  const { width: W, height: H, rows, cols } = puzzle;
  const LINE_CAP = 33;
  // Candidate lines: the fewest unknown cells first — a line with few
  // unknowns is the one most likely to have few placements. Only the
  // six most constrained lines are enumerated, so choosing a branch
  // stays cheap next to the search itself.
  const candidates = [];
  const rowCells = new Int8Array(W);
  for (let y = 0; y < H; y++) {
    let unk = 0;
    for (let x = 0; x < W; x++) {
      rowCells[x] = grid[y * W + x];
      if (rowCells[x] === UNKNOWN) unk++;
    }
    if (unk > 0) candidates.push({ isRow: true, index: y, unk, cells: rowCells.slice(), blocks: rows[y] });
  }
  const colCells = new Int8Array(H);
  for (let x = 0; x < W; x++) {
    let unk = 0;
    for (let y = 0; y < H; y++) {
      colCells[y] = grid[y * W + x];
      if (colCells[y] === UNKNOWN) unk++;
    }
    if (unk > 0) candidates.push({ isRow: false, index: x, unk, cells: colCells.slice(), blocks: cols[x] });
  }
  candidates.sort((a, b) => a.unk - b.unk || (a.isRow === b.isRow ? a.index - b.index : a.isRow ? -1 : 1));
  let best = null;
  let bestCount = Infinity;
  for (const cand of candidates.slice(0, 6)) {
    const cap = Math.min(LINE_CAP, bestCount);
    const placements = enumeratePlacements(cand.cells, cand.blocks, cap, budget);
    if (placements.length < bestCount) {
      bestCount = placements.length;
      let firstUnknown = -1;
      for (let c = 0; c < cand.cells.length; c++) {
        if (cand.cells[c] === UNKNOWN) {
          firstUnknown = c;
          break;
        }
      }
      best = { isRow: cand.isRow, index: cand.index, placements, firstUnknown, count: placements.length };
    }
    if (bestCount <= 2) break;
  }
  if (!best) return null;
  if (best.count <= 32) {
    return { kind: 'line', isRow: best.isRow, index: best.index, placements: best.placements };
  }
  const cell = best.isRow
    ? best.index * W + best.firstUnknown
    : best.firstUnknown * W + best.index;
  return { kind: 'cell', cell };
}

function applyPlacement(grid, puzzle, branch, starts) {
  const { width: W, height: H, rows, cols } = puzzle;
  const blocks = branch.isRow ? rows[branch.index] : cols[branch.index];
  const L = branch.isRow ? W : H;
  const at = (c) => (branch.isRow ? branch.index * W + c : c * W + branch.index);
  let pos = 0;
  for (let j = 0; j < blocks.length; j++) {
    const s = starts[j];
    const e = s + blocks[j];
    for (let c = pos; c < s; c++) grid[at(c)] = EMPTY;
    for (let c = s; c < e; c++) grid[at(c)] = FILLED;
    pos = e + 1;
  }
  for (let c = pos; c < L; c++) grid[at(c)] = EMPTY;
}

// ---------------------------------------------------------------- probing
//
// Probing on `grid` (changed in place): line solving, then every unknown
// cell tried filled and empty. A value that contradicts is ruled out, so
// the other value is set (with everything its trial proved); the cells
// both trials agree on are set too. Repeats until a full pass moves
// nothing. Returns 'solved', 'stuck', 'contradiction', or 'over'.
function probe(puzzle, grid, budget) {
  const { width: W, height: H } = puzzle;
  let status = propagate(puzzle, grid, budget);
  if (status !== 'stuck') return status;
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      const y = (cell / W) | 0;
      const x = cell % W;
      const dirty = () => {
        const dr = new Uint8Array(H);
        const dc = new Uint8Array(W);
        dr[y] = 1;
        dc[x] = 1;
        return [dr, dc];
      };
      const trial = (value) => {
        const g = grid.slice();
        g[cell] = value;
        const [dr, dc] = dirty();
        return { grid: g, status: propagate(puzzle, g, budget, dr, dc) };
      };
      const a = trial(FILLED);
      if (budget.used > budget.max) return 'over';
      if (a.status === 'solved') {
        grid.set(a.grid);
        return 'solved';
      }
      if (a.status === 'over') return 'over';
      const b = trial(EMPTY);
      if (budget.used > budget.max) return 'over';
      if (b.status === 'over') return 'over';
      if (b.status === 'solved' && a.status === 'contradiction') {
        grid.set(b.grid);
        return 'solved';
      }
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      let changed = false;
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        changed = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        changed = true;
      } else {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          status = propagate(puzzle, grid, budget);
          if (status === 'over') return 'over';
          if (status !== 'stuck') return status;
        }
      }
      if (changed) moved = true;
    }
  }
  return 'stuck';
}

// One probing pass over the most constrained unknown cells (at most
// `maxCells` of them): each cell tried filled and empty, with the same
// deductions as probe. A single pass only — the search calls it again
// at the next node. Returns 'solved', 'stuck', 'contradiction', or
// 'over'. Every deduction it makes is forced, so a pass that finds
// nothing only costs work; it never misleads the search.
function probePass(puzzle, grid, budget, maxCells) {
  const { width: W, height: H } = puzzle;
  const rowUnk = new Int32Array(H);
  const colUnk = new Int32Array(W);
  const cells = [];
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] !== UNKNOWN) continue;
    const y = (i / W) | 0;
    const x = i % W;
    rowUnk[y]++;
    colUnk[x]++;
    cells.push(i);
  }
  cells.sort((a, b) => {
    const sa = rowUnk[(a / W) | 0] + colUnk[a % W];
    const sb = rowUnk[(b / W) | 0] + colUnk[b % W];
    return sa - sb || a - b;
  });
  let tried = 0;
  for (const cell of cells) {
    if (grid[cell] !== UNKNOWN) continue;
    if (tried >= maxCells) break;
    tried++;
    const y = (cell / W) | 0;
    const x = cell % W;
    const trial = (value) => {
      const g = grid.slice();
      g[cell] = value;
      const dr = new Uint8Array(H);
      const dc = new Uint8Array(W);
      dr[y] = 1;
      dc[x] = 1;
      return { grid: g, status: propagate(puzzle, g, budget, dr, dc) };
    };
    const a = trial(FILLED);
    if (budget.used > budget.max || a.status === 'over') return 'over';
    if (a.status === 'solved') {
      grid.set(a.grid);
      return 'solved';
    }
    const b = trial(EMPTY);
    if (budget.used > budget.max || b.status === 'over') return 'over';
    if (b.status === 'solved' && a.status === 'contradiction') {
      grid.set(b.grid);
      return 'solved';
    }
    if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
    if (a.status === 'contradiction') grid.set(b.grid);
    else if (b.status === 'contradiction') grid.set(a.grid);
    else {
      let changed = false;
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
          grid[i] = a.grid[i];
          changed = true;
        }
      }
      if (changed) {
        const status = propagate(puzzle, grid, budget);
        if (status === 'over') return 'over';
        if (status !== 'stuck') return status;
      }
    }
  }
  return 'stuck';
}

// ------------------------------------------------------------------ search
//
// Depth-first search: probe at shallow depths (line solving plus the
// probing above), then branch on whole-line placements (or one cell when
// every line is wide open). Stops at the first full solution.
// Returns { status, grid }.
function search(puzzle, grid, budget, depth = 0, dirtyRow = -1, dirtyCol = -1) {
  let status;
  if (dirtyRow >= 0 || dirtyCol >= 0) {
    const dr = new Uint8Array(puzzle.height);
    const dc = new Uint8Array(puzzle.width);
    if (dirtyRow >= 0) dr[dirtyRow] = 1;
    if (dirtyCol >= 0) dc[dirtyCol] = 1;
    status = propagate(puzzle, grid, budget, dr, dc);
    if (status === 'stuck') status = probePass(puzzle, grid, budget, depth === 1 ? 200 : 80);
  } else if (depth <= 1) {
    status = probe(puzzle, grid, budget);
  } else {
    status = propagate(puzzle, grid, budget);
  }
  if (status !== 'stuck') return { status, grid };
  if (budget.used > budget.max) return { status: 'over', grid };
  const branch = chooseBranch(puzzle, grid, budget);
  if (!branch) return { status: 'stuck', grid };
  if (budget.used > budget.max) return { status: 'over', grid };
  if (branch.kind === 'line') {
    for (const starts of branch.placements) {
      const next = grid.slice();
      applyPlacement(next, puzzle, branch, starts);
      const found = branch.isRow
        ? search(puzzle, next, budget, depth + 1, branch.index, -1)
        : search(puzzle, next, budget, depth + 1, -1, branch.index);
      if (found.status === 'solved') return found;
      if (found.status === 'over') return { status: 'over', grid };
      if (budget.used > budget.max) return { status: 'over', grid };
    }
    return { status: 'contradiction', grid };
  }
  for (const value of [FILLED, EMPTY]) {
    const next = grid.slice();
    next[branch.cell] = value;
    const y = (branch.cell / puzzle.width) | 0;
    const x = branch.cell % puzzle.width;
    const found = search(puzzle, next, budget, depth + 1, y, x);
    if (found.status === 'solved') return found;
    if (found.status === 'over') return { status: 'over', grid };
    if (budget.used > budget.max) return { status: 'over', grid };
  }
  return { status: 'contradiction', grid };
}

// ------------------------------------------------------------------ driver

function solveOne(puzzle, budget) {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  const found = search(puzzle, grid, budget);
  if (found.status === 'solved' && verifyGrid(puzzle, found.grid)) return found.grid;
  return grid;
}

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort();
  const jobs = ids.map((id) => {
    const puzzle = parsePuzzle(readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8'));
    return { id, puzzle, cells: puzzle.width * puzzle.height };
  });
  const order = jobs.slice().sort((a, b) => a.cells - b.cells);
  // Smallest first: bank the easy wins, leave the biggest share of the
  // remaining budget to the largest puzzles. Each puzzle may spend up to
  // 1.8x an equal share of what is left; what it does not spend rolls
  // over to the puzzles after it.
  const budget = { used: 0, max: TOTAL_WORK };
  const answers = new Map();
  for (let i = 0; i < order.length; i++) {
    const job = order[i];
    const remaining = order.length - i;
    let allowance = Math.floor(((TOTAL_WORK - budget.used) / remaining) * 1.8);
    // Large puzzles burn work without solving, so cap what any one of
    // them may spend; the saving keeps the whole run inside the wall.
    if (job.cells > 2500) allowance = Math.min(allowance, 60000);
    const savedMax = budget.max;
    budget.max = Math.min(savedMax, budget.used + allowance);
    const grid = solveOne(job.puzzle, budget);
    budget.max = savedMax;
    answers.set(job.id, grid);
  }
  for (const job of jobs) {
    mkdirSync(join(outputDir, job.id), { recursive: true });
    writeFileSync(join(outputDir, job.id, 'solution.txt'), gridText(job.puzzle, answers.get(job.id)));
  }
}

main();
