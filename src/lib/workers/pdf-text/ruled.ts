/**
 * The tables a page DRAWS (2026-12-27). Until then PDF to Word knew a table
 * only by its words standing in columns (`./table-grid`), which says nothing
 * of a table whose cells wrap, whose rows are few, or whose cells are merged;
 * most tables that people print have lines that say all of it.
 *
 * WHAT A GRID IS. Lines that touch are one group. A group with three upright
 * and three level edges or more is a grid; an edge is every line within
 * {@link NEAR} of one place. Between two slots of the grid there is a side
 * when at least half of it is drawn, and slots without a side between them
 * are one merged cell. Only ink makes an edge: never the rim of a coloured
 * cell, nor rules that run one way only.
 *
 * WHAT IT IS NOT. People draw lines for much else, and a page wrongly made
 * into a table is worse than a table left as it was. Each reason to refuse
 * is a function below, and a refused grid leaves today's reading alone.
 *
 * Everything is in poppler's `-bbox-layout` frame, as the words are.
 */
import { cellFills } from "./cell-fills";
import type { FlowBlock, FlowLine, FlowPage } from "./parse";
import {
  MAX_TABLE_CELLS,
  MAX_TABLE_CELLS_PER_PAGE,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_SLOTS_PER_PAGE,
} from "./table-grid";

/** x0, y0, x1, y1: points from the top left. */
export type DrawnBox = readonly [number, number, number, number];

/** A stroke, or a filled rectangle as thin as one, as a reader sees it. */
export interface DrawnLine {
  box: DrawnBox;
  /** How thick it is drawn, points. */
  width: number;
  /** RRGGBB, as it looks on white: a 20% black line is CCCCCC. */
  color: string;
  /** Its place in the order of painting. */
  op: number;
}

/** Drawing that is no such line: a fill, a curve, a slanted stroke. */
export interface DrawnMark {
  box: DrawnBox;
  op: number;
  /** RRGGBB, for a rectangle filled with one colour and laid on plainly. */
  color?: string;
  /** How much of it shows, 0 to 1; absent for all: nothing under it is seen. */
  alpha?: number;
  /** The part of `box` that is left open: a border drawn as one shape. */
  hole?: DrawnBox;
  /** Strokes only: it covers nothing. */
  outline?: true;
  /** A picture. It makes no chart, but no one knows its colours. */
  picture?: true;
}

export interface PageRules {
  lines: readonly DrawnLine[];
  marks: readonly DrawnMark[];
}

export interface CellSide {
  width: number;
  color: string;
}

/** A cell, over `rows` rows and `cols` columns; a side not drawn is null. */
export interface RuledCell {
  row: number;
  col: number;
  rows: number;
  cols: number;
  top: CellSide | null;
  left: CellSide | null;
  bottom: CellSide | null;
  right: CellSide | null;
  /** RRGGBB; absent for white, null for what is no one colour. */
  fill?: string | null;
}

/** Column k runs from `xs[k]` to `xs[k + 1]`, row r from `ys[r]`. */
export interface RuledGrid {
  xs: readonly number[];
  ys: readonly number[];
  /** Row by row, from the left. Together they cover every slot once. */
  cells: readonly RuledCell[];
}

export interface RuledTable {
  grid: RuledGrid;
  /** The words of each cell, parallel to `grid.cells`: in poppler's blocks. */
  blocks: readonly (readonly FlowBlock[])[];
}

/** A row of a table that the words alone made of the page. */
export interface WordRow {
  table: number;
  /** How many columns it has words in. */
  columns: number;
  /** Its middle. */
  x: number;
  y: number;
}

/** Lines this close, points, touch; gaps no wider are no gaps. */
const NEAR = 3;
/** Pieces no further apart than this lie on one line. */
const SAME_LINE = 0.6;
/** A shorter line is a tick or a corner, points. */
const MIN_LENGTH = 8;
/** So much of a side must be drawn. */
const DRAWN_SHARE = 0.5;
const MIN_EDGES = 3;
/** More lines than this on one page are a drawing. */
const MAX_LINES = 4_000;
/** So many slots with marks on them are a drawing. */
const MAX_LOOKED = 1_000_000;
/** A mark over this much of a cell is its shading. */
const SHADED_SHARE = 0.85;
/** So many words may stand across a line: a table is not refused for one. */
const MAX_ACROSS_SHARE = 0.02;

interface Piece {
  from: number;
  to: number;
  width: number;
  color: string;
}

/** Everything drawn on one straight line without a gap. */
interface Rule {
  /** Where it stands: a level line's y, an upright one's x. */
  at: number;
  from: number;
  to: number;
  pieces: Piece[];
  /** The last operator that paints a part of it. */
  op: number;
}

/** Lines of one direction, their pieces put end to end. */
function joined(lines: readonly DrawnLine[], upright: boolean): Rule[] {
  const [a, b] = upright ? [1, 0] : [0, 1];
  const parts = lines
    .map(({ box, width, color, op }) => ({
      at: (box[b]! + box[b + 2]!) / 2,
      from: box[a]!,
      to: box[a + 2]!,
      width,
      color,
      op,
    }))
    .sort((p, q) => p.at - q.at);
  const out: Rule[] = [];
  for (let i = 0; i < parts.length;) {
    const { at } = parts[i]!;
    let end = i + 1;
    while (end < parts.length && parts[end]!.at - at <= SAME_LINE) end += 1;
    let rule: Rule | null = null;
    for (const p of parts.slice(i, end).sort((p, q) => p.from - q.from)) {
      const { from, to, width, color, op } = p;
      if (!rule || from > rule.to + NEAR) {
        rule = { at, from, to, pieces: [], op };
        out.push(rule);
      }
      rule.to = Math.max(rule.to, to);
      rule.op = Math.max(rule.op, op);
      const last = rule.pieces.at(-1);
      if (last && last.color === color && Math.abs(last.width - width) < 0.05)
        last.to = Math.max(last.to, to);
      else rule.pieces.push({ from, to, width, color });
    }
    i = end;
  }
  return out.filter((r) => r.to - r.from >= MIN_LENGTH);
}

interface Group {
  level: Rule[];
  upright: Rule[];
}

/** The lines in groups that touch. `level` is in order of `at`. */
function groups(level: readonly Rule[], upright: readonly Rule[]): Group[] {
  const parent = Array.from(
    { length: level.length + upright.length },
    (_, i) => i,
  );
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  upright.forEach((v, j) => {
    let lo = 0;
    for (let hi = level.length; lo < hi;) {
      const mid = (lo + hi) >> 1;
      if (level[mid]!.at < v.from - NEAR) lo = mid + 1;
      else hi = mid;
    }
    for (; lo < level.length && level[lo]!.at <= v.to + NEAR; lo++) {
      const h = level[lo]!;
      if (v.at >= h.from - NEAR && v.at <= h.to + NEAR)
        parent[root(lo)] = root(level.length + j);
    }
  });
  const out = new Map<number, Group>();
  const of = (i: number) => {
    const key = root(i);
    let group = out.get(key);
    if (!group) out.set(key, (group = { level: [], upright: [] }));
    return group;
  };
  level.forEach((h, i) => of(i).level.push(h));
  upright.forEach((v, j) => of(level.length + j).upright.push(v));
  return [...out.values()];
}

/** Places within {@link NEAR} of the first of them are one edge: their mean. */
function edgesOf(rules: readonly Rule[]): number[] {
  const out: { first: number; sum: number; n: number }[] = [];
  for (const at of rules.map((r) => r.at).sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && at - last.first <= NEAR) {
      last.sum += at;
      last.n += 1;
    } else out.push({ first: at, sum: at, n: 1 });
  }
  return out.map((e) => e.sum / e.n);
}

/** A table open at its sides ends where the lines across it end. */
function withOpenEnds(edges: number[], across: readonly Rule[]): number[] {
  let from = Infinity;
  let to = -Infinity;
  for (const r of across) {
    from = Math.min(from, r.from);
    to = Math.max(to, r.to);
  }
  return [
    ...(from < edges[0]! - MIN_LENGTH ? [from] : []),
    ...edges,
    ...(to > edges[edges.length - 1]! + MIN_LENGTH ? [to] : []),
  ];
}

/** The part of the grid `at` is in: the last whose start is not past it. */
function partOf(edges: readonly number[], at: number): number {
  let lo = 0;
  let hi = edges.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (edges[mid]! <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The rules that stand on each edge. */
function onEdges(edges: readonly number[], rules: readonly Rule[]): Rule[][] {
  const out: Rule[][] = edges.map(() => []);
  for (const rule of rules) {
    const k = partOf(edges, rule.at);
    const near = rule.at - edges[k]! <= edges[k + 1]! - rule.at ? k : k + 1;
    if (Math.abs(edges[near]! - rule.at) <= NEAR) out[near]!.push(rule);
  }
  for (const on of out) on.sort((a, b) => a.from - b.from);
  return out;
}

/** The side from `lo` to `hi` on an edge, when enough of it is drawn. */
function sideOf(on: readonly Rule[], lo: number, hi: number): CellSide | null {
  let drawn = 0;
  let end = lo;
  let longest = 0;
  let side: CellSide | null = null;
  for (const rule of on) {
    if (rule.from >= hi) break;
    if (rule.to <= lo) continue;
    drawn += Math.max(0, Math.min(hi, rule.to) - Math.max(end, rule.from));
    end = Math.max(end, rule.to);
    for (const { from, to, width, color } of rule.pieces) {
      const shared = Math.min(hi, to) - Math.max(lo, from);
      if (shared <= longest) continue;
      longest = shared;
      side = { width, color };
    }
  }
  return drawn >= DRAWN_SHARE * (hi - lo) ? side : null;
}

interface Grid extends RuledGrid {
  cells: RuledCell[];
  /** The cell over each slot, row by row. */
  slots: number[];
  box: DrawnBox;
  /** The last operator that paints a line of it. */
  op: number;
}

/** The cells a group's lines make, or null when they make no grid of them. */
function gridOf({ level, upright }: Group): Grid | null {
  let xs = edgesOf(upright);
  let ys = edgesOf(level);
  if (xs.length < MIN_EDGES || ys.length < MIN_EDGES) return null;
  xs = withOpenEnds(xs, level);
  ys = withOpenEnds(ys, upright);
  const nx = xs.length - 1;
  const ny = ys.length - 1;
  if (nx > MAX_TABLE_COLUMNS || nx * ny > MAX_TABLE_SLOTS_PER_PAGE) return null;

  const levelOn = onEdges(ys, level);
  const uprightOn = onEdges(xs, upright);
  const parent = Array.from({ length: nx * ny }, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  for (let r = 0; r < ny; r++)
    for (let c = 0; c < nx; c++) {
      const slot = r * nx + c;
      if (c + 1 < nx && !sideOf(uprightOn[c + 1]!, ys[r]!, ys[r + 1]!))
        parent[root(slot + 1)] = root(slot);
      if (r + 1 < ny && !sideOf(levelOn[r + 1]!, xs[c]!, xs[c + 1]!))
        parent[root(slot + nx)] = root(slot);
    }

  const index = new Map<number, number>();
  const slots: number[] = [];
  const sizes: number[] = [];
  const cells: RuledCell[] = [];
  for (let slot = 0; slot < nx * ny; slot++) {
    const key = root(slot);
    const row = Math.floor(slot / nx);
    const col = slot % nx;
    let k = index.get(key);
    if (k === undefined) {
      index.set(key, (k = cells.length));
      sizes.push(0);
      const none = { top: null, left: null, bottom: null, right: null };
      cells.push({ row, col, rows: 1, cols: 1, ...none });
    }
    slots.push(k);
    sizes[k]! += 1;
    const cell = cells[k]!;
    // Rows come in order; a slot further left makes it no rectangle.
    if (col < cell.col) return null;
    cell.rows = Math.max(cell.rows, row - cell.row + 1);
    cell.cols = Math.max(cell.cols, col - cell.col + 1);
  }
  if (cells.some((c, k) => c.rows * c.cols !== sizes[k])) return null;
  if (cells.length > MAX_TABLE_CELLS) return null;
  for (const c of cells) {
    const [x0, x1] = [xs[c.col]!, xs[c.col + c.cols]!];
    const [y0, y1] = [ys[c.row]!, ys[c.row + c.rows]!];
    c.top = sideOf(levelOn[c.row]!, x0, x1);
    c.bottom = sideOf(levelOn[c.row + c.rows]!, x0, x1);
    c.left = sideOf(uprightOn[c.col]!, y0, y1);
    c.right = sideOf(uprightOn[c.col + c.cols]!, y0, y1);
  }
  let op = 0;
  for (const rule of [...level, ...upright]) op = Math.max(op, rule.op);
  return { xs, ys, cells, slots, box: [xs[0]!, ys[0]!, xs[nx]!, ys[ny]!], op };
}

const slotAt = (grid: Grid, x: number, y: number) =>
  partOf(grid.ys, y) * (grid.xs.length - 1) + partOf(grid.xs, x);

/** Is this place inside `box`? A word is where its middle is. */
export const holds = (box: DrawnBox, x: number, y: number) =>
  x > box[0] && x < box[2] && y > box[1] && y < box[3];

export const middleOf = (b: {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}) => [(b.xMin + b.xMax) / 2, (b.yMin + b.yMax) / 2] as const;

/** `line` with only `words` of it, which are some of its own. */
export function lineWith(line: FlowLine, words: FlowLine["words"]): FlowLine {
  if (words.length === line.words.length) return line;
  const out = {
    ...line,
    words,
    xMin: Infinity,
    xMax: -Infinity,
    yMin: Infinity,
    yMax: -Infinity,
  };
  for (const w of words) {
    out.xMin = Math.min(out.xMin, w.xMin);
    out.xMax = Math.max(out.xMax, w.xMax);
    out.yMin = Math.min(out.yMin, w.yMin);
    out.yMax = Math.max(out.yMax, w.yMax);
  }
  return out;
}

/** Each cell's words, a word where its middle is; null when lines cut them. */
function wordsIn(grid: Grid, page: FlowPage): FlowBlock[][] | null {
  const { xs, cells, slots, box } = grid;
  const out: FlowBlock[][] = cells.map(() => []);
  let all = 0;
  let across = 0;
  for (const block of page.blocks) {
    const mine = new Map<number, FlowLine[]>();
    for (const line of block.lines) {
      const parts = new Map<number, FlowLine["words"][number][]>();
      for (const word of line.words) {
        const [x, y] = middleOf(word);
        if (!holds(box, x, y)) continue;
        const k = slots[slotAt(grid, x, y)]!;
        const { col, cols, left, right } = cells[k]!;
        all += 1;
        // Across a level line says nothing: a line's box is taller than its
        // letters, and in a tight table it always stands over the line.
        if (
          (left && word.xMin < xs[col]! - NEAR) ||
          (right && word.xMax > xs[col + cols]! + NEAR)
        )
          across += 1;
        const part = parts.get(k);
        if (part) part.push(word);
        else parts.set(k, [word]);
      }
      for (const [k, words] of parts) {
        const lines = mine.get(k);
        const cut = lineWith(line, words);
        if (lines) lines.push(cut);
        else mine.set(k, [cut]);
      }
    }
    for (const [k, lines] of mine) out[k]!.push({ ...block, lines });
  }
  return all === 0 || across > MAX_ACROSS_SHARE * all ? null : out;
}

/**
 * Hardly a cell with words in it: a drawing with a label or two, or a frame.
 * Labels alone, in the first column, are a form to be filled in.
 */
function isEmpty(grid: Grid, blocks: readonly FlowBlock[][]): boolean {
  const filled = grid.cells.filter((_, k) => blocks[k]!.length > 0);
  const least = Math.min(grid.xs.length, grid.ys.length) - 1;
  if (filled.length < Math.max(2, least)) return true;
  const { col } = filled[0]!;
  return col > 0 && filled.every((c) => c.col === col);
}

/**
 * Do the words alone say more than the lines? Two nearly full rows of theirs
 * inside one drawn row: only some of the rows are ruled. Or a table of theirs
 * that goes on outside the grid, which would cut it in two.
 */
function saysLessThanWords(
  grid: Grid,
  blocks: readonly FlowBlock[][],
  rows: readonly WordRow[],
): boolean {
  const { ys, cells } = grid;
  const inside = new Set<number>();
  const outside = new Set<number>();
  const fullIn = new Map<number, number>();
  const filled = ys.map(() => 0);
  cells.forEach((c, k) => {
    if (blocks[k]!.length === 0) return;
    for (let r = c.row; r < c.row + c.rows; r++) filled[r]! += 1;
  });
  for (const { table, columns, x, y } of rows) {
    if (!holds(grid.box, x, y)) {
      outside.add(table);
      continue;
    }
    inside.add(table);
    const r = partOf(ys, y);
    if (columns * 3 >= filled[r]! * 2) fullIn.set(r, (fullIn.get(r) ?? 0) + 1);
  }
  return (
    [...fullIn.values()].some((n) => n > 1) ||
    [...inside].some((table) => outside.has(table))
  );
}

/** Text of so many lines, so many words to a line, is a page's and no cell's. */
const RUNNING_LINES = 10;
const RUNNING_WORDS = 5;
/** A row with more of the words than this holds the page. */
const MOST_WORDS = 0.8;
/** Lines whose middles are further apart stand one under the other, points. */
const NEXT_LINE = 4;

/**
 * A page set in a frame: one row holds nearly all the words, as running text
 * in two cells or more. A contract in two languages has its text in many rows.
 */
function isFramedPage(grid: Grid, blocks: readonly FlowBlock[][]): boolean {
  let all = 0;
  const running = new Map<number, { cells: number; words: number }>();
  grid.cells.forEach(({ row }, k) => {
    const lines = blocks[k]!.flatMap((b) => b.lines);
    let words = 0;
    for (const l of lines) words += l.words.length;
    all += words;
    let rows = 0;
    let last = -Infinity;
    for (const y of lines.map((l) => middleOf(l)[1]).sort((a, b) => a - b))
      if (y - last > NEXT_LINE) {
        rows += 1;
        last = y;
      }
    if (rows < RUNNING_LINES || words < RUNNING_WORDS * rows) return;
    const known = running.get(row) ?? { cells: 0, words: 0 };
    known.cells += 1;
    known.words += words;
    running.set(row, known);
  });
  return [...running.values()].some(
    (r) => r.cells > 1 && r.words > MOST_WORDS * all,
  );
}

/** Where a cell stands. */
const cellBox = (
  { xs, ys }: RuledGrid,
  { row, col, rows, cols }: RuledCell,
): DrawnBox => [xs[col]!, ys[row]!, xs[col + cols]!, ys[row + rows]!];

/** The slots `box` may reach, each as the cell it is a part of. */
function* slotsUnder(
  { xs, ys, slots, box }: Grid,
  [x0, y0, x1, y1]: DrawnBox,
): Generator<number> {
  if (x0 >= box[2] || x1 <= box[0] || y0 >= box[3] || y1 <= box[1]) return;
  const nx = xs.length - 1;
  for (let r = partOf(ys, y0); r <= partOf(ys, y1); r++)
    for (let c = partOf(xs, x0); c <= partOf(xs, x1); c++)
      yield slots[r * nx + c]!;
}

/**
 * A chart, or a grid that is painted over. A bar or a curve lies partly in
 * two cells or more; a cell's shading fills its cell, and a tick or a drawing
 * in a cell stays inside it.
 */
function isDrawnOver(grid: Grid, marks: readonly DrawnMark[]): boolean {
  const { cells, box } = grid;
  let looked = 0;
  return marks.some((mark) => {
    if (mark.picture) return false;
    const [x0, y0, x1, y1] = mark.box;
    if (
      mark.color !== undefined &&
      mark.alpha === undefined &&
      !mark.hole &&
      mark.op > grid.op &&
      x0 <= box[0] + 1 &&
      y0 <= box[1] + 1 &&
      x1 >= box[2] - 1 &&
      y1 >= box[3] - 1
    )
      return true;
    const partly = new Set<number>();
    const seen = new Set<number>();
    for (const k of slotsUnder(grid, mark.box)) {
      looked += 1;
      if (looked > MAX_LOOKED) return true;
      if (seen.has(k)) continue;
      seen.add(k);
      const [left, top, right, bottom] = cellBox(grid, cells[k]!);
      const wide = Math.min(x1, right) - Math.max(x0, left);
      const tall = Math.min(y1, bottom) - Math.max(y0, top);
      if (
        wide > NEAR &&
        tall > NEAR &&
        wide * tall < SHADED_SHARE * (right - left) * (bottom - top)
      )
        partly.add(k);
      if (partly.size > 1) return true;
    }
    return false;
  });
}

const overlap = (a: DrawnBox, b: DrawnBox) =>
  a[0] < b[2] - 1 && a[2] > b[0] + 1 && a[1] < b[3] - 1 && a[3] > b[1] + 1;
const area = (b: DrawnBox) => (b[2] - b[0]) * (b[3] - b[1]);

/**
 * The tables `rules` draw on `page`, from the top. `rows` are those the words
 * alone made. Of two grids, one in a cell of the other, the outer one counts.
 */
export function ruledTables(
  rules: PageRules,
  page: FlowPage,
  rows: readonly WordRow[],
): RuledTable[] {
  const isLevel = ({ box }: DrawnLine) => box[2] - box[0] > box[3] - box[1];
  const level = joined(rules.lines.filter(isLevel), false);
  const upright = joined(
    rules.lines.filter((l) => !isLevel(l)),
    true,
  );
  let drawn = 0;
  for (const rule of [...level, ...upright]) drawn += rule.pieces.length;
  if (drawn > MAX_LINES) return [];
  const grids = groups(level, upright)
    .map(gridOf)
    .filter((g) => g !== null)
    .sort((a, b) => area(b.box) - area(a.box));
  const found: { grid: Grid; blocks: FlowBlock[][] }[] = [];
  let slots = 0;
  let cells = 0;
  for (const grid of grids) {
    if (found.some((f) => overlap(f.grid.box, grid.box))) continue;
    if (
      slots + grid.slots.length > MAX_TABLE_SLOTS_PER_PAGE ||
      cells + grid.cells.length > MAX_TABLE_CELLS_PER_PAGE
    )
      continue;
    const blocks = wordsIn(grid, page);
    if (
      !blocks ||
      isEmpty(grid, blocks) ||
      saysLessThanWords(grid, blocks, rows) ||
      isFramedPage(grid, blocks) ||
      isDrawnOver(grid, rules.marks)
    )
      continue;
    slots += grid.slots.length;
    cells += grid.cells.length;
    const fills = cellFills(
      grid.cells.map((c) => cellBox(grid, c)),
      rules.marks,
      (box) => slotsUnder(grid, box),
    );
    grid.cells.forEach((cell, k) => {
      const fill = fills[k];
      if (fill !== undefined) cell.fill = fill;
    });
    found.push({ grid, blocks });
  }
  return found
    .sort((a, b) => a.grid.box[1] - b.grid.box[1])
    .map(({ grid: { xs, ys, cells }, blocks }) => ({
      grid: { xs, ys, cells },
      blocks,
    }));
}
