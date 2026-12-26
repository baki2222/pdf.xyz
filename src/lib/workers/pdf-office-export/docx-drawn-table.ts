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
 *    does, else at the left; in the middle or at the foot of a tall cell; else
 *    as far down as drawn. Its lines and paragraphs are as far apart as there.
 *  - A ROW is as high as it is drawn. Text that would make it higher in Word
 *    has less white over it, then tighter lines (`./docx-cell-text`), and an
 *    empty cell a letter size that fits it.
 *  - TURNED words, a narrow column's heading, are turned in Word.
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
  WORD_DEFAULT_HALF_POINTS,
} from "./docx-table-columns";
import {
  cellTextOf,
  fittedText,
  writtenText,
  type CellParagraph,
} from "./docx-cell-text";
import { MAX_TWIPS } from "./docx-structure";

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
  /** Its words are turned: read upwards or downwards. */
  turned?: Turned;
  /** One for each paragraph of its text, unless all are Word's plain ones. */
  paragraphs?: CellParagraph[];
  /** A cell without words: the size of what is typed in it, half-points. */
  halfPoints?: number;
}

/** `w:textDirection`'s names for it. */
export type Turned = "btLr" | "tbRl";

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
  /** What its rows take in Word, points. */
  height: number;
  drawn: DrawnTable;
}

const TWIPS = 20;
/** The least white a tight table keeps beside its text, points. */
const LEAST_WHITE = 1;
/** Two places this close are the same place, points. */
const SAME = 3;
/** Text this much further in than the table's own is set there on purpose. */
const SET_IN = 4;
/** Text this much lower than the white over the others is written so, points. */
const LOWER = 2;
/** Every family's line is at most so high, in ems, that of an empty cell. */
const EMPTY_LINE = 1.4;
/** `w:sz` of a paragraph nobody reads: the hidden part of a merged cell. */
const LEAST_HALF_POINTS = 2;
/** An empty column keeps this between its margins, points. */
const EMPTY_COLUMN = 4;

const sum = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0);
const spread = (xs: readonly number[]) => Math.max(...xs) - Math.min(...xs);

interface Filled {
  cell: RuledCell;
  text: ReturnType<typeof paragraphsOf>;
  turned?: Turned;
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

const isLong = ({ box }: FlowPiece) => box[2] - box[0] > box[3] - box[1];

/** Which way turned words are read: upwards, unless one says otherwise. */
function directionOf(pieces: readonly FlowPiece[]): Turned {
  for (let k = 1; k < pieces.length; k++) {
    const [a, b] = [pieces[k - 1]!.box, pieces[k]!.box];
    // On one line: they stand over each other.
    if (Math.min(a[2], b[2]) - Math.max(a[0], b[0]) < (a[2] - a[0]) / 2)
      continue;
    return b[1] + b[3] > a[1] + a[3] ? "tbRl" : "btLr";
  }
  return "btLr";
}

/** Where turned words stand: along the text, and across it. */
function turnedPlace(f: Filled): Pick<DrawnCell, "align" | "vertical"> {
  const up = f.turned === "btLr";
  const [start, end] = up ? [f.below, f.above] : [f.above, f.below];
  const [over, under] = up
    ? [f.left[0]!, f.right[0]!]
    : [f.right[0]!, f.left[0]!];
  const even = (a: number, b: number) => Math.abs(a - b) <= SAME;
  return {
    ...(even(start, end)
      ? { align: "center" }
      : end < start
        ? { align: "right" }
        : {}),
    ...(even(over, under)
      ? { vertical: "center" }
      : under < over
        ? { vertical: "bottom" }
        : {}),
  };
}

/** `sideways`: the whole table is printed so. */
function filledCells(
  grid: RuledGrid,
  rows: readonly DrawnRow[],
  sideways: boolean,
): Filled[] {
  const { xs, ys } = grid;
  const starts = new Map(grid.cells.map((c) => [`${c.row} ${c.col}`, c]));
  return rows.flatMap((row, r) => {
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
      let x0 = Infinity;
      let x1 = -Infinity;
      let top = Infinity;
      let bottom = -Infinity;
      for (const { box } of pieces) {
        x0 = Math.min(x0, box[0]);
        x1 = Math.max(x1, box[2]);
        top = Math.min(top, box[1]);
        bottom = Math.max(bottom, box[3]);
      }
      const turned = !sideways && isSideways(pieces);
      return [
        {
          cell,
          text: paragraphsOf(pieces, row.styles?.[k]),
          ...(turned ? { turned: directionOf(pieces) } : {}),
          lines,
          // Turned, its lines stand side by side.
          hard: (turned ? x1 - x0 : hard) * (1 + WIDTH_SLACK),
          left: turned
            ? [x0 - xs[cell.col]!]
            : lines.map((l) => l.x0 - xs[cell.col]!),
          right: turned
            ? [xs[cell.col + cell.cols]! - x1]
            : lines.map((l) => xs[cell.col + cell.cols]! - l.x1),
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
 * file that would be too large; `down` is what its heights are made smaller by.
 */
export function drawnTableLayout(
  grid: RuledGrid,
  rows: readonly DrawnRow[],
  roomFor: (margin: number) => number,
  { sides = true, down = 1 }: { sides?: boolean; down?: number } = {},
): DrawnLayout {
  const { xs, ys } = grid;
  const words = rows.flatMap((r) => r.pieces.flat());
  // Turned headings are often the most of a table's words: one that stands
  // upright, and the table does.
  const sideways =
    isSideways(words) &&
    !words.some((w) => w.text.trim().length > 2 && isLong(w));
  const filled = filledCells(grid, rows, sideways);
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
  const upright = sideways ? [] : filled.filter((f) => !f.turned);
  const top = Math.max(
    0,
    upright.reduce((m, f) => Math.min(m, f.above), Infinity),
  );
  // Word puts a cell's upper margin and its line on top of the least height
  // of a row (measured in desktop Word: 36.0 points for a row of 35.25).
  const lineOver = ys.slice(1).map(() => 0);
  for (const { row, top: side } of grid.cells)
    lineOver[row] = Math.max(lineOver[row]!, side?.width ?? 0);
  /** What a cell has for its white and its text, points. */
  const roomIn = ({ row, rows }: RuledCell) =>
    (ys[row + rows]! - ys[row]!) * down - lineOver[row]!;
  const texts = new Map(
    upright.map((f) => {
      const text = fittedText(cellTextOf(f.text, scale), roomIn(f.cell));
      // The white over it, for its first line to stand where it is drawn.
      const over =
        (text.first - ys[f.cell.row]!) * down -
        lineOver[f.cell.row]! -
        text.above;
      return [f, { text, over }] as const;
    }),
  );
  const byCell = new Map(filled.map((f) => [f.cell, f]));
  /** The white over every cell's text: no more than each of them has. */
  let over = texts.size > 0 ? Infinity : 0;
  for (const [f, t] of texts)
    over = Math.min(over, t.over, roomIn(f.cell) - t.text.height);
  const usual = commonSize(filled) * scale;
  // An empty cell in a low row keeps its white for letters, too.
  for (const cell of grid.cells)
    if (!byCell.has(cell))
      over = Math.min(over, roomIn(cell) - (usual / 2) * EMPTY_LINE);
  over = Math.max(0, over);
  const aligned = alignments(filled, white);
  const cells: DrawnCell[][] = ys.slice(1).map(() => []);
  const inRow = ys.map((): Filled[] => []);
  for (const f of filled) inRow[f.cell.row]!.push(f);
  /** What each row takes in Word, points. */
  const taken = ys.slice(1).map((y, r) => (y - ys[r]!) * down);
  for (const cell of grid.cells) {
    const f = sideways ? undefined : byCell.get(cell);
    const room = roomIn(cell) - over;
    let place: Partial<DrawnCell> = {};
    if (f?.turned) place = { turned: f.turned, ...turnedPlace(f) };
    else if (f) {
      const align = aligned.get(f);
      const vertical = verticalOf(f, top, inRow[cell.row]!);
      const t = texts.get(f)!;
      const { height } = t.text;
      const paragraphs = writtenText(t.text);
      if (cell.rows === 1)
        taken[cell.row] = Math.max(
          taken[cell.row]!,
          height + over + lineOver[cell.row]!,
        );
      const lower = Math.min(t.over - over, room - height);
      if (!vertical && lower >= LOWER)
        paragraphs[0]!.before += Math.floor(lower * TWIPS);
      place = {
        ...(align ? { align } : {}),
        ...(vertical ? { vertical } : {}),
        ...(paragraphs.every(isPlain) ? {} : { paragraphs }),
      };
    } else if (!byCell.has(cell)) {
      const most = Math.floor((2 * room) / EMPTY_LINE);
      place = {
        halfPoints: Math.max(
          LEAST_HALF_POINTS,
          Math.min(most, Math.round(usual)),
        ),
      };
    }
    for (let r = cell.row; r < cell.row + cell.rows; r++)
      cells[r]!.push({
        col: cell.col,
        cols: cell.cols,
        ...(cell.rows > 1
          ? { merge: r === cell.row ? ("start" as const) : ("on" as const) }
          : {}),
        ...(sides ? { sides: cell } : {}),
        ...(cell.fill ? { fill: cell.fill } : {}),
        ...place,
        ...(r > cell.row
          ? { paragraphs: undefined, halfPoints: LEAST_HALF_POINTS }
          : {}),
      });
  }
  for (const row of cells) row.sort((a, b) => a.col - b.col);
  const within = (twips: number) => Math.min(MAX_TWIPS, twips);
  const marginTop = within(Math.floor(over * TWIPS));
  return {
    columns: inTwips(fit),
    cellMargin: Math.floor(margin * TWIPS + 1e-6),
    scale,
    height: sum(taken),
    drawn: {
      heights: inTwips(ys.slice(1).map((y, r) => (y - ys[r]!) * down)).map(
        (h, r) =>
          within(Math.max(1, h - marginTop - Math.round(lineOver[r]! * TWIPS))),
      ),
      marginTop,
      cells,
    },
  };
}

/** Is it Word's plain paragraph, single lines and no space over it? */
const isPlain = (p: CellParagraph) =>
  p.before === 0 && p.line === 240 && !p.both;

/** The size most of the table's words have, half-points. */
function commonSize(filled: readonly Filled[]): number {
  const counts = new Map<number, number>();
  for (const { text } of filled)
    for (const style of text.flatMap((p) => p.styles)) {
      const size = style?.halfPoints ?? WORD_DEFAULT_HALF_POINTS;
      counts.set(size, (counts.get(size) ?? 0) + 1);
    }
  let common = WORD_DEFAULT_HALF_POINTS;
  let most = 0;
  for (const [size, n] of counts) if (n > most) [common, most] = [size, n];
  return common;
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
