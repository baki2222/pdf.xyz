/**
 * A Word table with the PDF's own grid (2026-12-27): its columns as wide and
 * its rows as high as they are drawn, its merged cells merged, each side of a
 * cell as thick and in the colour it is drawn in, and none where none is.
 *
 * `../pdf-text/ruled` finds the grid and `../pdf-text/ruled-flow` puts the
 * words in it; this module only says how Word is to be told. The rules:
 *
 *  - WIDTHS are the PDF's, all made smaller together where the Word page has
 *    less room. The table is never wider than that.
 *  - NO WORD IS CUT. Word breaks a word that is wider than its cell in the
 *    middle, and its letters can be a little wider than the PDF's. Where one
 *    would not fit, the white at the sides of every cell gives way first,
 *    then columns with room to spare, and last the letters of the table.
 *  - TEXT stands in its cell where the PDF has it, as far as Word has a name
 *    for the place: at the right or in the middle when every line of the cell
 *    does, else at the left; in the middle or at the foot of a tall cell. The
 *    white over the text is the least the table has anywhere.
 *  - SHADING is the cell's one colour, where it has one. White words in a cell
 *    that has none (a gradient, a picture behind them) take Word's own black:
 *    on a white page no one would see them.
 */
import { colourLum, NEAR_WHITE_LUM } from "@/lib/pdf/form-detect-paths";
import type { FlowPiece } from "../pdf-text/flow";
import type { CellSide, RuledCell, RuledGrid } from "../pdf-text/ruled";
import type { DocxRunStyle } from "./docx-run-style";
import {
  CELL_MARGIN_PT,
  cellLines,
  isOneFigure,
  isSideways,
  MIN_CELL_MARGIN_PT,
  WIDTH_SLACK,
  type CellLine,
} from "./docx-table-columns";

/** One `w:tc`: a cell, or the part of one that goes on in a lower row. */
export interface DrawnCell {
  /** Its first column, and how many it is over. */
  col: number;
  cols: number;
  /** A cell over several rows starts in one and goes on in the others. */
  merge?: "start" | "on";
  align?: "center" | "right";
  vertical?: "center" | "bottom";
  /** What is drawn on each side; absent in the plain grid. */
  sides?: Pick<RuledCell, "top" | "left" | "bottom" | "right">;
  /** RRGGBB, for a cell that is not white. */
  fill?: string;
}

/** What a table has besides its columns and its runs. */
export interface DrawnTable {
  /** Each row's height without `marginTop` and its line: at least so high. */
  heights: number[];
  /** White over every cell's text, twips. */
  marginTop: number;
  /** Row by row, from the left. */
  cells: DrawnCell[][];
}

/** A row of the flow: its cells' words, and which column each starts in. */
export interface DrawnRow {
  col: readonly number[];
  pieces: readonly (readonly FlowPiece[])[];
  styles?: readonly (readonly (DocxRunStyle | null)[])[];
}

export interface DrawnLayout {
  columns: number[];
  /** White on each side of a cell's text, twips. */
  cellMargin: number;
  /** Every letter's size is multiplied by it; 1 unless words did not fit. */
  scale: number;
  drawn: DrawnTable;
}

const TWIPS = 20;
/** The least white a tight table keeps beside its text, points. */
const LEAST_WHITE = 1;
/** Two places this close are the same place, points. */
const SAME = 3;
/** Text this much further in than the table's own is set there on purpose. */
const SET_IN = 4;
/** Word's line is at most so much higher than the letters' box. */
const LINE_GROWS = 0.12;
/** An empty column keeps this between its margins, points. */
const EMPTY_COLUMN = 4;

const sum = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0);
const spread = (xs: readonly number[]) => Math.max(...xs) - Math.min(...xs);

interface Filled {
  cell: RuledCell;
  lines: CellLine[];
  /** The widest text Word must not break, points. */
  hard: number;
  /** White between its text and its sides, points. */
  left: number[];
  right: number[];
  above: number;
  below: number;
  height: number;
}

/** The words of a cell, a paragraph at a time: each starts with a line feed. */
function paragraphsOf(
  pieces: readonly FlowPiece[],
  styles: readonly (DocxRunStyle | null)[] | undefined,
) {
  const out: { pieces: FlowPiece[]; styles: (DocxRunStyle | null)[] }[] = [];
  pieces.forEach((piece, k) => {
    if (k === 0 || piece.text.startsWith("\n"))
      out.push({ pieces: [], styles: [] });
    const last = out[out.length - 1]!;
    last.pieces.push(piece);
    last.styles.push(styles?.[k] ?? null);
  });
  return out;
}

function filledCells(grid: RuledGrid, rows: readonly DrawnRow[]): Filled[] {
  const { xs, ys } = grid;
  const starts = new Map(grid.cells.map((c) => [`${c.row} ${c.col}`, c]));
  return rows.flatMap((row, r) => {
    const sideways = isSideways(row.pieces.flat());
    return row.col.flatMap((col, k): Filled[] => {
      const cell = starts.get(`${r} ${col}`)!;
      const pieces = row.pieces[k]!;
      if (pieces.length === 0) return [];
      const lines: CellLine[] = [];
      let hard = 0;
      for (const p of paragraphsOf(pieces, row.styles?.[k])) {
        const whole = isOneFigure(p.pieces.map((q) => q.text).join(""));
        for (const line of cellLines(p.pieces, p.styles, sideways)) {
          lines.push(line);
          hard = Math.max(hard, whole ? line.width : line.word);
        }
      }
      let top = Infinity;
      let bottom = -Infinity;
      for (const { box } of pieces) {
        top = Math.min(top, box[1]);
        bottom = Math.max(bottom, box[3]);
      }
      return [
        {
          cell,
          lines,
          hard: hard * (1 + WIDTH_SLACK),
          left: lines.map((l) => l.x0 - xs[cell.col]!),
          right: lines.map((l) => xs[cell.col + cell.cols]! - l.x1),
          above: top - ys[cell.row]!,
          below: ys[cell.row + cell.rows]! - bottom,
          height: bottom - top,
        },
      ];
    });
  });
}

/** How wide each column must be for `hard` text and `margin` at its sides. */
function needsOf(
  widths: readonly number[],
  filled: readonly Filled[],
  margin: number,
): number[] {
  const need = widths.map((w) => Math.min(w, EMPTY_COLUMN + 2 * margin));
  const spans: Filled[] = [];
  for (const f of filled) {
    if (f.cell.cols > 1) spans.push(f);
    else need[f.cell.col] = Math.max(need[f.cell.col]!, f.hard + 2 * margin);
  }
  for (const { cell, hard } of spans) {
    const under = widths
      .slice(cell.col, cell.col + cell.cols)
      .map((w, k) => Math.max(w, need[cell.col + k]!));
    const short = hard + 2 * margin - sum(under);
    if (short <= 0) continue;
    const last = cell.col + cell.cols - 1;
    need[last] = under[under.length - 1]! + short;
  }
  return need;
}

/** Widths that hold every word, and what gave way for them. */
function fitted(
  drawn: readonly number[],
  filled: readonly Filled[],
  white: number,
): { widths: number[]; margin: number; scale: number } {
  const fits = (margin: number) =>
    needsOf(drawn, filled, margin).every((n, k) => n <= drawn[k]! + 1e-6);
  if (fits(white)) return { widths: [...drawn], margin: white, scale: 1 };
  const least = Math.min(white, MIN_CELL_MARGIN_PT);
  // As much of the white as the words leave, to a tenth of a point.
  for (let m = Math.floor(white * 10) / 10; m > least; m -= 0.1)
    if (fits(m)) return { widths: [...drawn], margin: m, scale: 1 };
  if (fits(least)) return { widths: [...drawn], margin: least, scale: 1 };

  const need = needsOf(drawn, filled, least);
  const total = sum(drawn);
  if (sum(need) <= total) {
    const short = sum(need.map((n, k) => Math.max(0, n - drawn[k]!)));
    const spare = drawn.map((w, k) => Math.max(0, w - need[k]!));
    const share = short / Math.max(sum(spare), 1e-9);
    return {
      widths: drawn.map((w, k) =>
        need[k]! > w ? need[k]! : w - spare[k]! * share,
      ),
      margin: least,
      scale: 1,
    };
  }
  const sides = 2 * least * drawn.length;
  const scale = Math.max(0, total - sides) / Math.max(sum(need) - sides, 1e-9);
  return {
    widths: need.map((n) => (n - 2 * least) * scale + 2 * least),
    margin: least,
    scale,
  };
}

/** Whole twips whose sums are the widths' own, each at least one. */
function inTwips(widths: readonly number[]): number[] {
  let at = 0;
  let done = 0;
  return widths.map((w) => {
    at += w;
    const twips = Math.max(1, Math.round(at * TWIPS) - done);
    done += twips;
    return twips;
  });
}

/** Is each line as far from one side as from the other? */
const isEven = ({ left, right }: Filled) =>
  left.every((l, k) => Math.abs(l - right[k]!) <= SAME);

/** Where the cell's lines stand between its sides, when all of them agree. */
function alignOf(f: Filled, white: number): DrawnCell["align"] {
  const { left, right } = f;
  if (isEven(f) && Math.max(...left) > white + SET_IN) return "center";
  if (
    spread(right) <= 2 &&
    Math.max(...right) <= Math.max(white + SET_IN, 2 * CELL_MARGIN_PT) &&
    Math.min(...left) > Math.max(...right) + 2 * SAME
  )
    return "right";
  return undefined;
}

/**
 * How each cell's text is set. The widest word of a centred column, its
 * heading often, fills its cell: it is as far from both sides as every text
 * is, and only the cells under it say that it is centred.
 */
function alignments(filled: readonly Filled[], white: number) {
  const out = new Map(filled.map((f) => [f, alignOf(f, white)]));
  const columns = new Map<string, Filled[]>();
  for (const f of filled) {
    const key = `${f.cell.col} ${f.cell.cols}`;
    columns.set(key, [...(columns.get(key) ?? []), f]);
  }
  for (const column of columns.values()) {
    const open = column.filter((f) => !out.get(f) && isEven(f));
    const centred = column.filter((f) => out.get(f) === "center");
    if (centred.length > 0 && centred.length + open.length === column.length)
      for (const f of open) out.set(f, "center");
  }
  return out;
}

/** `row`: the cells that start in the same row. */
function verticalOf(
  f: Filled,
  top: number,
  row: readonly Filled[],
): DrawnCell["vertical"] {
  // Beside a shorter text that starts as high, the row starts at the top.
  const level = row.some(
    (o) => Math.abs(o.above - f.above) <= 2 && o.below > f.below + SET_IN,
  );
  if (!level && f.above > top + SET_IN && Math.abs(f.above - f.below) <= SET_IN)
    return "center";
  if (f.above > top + 2 * SET_IN && f.below < f.above / 2) return "bottom";
  return undefined;
}

/**
 * How Word is to draw `grid` with the words of `rows`, one for each row of
 * it. `roomFor` says how wide a table may be whose cells have so much white
 * at their sides. With `sides` false every line of it is the same, for a
 * file that would be too large.
 */
export function drawnTableLayout(
  grid: RuledGrid,
  rows: readonly DrawnRow[],
  roomFor: (margin: number) => number,
  sides = true,
): DrawnLayout {
  const { xs, ys } = grid;
  const filled = filledCells(grid, rows);
  const sideways = isSideways(rows.flatMap((r) => r.pieces.flat()));
  const least = (of: (f: Filled) => number) =>
    filled.reduce((m, f) => Math.min(m, of(f)), Infinity);
  const inset = least((f) => Math.min(...f.left));
  const white = Math.min(CELL_MARGIN_PT, Math.max(LEAST_WHITE, inset));
  const widths = xs.slice(1).map((x, k) => x - xs[k]!);
  const shrink = Math.min(1, roomFor(white) / sum(widths));
  const {
    widths: fit,
    margin,
    scale,
  } = fitted(
    widths.map((w) => w * shrink),
    filled,
    white,
  );
  // Its rows are no higher for it: Word's own lines take some of the white.
  const top = Math.max(
    0,
    least((f) => Math.min(f.above, f.above + f.below - LINE_GROWS * f.height)),
  );
  const aligned = alignments(filled, white);
  const cells: DrawnCell[][] = ys.slice(1).map(() => []);
  const byCell = new Map(filled.map((f) => [f.cell, f]));
  const inRow = ys.map((): Filled[] => []);
  for (const f of filled) inRow[f.cell.row]!.push(f);
  for (const cell of grid.cells) {
    const f = sideways ? undefined : byCell.get(cell);
    const align = f && aligned.get(f);
    const vertical = f && verticalOf(f, top, inRow[cell.row]!);
    for (let r = cell.row; r < cell.row + cell.rows; r++)
      cells[r]!.push({
        col: cell.col,
        cols: cell.cols,
        ...(cell.rows > 1
          ? { merge: r === cell.row ? ("start" as const) : ("on" as const) }
          : {}),
        ...(align ? { align } : {}),
        ...(vertical ? { vertical } : {}),
        ...(sides ? { sides: cell } : {}),
        ...(cell.fill ? { fill: cell.fill } : {}),
      });
  }
  for (const row of cells) row.sort((a, b) => a.col - b.col);
  // Word puts a cell's upper margin and its line on top of the least height
  // of a row (measured in desktop Word: 36.0 points for a row of 35.25).
  const line = ys.slice(1).map(() => 0);
  for (const { row, top: side } of grid.cells)
    line[row] = Math.max(line[row]!, side?.width ?? 0);
  const marginTop = Math.floor((filled.length > 0 ? top : 0) * TWIPS);
  return {
    columns: inTwips(fit),
    cellMargin: Math.floor(margin * TWIPS + 1e-6),
    scale,
    drawn: {
      heights: inTwips(ys.slice(1).map((y, r) => y - ys[r]!)).map((h, r) =>
        Math.max(1, h - marginTop - Math.round(line[r]! * TWIPS)),
      ),
      marginTop,
      cells,
    },
  };
}

/** The style of a cell's word; `known`: what is behind it is written too. */
export function onPaper(
  style: DocxRunStyle | null,
  known: boolean,
): DocxRunStyle | null {
  if (known || !style?.color) return style;
  if (colourLum([style.color]) < NEAR_WHITE_LUM) return style;
  const { color: _, ...rest } = style;
  return rest;
}

/** Each side of the table's cells, for the most common one. */
export const sidesOf = ({ sides }: DrawnCell): (CellSide | null)[] =>
  sides ? [sides.top, sides.left, sides.bottom, sides.right] : [];
