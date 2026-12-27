/**
 * How wide each column of a Word table is, and which of its cells sit at the
 * right (audit wave 9, pdf-to-word, 2026-12-23).
 *
 * ── WHY ─────────────────────────────────────────────────────────────────────
 *
 * Until 2026-12-23 a column ran from its own start to the next column's, and
 * the LAST one was exactly as wide as its text. Word breaks a word that does
 * not fit its column in the middle, so the amounts of an ordinary invoice
 * came out as "1,200.0" and "0" on the line below (read in desktop Word 16 on
 * 2026-12-23: in six of eight test tables). A table wider than
 * the Word page was worse: every column was scaled by one factor, its white
 * space and its figures alike.
 *
 * ── THE RULE ────────────────────────────────────────────────────────────────
 *
 * Every cell has {@link CELL_MARGIN_PT} of white on its left and right,
 * written in the file (`w:tblCellMar`): Word applies almost none to a package
 * without a styles part. A column's boundary is placed by its own alignment,
 * so its text stays at the PDF's distance from the table's first text:
 *  - a LEFT-aligned column starts one margin before its text, which is where
 *    it has always been;
 *  - a RIGHT-aligned column (its cells share a right edge and no left one)
 *    ends one margin after its text, and its cells are written right-aligned;
 *  - between a left-aligned column and a right-aligned one, where neither
 *    asks for a place, the boundary is the middle of the white between them;
 *  - a column that shares neither edge (centred figures, a mixture) is laid
 *    out as a left-aligned one, from its leftmost text.
 * A right-aligned column before a left-aligned one ends where the second
 * starts: its figures move right by the white between the two.
 *
 * Then every column is at least as wide as its widest line of text plus both
 * margins and {@link WIDTH_SLACK}; one that is not pushes the next boundary
 * right, into that column's spare white where it has some.
 *
 * ── WHAT GIVES WAY when the table is wider than the page's text area ────────
 *
 * The table never is wider than the text area. In this order:
 *  1. the white between columns, each column by the same share of its own;
 *  2. the cells' margins, down to {@link MIN_CELL_MARGIN_PT}, when that alone
 *     keeps every line whole;
 *  3. lines of words, which wrap at their spaces. A cell that is one figure
 *     never does, its currency or unit included ({@link isOneFigure}:
 *     "1 234 567,89 kr"; a list of numbers and "Week 14" do), and a column stays as wide as its longest word;
 *  4. the letters: every letter in the table is made smaller by one factor
 *     ({@link TableLayout.scale}), so that no word or figure is cut. The
 *     margins take at most a quarter of the table by then;
 *  5. under {@link MIN_LETTER_HALF_POINTS} nothing more gives, and a figure
 *     can be cut: 63 columns on one page do not fit.
 *
 * ── HOW WIDE WORD SETS A TEXT ───────────────────────────────────────────────
 *
 * The PDF's own width, or, when the word is set in Arial, Times New Roman or
 * Courier New, the width of that font if it is larger ({@link wordWidth}): a
 * substitute can be wider than the PDF's font (a condensed one, above all),
 * and sizes are rounded to half points. The advances are those of the three
 * PDF standard fonts, which those families were cut to match. A word without
 * a family is measured in Arial ({@link WORD_DEFAULT_HALF_POINTS}). Signs and
 * Latin letters those three fonts' tables lack (a true minus, "₹", "ł") are
 * counted a little wide ({@link undrawnAdvance}). For any other family (Word
 * is given the PDF's own then, or one drawn to the same widths), and for
 * letters outside Latin, the PDF's width is used, and a font that is more
 * than {@link WIDTH_SLACK} wider can still wrap. In a table printed sideways
 * a word's length on the page is its box's height ({@link isSideways}).
 */
import { StandardFontEmbedder, StandardFonts } from "pdf-lib";
import { isNumberCell } from "../pdf-text/table-grid";
import type { FlowPiece } from "../pdf-text/flow";
import type { DocxRunStyle } from "./docx-run-style";

/** White on each side of a cell's text: Word's own usual 5.4 points. */
export const CELL_MARGIN_PT = 5.4;
/** The least of it step 2 leaves: 4 points of white between two columns. */
export const MIN_CELL_MARGIN_PT = 2;
/** Spare width per column, for what Word rounds. */
export const WIDTH_SLACK = 0.02;
/** The smallest letters step 4 makes, in half points (4 points). */
export const MIN_LETTER_HALF_POINTS = 8;
/**
 * The size and the font of a run that names none are the reader's Word's, not
 * the file's: Word 16.0.20625 sets it in Aptos 12 (read through COM,
 * 2026-12-23), the versions before Aptos in Calibri 11. An OCR layer's words
 * are such runs. Arial at 12 points is as wide as either: a digit is 0.556 em
 * against 0.534 and 0.507, and of seven headings measured ("Amount",
 * "Subtotal"…) none was wider in either by more than 0.2%.
 */
export const WORD_DEFAULT_HALF_POINTS = 24;
/** Word's default tab stops, half an inch apart. */
const TAB_STOP_PT = 36;
const TWIPS = 20;

/** One line of a cell as the PDF draws it. */
export interface CellLine {
  x0: number;
  x1: number;
  height: number;
  /** Its width as Word will set it, and its widest single word's. */
  width: number;
  word: number;
}

/** One cell of a row, in the grid column it sits in. */
export interface CellGeometry {
  column: number;
  text: string;
  lines: readonly CellLine[];
}

export interface TableLayout {
  /** Each column's width in whole twips. Their sum is at most the text area. */
  columns: number[];
  /** `right[r][k]`: row r's cell in column k is written right-aligned. */
  right: boolean[][];
  /** The white on each side of a cell's text, twips (`w:tblCellMar`). */
  cellMargin: number;
  /** What every letter's size is multiplied by; 1 unless step 4 was needed. */
  scale: number;
}

type FontName = Parameters<typeof StandardFontEmbedder.for>[0];
type Family = "Arial" | "Times New Roman" | "Courier New";
const FACES: Record<Family, readonly StandardFonts[]> = {
  // regular, bold, italic, bold italic
  Arial: [
    StandardFonts.Helvetica,
    StandardFonts.HelveticaBold,
    StandardFonts.HelveticaOblique,
    StandardFonts.HelveticaBoldOblique,
  ],
  "Times New Roman": [
    StandardFonts.TimesRoman,
    StandardFonts.TimesRomanBold,
    StandardFonts.TimesRomanItalic,
    StandardFonts.TimesRomanBoldItalic,
  ],
  "Courier New": [
    StandardFonts.Courier,
    StandardFonts.CourierBold,
    StandardFonts.CourierOblique,
    StandardFonts.CourierBoldOblique,
  ],
};
const embedders = new Map<StandardFonts, StandardFontEmbedder>();
const advances = new Map<string, number | null>();

/** One character's advance in ems, or null when the face cannot draw it. */
function advance(face: StandardFonts, ch: string): number | null {
  const key = `${face} ${ch}`;
  const known = advances.get(key);
  if (known !== undefined) return known;
  let embedder = embedders.get(face);
  if (!embedder)
    embedders.set(
      face,
      (embedder = StandardFontEmbedder.for(face as unknown as FontName)),
    );
  let em: number | null;
  try {
    // Character by character: a pair's kerning is not Word's by default.
    em = embedder.widthOfTextAtSize(ch, 1);
  } catch {
    em = null;
  }
  // The faces draw some 200 characters each; anything else is not kept.
  if (em !== null) advances.set(key, em);
  return em;
}

/** Latin letters with no accent to take off, and one as wide or wider. */
const LATIN_AS: Record<string, string> = { ł: "l", Ł: "L", đ: "d", ı: "t" };

/**
 * An advance, in ems, for a character the standard fonts' tables lack; null
 * when nothing is known of it. Without one, a single "−" or "₹" left the
 * whole amount unmeasured, and Word cut it (2026-12-23). A Latin letter is as
 * wide as the letter under its accent, else as "D". The signs' numbers are
 * over the widest found in Arial, Times New Roman and Courier New, regular
 * and bold (read from the fonts, 2026-12-23): "−" 0.60, "₹" 0.60, "₵" 0.722;
 * "₪" 0.82, "₩" 1.0, "₨" 1.225.
 */
function undrawnAdvance(face: StandardFonts, ch: string): number | null {
  if (/\p{Script=Latin}/u.test(ch))
    return (
      advance(face, LATIN_AS[ch] ?? ch.normalize("NFD")[0]!) ??
      advance(face, "D")
    );
  if (/\p{Zs}/u.test(ch)) return advance(face, " ");
  if (/[₨₩₪]/.test(ch)) return 1.25;
  if (/[\p{Sc}\p{Pd}−]/u.test(ch)) return 0.73;
  return null;
}

/**
 * The width Word sets `text` at in `style`, points, when the family is one of
 * the three whose advances are known, or none; null when it is another, or a
 * character is one {@link undrawnAdvance} knows nothing of either.
 */
export function wordWidth(
  text: string,
  style: DocxRunStyle | null,
): number | null {
  const family = style?.typeface ?? "Arial";
  const faces = FACES[family as Family] as readonly StandardFonts[] | undefined;
  if (!faces) return null;
  const face = faces[(style?.bold ? 1 : 0) + (style?.italic ? 2 : 0)]!;
  let em = 0;
  for (const ch of text) {
    const a = advance(face, ch) ?? undrawnAdvance(face, ch);
    if (a === null) return null;
    em += a;
  }
  return (em * (style?.halfPoints ?? WORD_DEFAULT_HALF_POINTS)) / 2;
}

const BREAKS_ANYWHERE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** A currency or a unit beside a figure: "kr", "EUR", "US$", "Rs.", "m²". */
const UNIT = /^\p{Sc}?\p{L}[\p{L}\p{M}]{0,3}[²³]?\.?\p{Sc}?$/u;

/**
 * Digits as an amount is written, in groups or with its decimals: "1,250",
 * "1 200", "4.50". Not the "2026" of "Jan 2026" or the "14" of "Week 14".
 */
const AMOUNT = /\p{N}(?:[.,'’]\p{N}{2}|\s\p{N}{3}(?!\p{N}))/u;

/** More groups between spaces than one number has ("+33 1 42 68 53 00"). */
const MOST_GROUPS = 6;

/**
 * Is this cell ONE figure, so that it must not wrap at a space in it: a
 * number cell, or an amount with a short word before it, after it, or both
 * ("1 234 567,89 kr")? `isNumberCell` says no to those, rightly for its own
 * question, which is what makes a table; and yes to a list of page numbers
 * ("12, 21, 30"), which is several figures. Such a list, and a short label
 * ("Jan 2026", "Room 112"), wrap: kept whole, they made every letter of
 * their table smaller, 8 points to 6 (read in Word 16, 2026-12-23).
 */
export function isOneFigure(text: string): boolean {
  const words = text.trim().split(/\s+/);
  if (/[,;]\s/.test(text.trim()) || words.length > MOST_GROUPS) return false;
  if (isNumberCell(text)) return true;
  if (UNIT.test(words[0]!)) words.shift();
  if (words.length > 0 && UNIT.test(words[words.length - 1]!)) words.pop();
  const figure = words.join(" ");
  return isNumberCell(figure) && AMOUNT.test(figure);
}

/**
 * Is a table with these words printed sideways? Its words of three letters
 * or more are then taller than wide, most of them. Not one that was put in
 * reading order (`drawn`): a short word in Persian or Urdu can be as tall, and
 * text up the page is not put in order (`../pdf-text/reading-side`).
 */
export function isSideways(pieces: readonly FlowPiece[]): boolean {
  let tall = 0;
  let all = 0;
  for (const { text, box, drawn } of pieces) {
    if ([...text.trim()].length < 3) continue;
    all += 1;
    if (!drawn && box[3] - box[1] > box[2] - box[0]) tall += 1;
  }
  return tall * 2 > all;
}

/**
 * A cell's lines from its words (`FlowPiece`s, the separator at each one's
 * head) and their styles: a word that starts no further right than the one
 * before it, or below it, begins a new line. `sideways`: {@link isSideways}
 * of its table.
 */
export function cellLines(
  pieces: readonly FlowPiece[],
  styles: readonly (DocxRunStyle | null)[] | undefined,
  sideways = false,
): CellLine[] {
  const out: CellLine[] = [];
  let last: FlowPiece | null = null;
  pieces.forEach((piece, i) => {
    const style = styles?.[i] ?? null;
    const [x0, y0, x1, y1] = piece.box;
    const text = piece.text.trim();
    const [long, height] = sideways ? [y1 - y0, x1 - x0] : [x1 - x0, y1 - y0];
    const set = Math.max(long, wordWidth(text, style) ?? 0);
    const word = BREAKS_ANYWHERE.test(text)
      ? (2 * set) / Math.max(2, [...text].length)
      : set;
    const line = out[out.length - 1];
    if (
      line &&
      last &&
      x0 > last.box[0] &&
      (y0 + y1) / 2 < Math.max(last.box[3], last.box[1] + 1)
    ) {
      const gap = Math.max(x0 - last.box[2], wordWidth(" ", style) ?? 0);
      line.width += gap + set;
      line.word = Math.max(line.word, word);
      line.x1 = Math.max(line.x1, x1);
      line.height = Math.max(line.height, height);
    } else out.push({ x0, x1, height, width: set, word });
    last = piece;
  });
  for (const line of out) line.width = Math.max(line.width, line.x1 - line.x0);
  return out;
}

interface Column {
  /** Its text's left edge: the grid span's, as it always was. */
  left: number;
  /** Its cells' shared right edge when right-aligned, else its text's end. */
  end: number;
  right: boolean;
  /** Its widest line, and its widest word or figure: points, with slack. */
  want: number;
  hard: number;
  /** Room kept for a tab stop, when a slot holds several cells: points. */
  stop: number;
}

/** The greatest less the least of `xs`. */
function spread(xs: readonly number[]): number {
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of xs) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return hi - lo;
}

/**
 * How far two edges may be apart and still be one: a fifth of the letters'
 * height, under half a digit. Edges that are meant to be one are often a
 * point apart: a program that measured "Total" with its pair kerned and drew
 * it without puts its end 1.3 points past the figures' (2026-12-23).
 */
const sameEdge = (line: { height: number }) => Math.max(1, line.height * 0.2);

/**
 * Do these cells (each one's first line, top to bottom) share a right edge
 * and no left one? Asked of all of them, then, since a heading is often set
 * its own way, of those below the first row.
 */
function rightEdge(
  cells: readonly { row: number; line: CellLine }[],
): number | null {
  for (const some of [cells, cells.filter((c) => c.row > 0)]) {
    if (some.length < 2) continue;
    const tolerance = Math.min(...some.map((c) => sameEdge(c.line)));
    if (spread(some.map((c) => c.line.x0)) <= tolerance) return null;
    if (spread(some.map((c) => c.line.x1)) <= tolerance)
      // Where most of them end, not where the one furthest right does.
      return some.map((c) => c.line.x1).sort((a, b) => a - b)[
        Math.floor(some.length / 2)
      ]!;
  }
  return null;
}

/**
 * The layout of one table: `spans` are its columns' x-ranges in the PDF,
 * `rows` each row's cells in order, `textWidth` the Word page's text area in
 * points. See the module docblock.
 */
export function tableLayout(
  spans: readonly (readonly [number, number])[],
  rows: readonly (readonly CellGeometry[])[],
  textWidth: number,
): TableLayout {
  const n = spans.length;
  // A slot may hold several cells, a tab between: they are one line of text.
  const slots = rows.map((row) => {
    const out: CellGeometry[][] = spans.map(() => []);
    for (const cell of row) out[cell.column]?.push(cell);
    return out;
  });
  const columns = spans.map(([left, spanEnd], k): Column => {
    const single: { row: number; line: CellLine }[] = [];
    let want = 0;
    let hard = 0;
    let tabbed = false;
    let stop = 0;
    slots.forEach((slot, row) => {
      let at = 0;
      slot[k]!.forEach((cell, c) => {
        if (c > 0) at = (Math.floor(at / TAB_STOP_PT) + 1) * TAB_STOP_PT;
        const whole = isOneFigure(cell.text);
        for (const line of cell.lines) {
          want = Math.max(want, at + line.width);
          hard = Math.max(hard, whole ? line.width : line.word);
          // What stands after a tab must fit after the first tab stop:
          // LibreOffice does not draw it at all when it does not.
          if (c > 0) stop = TAB_STOP_PT;
        }
        at += cell.lines[0]?.width ?? 0;
      });
      if (slot[k]!.length > 1) tabbed = true;
      const line = slot[k]!.length === 1 ? slot[k]![0]!.lines[0] : undefined;
      if (line) single.push({ row, line });
    });
    const edge = tabbed ? null : rightEdge(single);
    return {
      left,
      end: edge ?? spanEnd,
      right: edge !== null,
      want: want * (1 + WIDTH_SLACK),
      hard: hard * (1 + WIDTH_SLACK),
      stop,
    };
  });

  const M = CELL_MARGIN_PT;
  const need = (c: Column) => c.want + 2 * M;
  /** Where column k ends, asked of it and the one after it. */
  const endOf = (k: number): number => {
    const c = columns[k]!;
    const next = columns[k + 1];
    if (!next) return c.end + M;
    if (!next.right) return next.left - M;
    if (c.right) return c.end + M;
    // The middle of the white, or further left when the next column's text
    // needs it to end at its own edge.
    return Math.min((c.end + next.left) / 2, endOf(k + 1) - need(next));
  };
  const start = columns[0]!.left - M;
  const widths: number[] = [];
  /** Where column k's text would start, on the PDF's own page. */
  const textStart: number[] = [];
  let at = start;
  for (let k = 0; k < n; k++) {
    const end = Math.max(endOf(k), at + need(columns[k]!));
    widths.push(end - at);
    textStart.push(at + M);
    at = end;
  }

  let margin = M;
  let scale = 1;
  const sum = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0);
  /** Each width moved towards `floors` by one share, to come to the area. */
  const giveWay = (floors: readonly number[]) => {
    const spare = sum(widths) - sum(floors);
    const over = sum(widths) - textWidth;
    const share = spare > 0 ? Math.min(1, over / spare) : 1;
    floors.forEach((floor, k) => {
      widths[k] = widths[k]! - (widths[k]! - floor) * share;
    });
  };
  if (sum(widths) > textWidth) giveWay(columns.map(need));
  // Narrower margins, when they are all it takes to keep every line whole.
  const tight = (textWidth - sum(columns.map((c) => c.want))) / (2 * n);
  if (sum(widths) > textWidth + 1e-6 && tight >= MIN_CELL_MARGIN_PT) {
    margin = Math.min(M, tight);
    columns.forEach((c, k) => {
      widths[k] = c.want + 2 * margin;
    });
  }
  if (sum(widths) > textWidth + 1e-6)
    giveWay(columns.map((c) => c.stop + c.hard + 2 * margin));
  if (sum(widths) > textWidth + 1e-6) {
    margin = Math.min(M, textWidth / (8 * n));
    const words = sum(columns.map((c) => c.hard));
    // A tab stop does not shrink with the letters. Where the stops would take
    // more than a quarter of the table, they are given no room.
    const stops = sum(columns.map((c) => c.stop));
    const kept = stops <= textWidth / 4 ? 1 : 0;
    scale = Math.min(
      1,
      (textWidth - 2 * margin * n - stops * kept) / Math.max(words, 1e-9),
    );
    columns.forEach((c, k) => {
      widths[k] = c.stop * kept + c.hard * scale + 2 * margin;
    });
    // The margins alone may have made room: what is over goes to the words.
    const left = textWidth - sum(widths);
    if (left > 0) for (let k = 0; k < n; k++) widths[k]! += left / n;
  }

  const twips = widths.map((w) => Math.max(1, Math.round(w * TWIPS)));
  // Rounding may add a few twips to a table that fills the area.
  let over = sum(twips) - Math.max(n, Math.floor(textWidth * TWIPS));
  while (over > 0) {
    const widest = twips.indexOf(Math.max(...twips));
    twips[widest]! -= 1;
    over -= 1;
  }
  return {
    columns: twips,
    right: slots.map((slot, row) =>
      columns.map((c, k) => {
        const line = slot[k]!.length === 1 ? slot[k]![0]!.lines[0] : undefined;
        if (!c.right || !line) return false;
        // A heading may be set its own way: at the side it is nearer to.
        return (
          row > 0 ||
          Math.abs(c.end - line.x1) <= Math.abs(line.x0 - textStart[k]!)
        );
      }),
    ),
    cellMargin: Math.max(0, Math.floor(margin * TWIPS + 1e-6)),
    scale,
  };
}

/** `style` with its letters made smaller by `scale`, in whole half points. */
export function scaledStyle(
  style: DocxRunStyle | null,
  scale: number,
): DocxRunStyle | null {
  if (scale >= 1) return style;
  const size = style?.halfPoints ?? WORD_DEFAULT_HALF_POINTS;
  return {
    ...style,
    halfPoints: Math.min(
      size,
      Math.max(MIN_LETTER_HALF_POINTS, Math.floor(size * scale)),
    ),
  };
}
