/**
 * Where each paragraph of a Word document stands: its page margins, indents,
 * alignment, tab stops and the space above it, measured from where the PDF
 * draws its words (audit wave 10, pdf-to-word#1, 2026-12-26).
 *
 * ── WHY ─────────────────────────────────────────────────────────────────────
 *
 * Until 2026-12-26 the document had an inch of margin whatever the PDF had,
 * and no paragraph said anything about its place: a centred name came out at
 * the left, the date at the right edge of a letterhead at the next default
 * tab stop, bullets level with the text around them. All of it can be read
 * from the boxes poppler gives each word.
 *
 * It stays FLOWING text: only `w:pgMar`, `w:ind`, `w:jc`, `w:tabs` and
 * `w:spacing`, no frame and no positioned box, and no word of the text
 * changes.
 *
 * ── A WRONG PLACE IS WORSE THAN NONE ────────────────────────────────────────
 *
 * Every rule asks for evidence and says nothing without it:
 *  - a page is placed only when it is the document's page size, was read by
 *    the page reader, is printed upright, and most of its words carry their
 *    size ({@link MIN_STYLED}): an OCR layer's boxes are a guess, and Word
 *    sets its words at another size;
 *  - a paragraph whose lines share no left edge, no right edge and no middle
 *    gets its spacing and nothing else;
 *  - a paragraph with Arabic or Hebrew letters gets its spacing only: Word
 *    would need to be told its direction first;
 *  - a tab stop the words before it would run past is not written;
 *  - words turned a quarter on an upright page (a stamp up the margin, the name
 *    of a chart's axis) say nothing of the margins, the columns or the space
 *    around them, and get no place of their own ({@link isTurned}).
 *
 * ── THE FRAME A PARAGRAPH IS MEASURED IN ────────────────────────────────────
 *
 * The page's text area, from the page's own words ({@link documentFrame}). A
 * book's odd and even pages, whose text is as wide and stands the same
 * distance to one side, are each measured from their own edges
 * ({@link bookShifts}).
 *
 * Where text stands side by side, the document has it one after the other.
 * A column of running text is then measured in its own column, so that it
 * comes out over the whole width as it always did; a short block beside
 * another (the right half of an invoice's header) is measured in the page and
 * keeps its place at the right ({@link columnsOf}).
 *
 * A label on the first line of its paragraph (a clause's number) stands where
 * the PDF has it, and the paragraph's other lines hang under its first word
 * ({@link placeLabelled}).
 *
 * ── THE SPACE ABOVE ─────────────────────────────────────────────────────────
 *
 * From baseline to baseline: the PDF's distance, less what Word's own lines
 * take ({@link LINE_HEIGHTS}, read from Word). A paragraph of several lines
 * gets the PDF's line pitch, "at least", so that a larger size does not clip
 * when the text is edited; one set tighter than Word's single lines gets a
 * fraction of them. When a page would come out longer than the Word page the
 * spaces shrink together until it fits ({@link placeDown}), unless its text
 * alone is longer than the Word page.
 */
import { isListItem, type FlowBox, type FlowPiece } from "../pdf-text/flow";
import type { DocxRunStyle } from "./docx-run-style";
import {
  isSideways,
  WORD_DEFAULT_HALF_POINTS,
  wordWidth,
} from "./docx-table-columns";

/** A paragraph's place, in whole twips. Everything absent is Word's zero. */
export interface DocxPlacement {
  before: number;
  after: number;
  /** `w:line` and its rule: 240ths of a line when auto, else twips. */
  line: number;
  lineRule: "auto" | "atLeast";
  left?: number;
  right?: number;
  /** Positive: the first line is set in; negative: it hangs out. */
  firstLine?: number;
  align?: "center" | "right" | "both";
  tabs?: readonly { pos: number; kind: "left" | "right" }[];
  /**
   * What a list marker's space needs to be wider by for the item's words to
   * start where its other lines do.
   */
  markerGap?: number;
}

export interface DocxMargins {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** One printed line of a paragraph or a cell. */
export interface PlacedTextLine {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  from: number;
  to: number;
}

const TWIPS = 20;
const twips = (pt: number) => Math.round(pt * TWIPS);

/** Two edges this close are one edge, points. */
const SAME_EDGE = 1.5;
/** Two pages whose text starts or is as wide within this are alike. */
const SAME_FRAME = 3;
/** An edge this close to the frame's is at it. */
const AT_FRAME = 2.5;
/** The share of a page's words that must carry their size. */
export const MIN_STYLED = 0.8;
/**
 * The share of a page's lines that end at one right edge when it is one: three
 * lines that happen to end alike do not make the margin.
 */
const HARD_EDGE = 0.4;
/** A paragraph this wide, as a share of the page, is its running text. */
const PROSE_WIDTH = 0.3;
/** A picture this tall, as a share of the page, is behind it, or all of it. */
const WHOLE_PAGE = 0.8;
/** Words of fewer letters than this may be taller than wide as they stand. */
const TURNED_LETTERS = 4;
/** How much taller than wide such words are together when they are turned. */
const TURNED = 1.5;
/**
 * Ragged lines whose longest tells where the next word no longer fitted: with
 * fewer of them all may happen to end early.
 */
const ENOUGH_RAGGED = 8;
/** Ragged lines end this much early, for the next word: points. */
const A_WORD = 36;
/** How much earlier they must all end than the text area, points. */
const WELL_SHORT = 12;
/** The narrowest margin written: printers cut nearer to the edge. */
export const MIN_MARGIN = 18;
/** The foot of a page: room for a line more than the PDF has. */
const BOTTOM_MARGIN = 36;
/** A margin wider than this share of the page is not one. */
const MAX_MARGIN_SHARE = 0.35;
/** A paragraph above which nothing tells its space: after a step back up. */
const UNKNOWN_GAP = 6;
/** Word takes 64 stops; a line of this many pieces is not a form's. */
const MAX_TABS = 20;
/** Columns of running text one page is judged to have. */
const MAX_COLUMNS = 6;
/**
 * A strip this close to both of the page's edges, as a share of the text
 * area, keeps its place in the page: the paragraphs of a contract beside
 * their numbers.
 */
const NEAR_WHOLE = 0.15;
/** The share of a paragraph's lines that say where all of them stand. */
const MOST_LINES = 0.75;
/** A block of more lines than this beside another is a column, not a header. */
const HEADER_LINES = 8;

/**
 * The height of one single line in Word, in ems, by family: read from Word
 * 16.0.20625 on 2026-12-26 (three lines of each at 20 points, exported to PDF,
 * baseline to baseline). A family not here is given Calibri's.
 */
export const LINE_HEIGHTS: Readonly<Record<string, number>> = {
  Aptos: 1.22,
  "Aptos Narrow": 1.222,
  Arial: 1.15,
  "Arial Black": 1.41,
  "Arial Narrow": 1.147,
  Bahnschrift: 1.2,
  "Book Antiqua": 1.242,
  "Bookman Old Style": 1.173,
  Calibri: 1.221,
  "Calibri Light": 1.221,
  Cambria: 1.173,
  Candara: 1.221,
  Century: 1.2,
  "Century Gothic": 1.224,
  "Comic Sans MS": 1.392,
  Consolas: 1.173,
  Constantia: 1.221,
  Corbel: 1.221,
  "Courier New": 1.133,
  "Franklin Gothic Medium": 1.134,
  Garamond: 1.125,
  Georgia: 1.137,
  "Gill Sans MT": 1.158,
  Impact: 1.218,
  "Lucida Console": 1.003,
  "Lucida Sans Unicode": 1.537,
  "Palatino Linotype": 1.35,
  "Segoe UI": 1.332,
  Tahoma: 1.206,
  "Times New Roman": 1.15,
  "Trebuchet MS": 1.162,
  Verdana: 1.216,
};
const OTHER_LINE_HEIGHT = 1.22;
/** The part of a line under its baseline, in ems (Arial's and Times'). */
export const BELOW_BASELINE = 0.22;
/**
 * Where the baseline is in a word's box: 0.776 of its height in poppler's
 * boxes for Helvetica, 0.8 in the tests' stand-in's.
 */
export const BASELINE_SHARE = 0.78;

const RTL = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;

/**
 * A cell's printed lines: a word whose middle is half its height off the last
 * one's starts a new line. By height alone, not by which side it is on: the
 * words of an Arabic line go right to left.
 */
export function printedLines(pieces: readonly FlowPiece[]): PlacedTextLine[] {
  const out: PlacedTextLine[] = [];
  let last: FlowBox | null = null;
  pieces.forEach(({ box }, k) => {
    const line = out[out.length - 1];
    if (
      line &&
      last &&
      Math.abs(box[1] + box[3] - last[1] - last[3]) <
        Math.max(box[3] - box[1], last[3] - last[1])
    ) {
      line.x0 = Math.min(line.x0, box[0]);
      line.x1 = Math.max(line.x1, box[2]);
      line.y0 = Math.min(line.y0, box[1]);
      line.y1 = Math.max(line.y1, box[3]);
      line.to = k + 1;
    } else
      out.push({
        x0: box[0],
        x1: box[2],
        y0: box[1],
        y1: box[3],
        from: k,
        to: k + 1,
      });
    last = box;
  });
  return out;
}

/**
 * Are these words turned a quarter: together well taller than wide? Poppler
 * says so by their boxes alone, one above the other. Found by the worker
 * image's own poppler on 2026-12-26: the stamp up the side of a preprint made
 * the left margin of every page 20 points, and the page two.
 */
export function isTurned(cells: readonly (readonly FlowPiece[])[]): boolean {
  let high = 0;
  let wide = 0;
  for (const pieces of cells)
    for (const { text, box, drawn } of pieces) {
      if ([...text.trim()].length < TURNED_LETTERS) continue;
      // A word put in reading order stands upright, however tall.
      if (!drawn) high += box[3] - box[1];
      wide += box[2] - box[0];
    }
  return high > TURNED * wide;
}

/* ------------------------------------------------------------------ *
 *  The page's text area
 * ------------------------------------------------------------------ */

/** One page's paragraphs, as the placement reads them. */
export interface PlacementPage {
  /** The page as displayed, in poppler's frame. */
  box: FlowBox;
  /** Each paragraph's cells as words. */
  pieces: readonly (readonly (readonly FlowPiece[])[])[];
  /** The pictures it shows, in the same frame. */
  pictures?: readonly FlowBox[];
}

/** Where a page's paragraphs of several lines stand. */
export interface ProseExtent {
  left: number;
  right: number;
  /** Enough of their full lines end at the right edge ({@link HARD_EDGE}). */
  hard: boolean;
  /** How many full lines say so. */
  full: number;
}

/** A page's own text area, from its words. */
export interface PageExtent {
  left: number;
  right: number;
  /** Enough lines end at the right edge ({@link HARD_EDGE}). */
  hard: boolean;
  /** Enough lines start at the left edge. */
  sure: boolean;
  /** Its running text; absent on a page without any (a form, a price list). */
  prose?: ProseExtent;
  top: number;
  bottom: number;
}

/**
 * The leftmost edge several lines share: one line standing out in the margin
 * (a line number, a stamp) does not set the margin. Null without one.
 */
function sharedLeft(starts: readonly number[]): number | null {
  const sorted = [...starts].sort((a, b) => a - b);
  const enough = Math.max(2, Math.ceil(sorted.length / 10));
  for (let i = 0; i < sorted.length;) {
    let j = i + 1;
    while (j < sorted.length && sorted[j]! - sorted[i]! <= SAME_EDGE) j += 1;
    if (j - i >= enough) return sorted[i]!;
    i = j;
  }
  return null;
}

/** Do enough of these lines end at the rightmost one's end? */
const isHard = (ends: readonly number[], right: number) =>
  ends.filter((x) => right - x <= SAME_EDGE).length >=
  Math.max(3, HARD_EDGE * ends.length);

/** The text area of a page `box`, or null when it says nothing of one. */
export function pageExtent(page: PlacementPage): PageExtent | null {
  const starts: number[] = [];
  let top = Infinity;
  let bottom = -Infinity;
  const ends: number[] = [];
  /** Narrow blocks of several lines: x-ranges, for the notes among them. */
  const narrow: PlacedTextLine[][] = [];
  const proseStarts: number[] = [];
  const proseEnds: number[] = [];
  const [pageLeft, pageTop, pageRight, pageBottom] = page.box;
  for (const cells of page.pieces) {
    if (isTurned(cells)) continue;
    // One cell: its lines. A label and its text: the text's, from where the
    // label starts. More: one row, from its first word to its last.
    const body = printedLines(cells[cells.length - 1] ?? []);
    const labelled = cells.length > 1 && body.length > 1;
    const lines = cells.length === 1 || labelled ? body : [];
    if (labelled) {
      const x0 = least(cells.flat().map(({ box }) => box[0]));
      for (const line of lines) line.x0 = x0;
    } else if (cells.length > 1) {
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      for (const { box } of cells.flat()) {
        x0 = Math.min(x0, box[0]);
        x1 = Math.max(x1, box[2]);
        y0 = Math.min(y0, box[1]);
        y1 = Math.max(y1, box[3]);
      }
      if (x1 > x0) lines.push({ x0, x1, y0, y1, from: 0, to: 0 });
    }
    const x0 = lines.length ? least(lines.map((l) => l.x0)) : 0;
    const x1 = lines.length ? most(lines.map((l) => l.x1)) : 0;
    const wide = x1 - x0 >= PROSE_WIDTH * (pageRight - pageLeft);
    const several = lines.length > 1;
    if (several && !wide) narrow.push(lines);
    else for (const line of lines) ends.push(line.x1);
    for (const line of lines) {
      starts.push(line.x0);
      top = Math.min(top, line.y0);
      bottom = Math.max(bottom, line.y1);
    }
    // A note in the margin, or an address, is not the page's running text.
    if (!several || !wide) continue;
    for (const line of lines) proseStarts.push(line.x0);
    for (const line of lines.slice(0, -1)) proseEnds.push(line.x1);
  }
  if (starts.length === 0) return null;
  for (const [, y0, , y1] of page.pictures ?? []) {
    // One behind the whole page is its paper.
    if (y1 - y0 >= WHOLE_PAGE * (pageBottom - pageTop)) continue;
    top = Math.min(top, Math.max(pageTop, y0));
    bottom = Math.max(bottom, Math.min(pageBottom, y1));
  }
  const shared = sharedLeft(starts);
  const prose = proseEnds.length > 0 ? most(proseEnds) : 0;
  // A note right of the running text stands in the margin and does not set it.
  for (const lines of narrow)
    if (proseEnds.length === 0 || lines.some((l) => l.x0 < prose))
      for (const line of lines) ends.push(line.x1);
  const right = most(ends);
  return {
    left: (shared ?? least(starts)) - pageLeft,
    right: right - pageLeft,
    hard: isHard(ends, right),
    sure: shared !== null,
    ...(proseEnds.length > 0
      ? {
          prose: {
            left: (sharedLeft(proseStarts) ?? least(proseStarts)) - pageLeft,
            right: prose - pageLeft,
            hard: isHard(proseEnds, prose),
            full: proseEnds.length,
          },
        }
      : {}),
    top: top - pageTop,
    bottom: bottom - pageTop,
  };
}

/** The document's margins, and how far a book's other pages stand off. */
export interface DocumentFrame extends DocxMargins {
  /**
   * Where the running text of most pages starts, and by how much that of the
   * others, as wide, is moved: a book's left and right pages. Absent when no
   * page is.
   */
  book?: { left: number; shifts: readonly number[] };
  /**
   * How much earlier than the text area the running text ends, points, where
   * all of many ragged lines do (a table that stands out further set the area,
   * or the right margin is wider than the left one): ragged paragraphs are set
   * in by that, or a word more would fit on their lines than in the PDF.
   */
  ragged?: number;
}

/** The value `share` of the way up the sorted `xs`. */
const pick = (xs: readonly number[], share: number) =>
  [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) * share)]!;
/** The same from the other end: the largest of a few pages. */
const pickHigh = (xs: readonly number[]) =>
  -pick(
    xs.map((x) => -x),
    0.1,
  );

/**
 * How far each page's running text stands off from `left`, where at least a
 * quarter of the pages with straight edges do by the same distance and are as
 * wide as the others. One page set in, or one with a wide table, is not that.
 */
function bookShifts(prose: readonly ProseExtent[], left: number): number[] {
  const hard = prose.filter((p) => p.hard);
  if (hard.length < 2) return [];
  const width = pick(
    hard.map((p) => p.right - p.left),
    0.5,
  );
  const out: number[] = [];
  const off = hard
    .filter((p) => Math.abs(p.right - p.left - width) <= SAME_FRAME)
    .map((p) => p.left - left)
    .filter((d) => Math.abs(d) > SAME_FRAME);
  while (off.length > 0) {
    const d = off[0]!;
    const same = off.filter((x) => Math.abs(x - d) <= SAME_FRAME);
    if (same.length * 4 >= prose.length) out.push(d);
    for (const x of same) off.splice(off.indexOf(x), 1);
  }
  return out;
}

/** The shift of a page whose running text starts at `left`; 0 for none. */
const shiftOf = (left: number, book: DocumentFrame["book"]) =>
  book?.shifts.find((d) => Math.abs(left - book.left - d) <= SAME_FRAME) ?? 0;

/**
 * The document's text area: margins, points, for a page `width` × `height`.
 *
 * The right edge is the furthest any page's running text runs, so that no page's lines
 * have less room than they had (until the review of 2026-12-26 it was the
 * middle page's, and one page of a price list could set it for a document of
 * prose). The top is the highest a tenth of the pages start: one that starts
 * lower gets white, one that starts higher has nothing to give.
 */
export function documentFrame(
  extents: readonly PageExtent[],
  width: number,
  height: number,
): DocumentFrame | null {
  if (extents.length === 0) return null;
  const sure = extents.filter((e) => e.sure);
  let left = sure.length
    ? pick(
        sure.map((e) => e.left),
        0.2,
      )
    : Math.min(72, least(extents.map((e) => e.left)));
  left = Math.max(MIN_MARGIN, left);
  if (left > width * MAX_MARGIN_SHARE) left = Math.min(72, width / 8);
  const prose = extents.flatMap((e) => (e.prose ? [e.prose] : []));
  let book: DocumentFrame["book"];
  if (prose.length > 0) {
    const from = pick(
      prose.map((p) => p.left),
      0.2,
    );
    const shifts = bookShifts(prose, from);
    if (shifts.length > 0) book = { left: from, shifts };
  }
  // The right margin as wide as the left one, unless the text says another:
  // it runs further, or its lines end at an edge.
  const running = prose.length
    ? most(prose.map((p) => p.right - shiftOf(p.left, book)))
    : -Infinity;
  const hard = sure.filter((e) => e.hard);
  let right = width - left;
  if (hard.length * 3 >= sure.length && hard.length > 0) {
    const edge =
      left +
      pick(
        hard.map((e) => e.right - e.left),
        0.5,
      );
    // Where running text goes past it, it is the edge of a table's rows, or of
    // narrower pages: ragged text then ends where its margin does.
    if (running <= edge + SAME_FRAME) right = edge;
    else if (prose.some((p) => p.hard && running - p.right <= SAME_FRAME))
      right = running;
    else right = Math.max(right, running);
  } else
    right = Math.max(
      right,
      running,
      prose.length
        ? pick(
            extents.map((e) => e.right),
            0.5,
          )
        : pickHigh(extents.map((e) => e.right)),
    );
  right = Math.min(width - MIN_MARGIN, right);
  if (right - left < width * MAX_MARGIN_SHARE) right = width - left;
  const short = right - running;
  const ragged =
    short > WELL_SHORT &&
    prose.reduce((n, p) => n + p.full, 0) >= ENOUGH_RAGGED;
  const top = Math.min(
    height / 4,
    Math.max(
      MIN_MARGIN,
      pick(
        extents.map((e) => e.top),
        0.1,
      ),
    ),
  );
  const under =
    height -
    pick(
      extents.map((e) => e.bottom),
      1,
    );
  return {
    left,
    right: width - right,
    top,
    bottom: Math.max(MIN_MARGIN, Math.min(BOTTOM_MARGIN, under - 6)),
    ...(book ? { book } : {}),
    // A little less: a line more in Word is worse than a word more on one.
    ...(ragged ? { ragged: short - SAME_FRAME } : {}),
  };
}

/**
 * How wide a table may be, points, whose cells have `cell` of white on each
 * side: its text fills the text area and its borders stand out by that white,
 * as Word's own tables do, but not past the page's least margin. Counted in
 * the whole twips the page is written in: rounded once at the end, one table in
 * a hundred was a twip too wide.
 */
export function tableRoom(margins: DocxMargins, width: number, cell: number) {
  const right = twips(margins.right);
  const white = twips(cell);
  return (
    (twips(width) -
      twips(margins.left) -
      right +
      white +
      Math.min(white, Math.max(0, right - twips(MIN_MARGIN)))) /
    TWIPS
  );
}

/**
 * The right margin beside drawn tables that end `beside` points from the page's
 * edge. Lines that end early for want of room say only that the text goes no
 * less far, and a table a little further out shows where it does. One much
 * further out stands in the margin, and until the review of 2026-12-27 took all
 * other text there too.
 */
export const marginToTable = (right: number, beside: number): number =>
  beside >= right || right - beside > A_WORD
    ? right
    : Math.max(MIN_MARGIN, beside);

/** A strip of the page paragraphs are measured in, poppler's frame. */
interface Frame {
  left: number;
  right: number;
  /** A column of running text beside another, laid over the whole width. */
  column: boolean;
}

/** The page's own text area on the document's margins. */
export function pageFrame(
  page: PlacementPage,
  extent: PageExtent,
  margins: DocumentFrame,
  width: number,
): Frame {
  const area = width - margins.left - margins.right;
  // A book's other side is measured from its own edges.
  const shift = extent.prose ? shiftOf(extent.prose.left, margins.book) : 0;
  const left = page.box[0] + margins.left + shift;
  return { left, right: left + area, column: false };
}

/* ------------------------------------------------------------------ *
 *  Side by side
 * ------------------------------------------------------------------ */

interface Strip {
  x0: number;
  x1: number;
  members: number[];
}

/** Is this strip of a page a column of running text? */
function isRunningText(
  strip: Strip,
  linesOf: readonly (readonly PlacedTextLine[])[],
): boolean {
  let all = 0;
  let full = 0;
  let words = 0;
  for (const i of strip.members) {
    const lines = linesOf[i]!;
    all += lines.length;
    if (lines.length < 2) continue;
    for (const line of lines.slice(0, -1))
      if (line.x1 - strip.x0 >= 0.8 * (strip.x1 - strip.x0)) {
        full += 1;
        words += line.to - line.from;
      }
  }
  return (
    (full >= 1 && words >= 5 * full) ||
    (full >= 3 && words >= 4 * full) ||
    all > HEADER_LINES
  );
}

/**
 * The frame of each paragraph: the page's, or its own column's where running
 * text stands beside other text. Paragraphs that overlap down the page are
 * one band; a band whose paragraphs fall in two or more strips across the
 * page is side by side.
 */
export function columnsOf(
  linesOf: readonly (readonly PlacedTextLine[])[],
  page: Frame,
): Frame[] {
  const boxes = linesOf.map((lines) => {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const l of lines) {
      x0 = Math.min(x0, l.x0);
      y0 = Math.min(y0, l.y0);
      x1 = Math.max(x1, l.x1);
      y1 = Math.max(y1, l.y1);
    }
    // A line's box reaches into its neighbours': its middle half does not.
    const quarter = lines.length ? (lines[0]!.y1 - lines[0]!.y0) / 4 : 0;
    return { x0, x1, y0: y0 + quarter, y1: y1 - quarter };
  });
  const down = boxes
    .map((_, i) => i)
    .filter((i) => linesOf[i]!.length > 0)
    .sort((a, b) => boxes[a]!.y0 - boxes[b]!.y0);
  const frames: Frame[] = linesOf.map(() => page);
  const columns: Frame[] = [];
  const alone: number[] = [];
  /** Short text beside other text. */
  const short: number[] = [];
  const close = (band: readonly number[]) => {
    const strips: Strip[] = [];
    for (const i of [...band].sort((a, b) => boxes[a]!.x0 - boxes[b]!.x0)) {
      const { x0, x1 } = boxes[i]!;
      const last = strips[strips.length - 1];
      if (last && x0 < last.x1 + 3) {
        last.x1 = Math.max(last.x1, x1);
        last.members.push(i);
      } else strips.push({ x0, x1, members: [i] });
    }
    if (strips.length < 2) {
      alone.push(...band);
      return;
    }
    for (const strip of strips) {
      if (!isRunningText(strip, linesOf)) {
        short.push(...strip.members);
        continue;
      }
      const near = NEAR_WHOLE * (page.right - page.left);
      if (strip.x0 - page.left <= near && page.right - strip.x1 <= near)
        continue;
      let column = columns.find(
        (c) => strip.x0 >= c.left - 3 && strip.x1 <= c.right + 3,
      );
      if (!column) {
        column = { left: strip.x0, right: strip.x1, column: true };
        if (columns.length < MAX_COLUMNS) columns.push(column);
      }
      for (const i of strip.members) frames[i] = column;
    }
  };
  let band: number[] = [];
  let foot = -Infinity;
  for (const i of down) {
    if (band.length && boxes[i]!.y0 >= foot) {
      close(band);
      band = [];
    }
    foot = band.length ? Math.max(foot, boxes[i]!.y1) : boxes[i]!.y1;
    band.push(i);
  }
  if (band.length) close(band);
  // What stands alone further down in a column's strip is that column's.
  for (const i of alone) {
    const { x0, x1 } = boxes[i]!;
    const column = columns.find((c) => x0 >= c.left - 2 && x1 <= c.right + 2);
    if (column) frames[i] = column;
  }
  // Two columns' headings can share a line: each is its column's when it
  // stands at the column's own edge or middle AND reads on into its text, or
  // from it. The right half of a letterhead above a column does neither.
  const join = (i: number, beside: number) => {
    const { x0, x1 } = boxes[i]!;
    const column = frames[beside];
    if (frames[i] !== page || !column?.column) return;
    const middle = Math.abs(x0 + x1 - column.left - column.right) / 2;
    if (
      x1 <= column.right + 2 &&
      (Math.abs(x0 - column.left) <= 2 || (middle <= 2 && x0 >= column.left))
    )
      frames[i] = column;
  };
  short.sort((a, b) => a - b);
  for (let k = short.length - 1; k >= 0; k--) join(short[k]!, short[k]! + 1);
  for (const i of short) join(i, i - 1);
  return frames;
}

/* ------------------------------------------------------------------ *
 *  Across the page
 * ------------------------------------------------------------------ */

/** The part of a {@link DocxPlacement} that is across the page. */
type Across = Pick<
  DocxPlacement,
  "left" | "right" | "firstLine" | "align" | "tabs" | "markerGap"
>;

/** One paragraph to place: its cells, their words, lines and styles. */
export interface ToPlace {
  cells: readonly string[];
  pieces: readonly (readonly FlowPiece[])[];
  styles: readonly (readonly (DocxRunStyle | null)[])[] | undefined;
  /** A row of a Word table: it has its own layout. */
  inTable: boolean;
  /** It starts at the right (`./docx-direction`): its place is not measured. */
  fromRight?: boolean;
}

interface Measured extends ToPlace {
  lines: PlacedTextLine[][];
  frame: Frame;
  /** Its words are turned on the page ({@link isTurned}). */
  turned: boolean;
}

/** How wide Word sets one line, points: at least as wide as the PDF does. */
function setWidth(p: ToPlace, cell: number, line: PlacedTextLine): number {
  let extra = 0;
  for (let k = line.from; k < line.to; k++) {
    const { text, box } = p.pieces[cell]![k]!;
    const set = wordWidth(text.trim(), p.styles?.[cell]?.[k] ?? null);
    if (set !== null) extra += set - (box[2] - box[0]);
  }
  return line.x1 - line.x0 + Math.max(0, extra);
}

/** A word space, as a share of a line's height. */
const SPACE = 0.25;

/** How far a line set to an edge may hang past it, points. */
const HANGS = 3;

/** What rounding to half points and twips can add to a line. */
const FIT = 1.004;

/** Not `Math.min(...xs)`: a page may hold more lines than a call arguments. */
const least = (xs: readonly number[]) => xs.reduce((a, b) => Math.min(a, b));
const most = (xs: readonly number[]) => xs.reduce((a, b) => Math.max(a, b));
const spread = (xs: readonly number[]) => most(xs) - least(xs);

/** Only what is not zero. */
function across(a: {
  left?: number;
  right?: number;
  first?: number;
  align?: DocxPlacement["align"];
}): Across {
  const out: Across = {};
  const left = twips(a.left ?? 0);
  const right = twips(a.right ?? 0);
  const first = twips(a.first ?? 0);
  if (left > 0) out.left = left;
  if (right !== 0) out.right = right;
  if (first !== 0) out.firstLine = Math.max(first, -Math.max(0, left));
  if (out.firstLine === 0) delete out.firstLine;
  if (a.align) out.align = a.align;
  return out;
}

/** Centred on `middle` in an area `area` wide: by what the middles differ. */
function centred(middle: number, area: number): Across {
  const off = 2 * (middle - area / 2);
  return across({
    align: "center",
    ...(off > 1 ? { left: off } : off < -1 ? { right: -off } : {}),
  });
}

interface PageContext {
  /** The Word page's text area, points, and the margin right of it. */
  area: number;
  marginRight: number;
  /** The page's own middle, poppler's frame. */
  middle: number;
  /** The right edges running text is set to, by frame. */
  justified: ReadonlyMap<Frame, number>;
  /** {@link DocumentFrame.ragged}. */
  ragged: number;
}

/** The middle a paragraph is centred on, in the area, or null. */
function middleOf(
  lines: readonly PlacedTextLine[],
  frame: Frame,
  ctx: PageContext,
): number | null {
  const middles = lines.map((l) => (l.x0 + l.x1) / 2);
  for (const at of [
    (frame.left + frame.right) / 2,
    ...(frame.column ? [] : [ctx.middle]),
  ])
    if (middles.every((m) => Math.abs(m - at) <= 2))
      return frame.column ? ctx.area / 2 : at - frame.left;
  return null;
}

/** A paragraph of one cell. `beside` are the paragraphs before and after. */
function placeProse(
  p: Measured,
  beside: readonly (Measured | undefined)[],
  ctx: PageContext,
): Across {
  const lines = p.lines[0]!;
  const { frame } = p;
  const { area } = ctx;
  const list = isListItem(p.cells[0]!);
  const x0s = lines.map((l) => l.x0);
  const insets = x0s.map((x) => x - frame.left);
  const ends = lines.map((l) => frame.right - l.x1);
  const inmost = least(insets);
  // Set beside the text area, not in it: a note in the page's margin.
  const from = least(x0s);
  const to = most(lines.map((l) => l.x1));
  if (
    lines.length > 1 &&
    Math.min(to, frame.right) - Math.max(from, frame.left) < (to - from) / 2
  )
    return {};
  if (lines.length === 1) {
    const line = lines[0]!;
    const left = insets[0]!;
    const right = ends[0]!;
    if (list) return placeItem(p, left, ctx);
    if (right <= AT_FRAME && right > -8 && left > 36)
      return across({ align: "right", right: right > 0.5 ? right : 0 });
    // The same left edge as the line above or below, another right one: it
    // stands under it, wherever its middle is.
    const under = beside.some((q) => {
      const other = q?.lines[0];
      return other?.some(
        (l) => Math.abs(l.x0 - line.x0) <= 1 && Math.abs(l.x1 - line.x1) > 4,
      );
    });
    const middle = under ? null : middleOf(lines, frame, ctx);
    if (middle !== null && left > 18 && right > 18)
      return centred(middle, area);
    return placeLine(left, setWidth(p, 0, line), ctx);
  }
  if (!list && spread(x0s) > SAME_EDGE) {
    const shared = spread(ends) <= SAME_EDGE;
    if (shared && inmost > 18 && Math.abs(ends[0]!) <= AT_FRAME)
      return across({ align: "right", right: Math.max(0, ends[0]!) });
    const middle = middleOf(lines, frame, ctx);
    if (middle !== null && spread(lines.map((l) => l.x1 - l.x0)) > 4)
      return centred(middle, area);
  }
  const rest = x0s.slice(1);
  // The left edge most of its lines share, with any other set in from it (two
  // paragraphs of a book poppler read as one). Without one, nothing says where
  // it stands.
  const edgeX = least(rest);
  if (
    rest.filter((x) => x - edgeX <= SAME_EDGE).length <
    MOST_LINES * rest.length
  )
    return {};
  let left = edgeX - frame.left;
  let first = x0s[0]! - edgeX;
  if (Math.abs(first) < SAME_EDGE) first = 0;
  if (left < 2) left = 0;
  if (Math.abs(first) > 72) {
    left = Math.max(0, inmost);
    first = 0;
  }
  // A strip too narrow for its own longest line of the PDF is not its place.
  if (left > area * 0.75) return {};
  const edge = ctx.justified.get(frame);
  const own = most(lines.map((l) => l.x1));
  const full = lines.slice(0, -1);
  const block =
    full.filter((l) => own - l.x1 <= SAME_EDGE).length >=
      MOST_LINES * full.length &&
    ((edge !== undefined && Math.abs(own - edge) <= SAME_EDGE) ||
      (edge !== undefined && full.length >= 2) ||
      full.length >= 4);
  // Or most of them end at the frame's edge and the others hang a hyphen or a
  // comma past it: then the longest line is not where it is set to.
  const hung =
    edge !== undefined &&
    most(full.map((l) => l.x1)) <= edge + HANGS &&
    full.filter((l) => l.x1 >= edge - SAME_EDGE).length >=
      MOST_LINES * full.length;
  const inset = frame.right - (block || !hung ? own : edge);
  return {
    ...(list && first < 0 ? markerGap(p, -first) : {}),
    ...across({
      left,
      first,
      ...(block || hung
        ? {
            align: "both",
            right: !frame.column && inset > 2 ? inset : 0,
          }
        : { right: ctx.ragged }),
    }),
  };
}

/**
 * How much wider the space after a list marker has to be: the marker hangs
 * `hang` points out of the item's words. A family whose widths are not known
 * is measured as Arial, which is off by a point or so, not by the whole gap.
 */
function markerGap(p: Measured, hang: number): Across {
  const style = p.styles?.[0]?.[0] ?? null;
  const marker = `${p.pieces[0]![0]!.text.trim()} `;
  const known = wordWidth(marker, style);
  const set =
    known ??
    wordWidth(marker, {
      ...(style?.halfPoints ? { halfPoints: style.halfPoints } : {}),
    });
  const gap = set === null ? 0 : twips(hang - set);
  return gap >= 10 && gap <= 48 * TWIPS ? { markerGap: gap } : {};
}

/**
 * `a`, its two sides made smaller where they leave a paragraph less than its own
 * longest line in the PDF: first the right one, then the left.
 */
function withRoom(a: Across, p: Measured, ctx: PageContext): Across {
  const { left = 0, right = 0, firstLine = 0 } = a;
  if (left === 0 && right <= 0) return a;
  const area = twips(ctx.area);
  // Two points are what one edge may be off.
  const short = most(
    p.lines[0]!.map(
      (l, k) =>
        Math.min(area, twips(l.x1 - l.x0 - 2)) -
        (area - left - Math.max(0, right) - (k === 0 ? firstLine : 0)),
    ),
  );
  if (short <= 0) return a;
  const out = { ...a };
  const fromRight = Math.min(Math.max(0, right), short);
  const indent = Math.max(0, left - (short - fromRight));
  if (right > 0) out.right = right - fromRight;
  if (!out.right) delete out.right;
  if (left > 0) out.left = indent;
  if (!out.left) delete out.left;
  if (firstLine < -indent) out.firstLine = -indent;
  if (!out.firstLine) delete out.firstLine;
  return out;
}

/** One line at `left`, moved back as far as it needs to stay one line. */
function placeLine(from: number, width: number, ctx: PageContext): Across {
  // Left of the text area there is no room to give (until the review of
  // 2026-12-26 such a line, too wide for the area, was left to wrap).
  const left = Math.max(0, from);
  const set = width * FIT;
  const room = ctx.area - set;
  if (room >= left) return across({ left: left < 2 ? 0 : left });
  if (room >= 0) return across({ left: room < 2 ? 0 : room });
  // Wider than the text area: into the margin, if that is all it takes.
  return -room <= Math.min(ctx.marginRight - MIN_MARGIN, 0.1 * ctx.area)
    ? across({ right: Math.floor(room) })
    : {};
}

/** A list item of one line: its marker hangs, its text at the indent. */
function placeItem(p: Measured, from: number, ctx: PageContext): Across {
  const left = Math.max(0, from);
  const pieces = p.pieces[0]!;
  const at = across({ left });
  const hang = (pieces[1]?.box[0] ?? 0) - pieces[0]!.box[0];
  const set = setWidth(p, 0, p.lines[0]![0]!) * FIT;
  if (left + set > ctx.area) return placeLine(left, set / FIT, ctx);
  if (hang < 4 || hang > 48) return left < 2 ? {} : at;
  return {
    ...markerGap(p, hang),
    ...across({ left: left + hang, first: -hang }),
  };
}

/** A label's lines as the one line Word makes of them. */
function asOneRun(p: Measured, cell: number): PlacedTextLine {
  const lines = p.lines[cell]!;
  const run = { ...lines[0]!, to: lines[lines.length - 1]!.to };
  for (const l of lines.slice(1)) run.x1 += l.x1 - l.x0 + SPACE * (l.y1 - l.y0);
  return run;
}

/**
 * A label and its text of several lines: the text as it would stand alone,
 * the label hung out before its first line, a stop where the text starts. A
 * label too wide for that starts the paragraph, and the text comes after it.
 */
function placeLabelled(p: Measured, ctx: PageContext): Across {
  const n = p.cells.length;
  const { frame } = p;
  const last = <T>(xs: readonly T[] | undefined) => xs && [xs[n - 1]!];
  const body: Measured = {
    ...p,
    cells: last(p.cells)!,
    pieces: last(p.pieces)!,
    styles: last(p.styles),
    lines: last(p.lines)!,
  };
  const at = withRoom(placeProse(body, [], ctx), body, ctx);
  if (at.align === "center" || at.align === "right") return {};
  const label = Math.max(0, p.lines[0]![0]!.x0 - frame.left);
  const { left = 0, right } = at;
  const align = at.align === undefined ? {} : { align: at.align };
  const rest = { ...align, ...(right === undefined ? {} : { right }) };
  const tabs: { pos: number; kind: "left" | "right" }[] = [];
  let end = label;
  for (let k = 0; k < n; k++) {
    const line = k < n - 1 ? asOneRun(p, k) : p.lines[k]![0]!;
    const start = k === n - 1 ? left / TWIPS : line.x0 - frame.left;
    if (k > 0) {
      if (start < end + 1)
        return { ...rest, ...across({ left: label < 2 ? 0 : label }) };
      tabs.push({ pos: twips(start), kind: "left" });
      end = start;
    }
    if (k < n - 1) end += setWidth(p, k, line) * FIT;
  }
  const first = twips(label) - left;
  return {
    ...rest,
    ...(left > 0 ? { left } : {}),
    ...(first !== 0 ? { firstLine: first } : {}),
    tabs,
  };
}

/**
 * A line of pieces that stand apart: a stop where each piece starts, or ends
 * when that is the edge it keeps.
 */
function placeTabs(
  p: Measured,
  beside: readonly (Measured | undefined)[],
  ctx: PageContext,
): Across {
  const n = p.cells.length;
  if (n > MAX_TABS) return {};
  if (p.lines[n - 1]!.length > 1) return placeLabelled(p, ctx);
  const cells = p.lines.map((_, k) => asOneRun(p, k));
  if (cells.some((c, k) => k > 0 && c.x0 <= cells[k - 1]!.x1)) return {};
  const { frame } = p;
  const { area } = ctx;
  const left = Math.max(0, cells[0]!.x0 - frame.left);
  const tabs: { pos: number; kind: "left" | "right" }[] = [];
  let end = left + setWidth(p, 0, cells[0]!) * FIT;
  if (end > area) return {};
  for (let k = 1; k < n; k++) {
    const cell = cells[k]!;
    const width = setWidth(p, k, cell) * FIT;
    const x0 = cell.x0 - frame.left;
    const x1 = cell.x1 - frame.left;
    // The rows above and below, piece for piece, when they have as many.
    const others = beside.flatMap((q) =>
      q && q.cells.length === n && q.lines[k]!.length === 1
        ? [q.lines[k]![0]!]
        : [],
    );
    const sameLeft = others.some((o) => Math.abs(o.x0 - cell.x0) <= 1);
    const sameRight = others.some((o) => Math.abs(o.x1 - cell.x1) <= 1);
    const right =
      !sameLeft &&
      (sameRight || (k === n - 1 && Math.abs(area - x1) <= AT_FRAME));
    const asRight = right || x0 + width > area;
    const pos = asRight ? Math.min(x1, area) : x0;
    const start = asRight ? pos - width : pos;
    if (start < end + 1) return {};
    tabs.push({ pos: twips(pos), kind: asRight ? "right" : "left" });
    end = start + width;
  }
  return { ...across({ left: left < 2 ? 0 : left }), tabs };
}

/** The edge the running text of each frame is set to, where it is justified. */
function justifiedEdges(page: readonly Measured[]): Map<Frame, number> {
  const ends = new Map<Frame, number[]>();
  for (const p of page) {
    if (p.inTable) continue;
    const full = p.lines[p.lines.length - 1]!.slice(0, -1).map((l) => l.x1);
    if (full.length === 0) continue;
    const known = ends.get(p.frame);
    if (known) for (const x of full) known.push(x);
    else ends.set(p.frame, full);
  }
  const out = new Map<Frame, number>();
  for (const [frame, xs] of ends) {
    if (xs.length < 3) continue;
    const edge = [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const at = xs.filter((x) => Math.abs(x - edge) <= SAME_EDGE).length;
    // A quotation set in may keep an edge of its own; ragged lines do not,
    // and they run past what looks like one. A hyphen a program hangs in the
    // margin does by a point or two, and one line in twenty may not fit.
    const past = xs.filter((x) => x > edge + HANGS).length;
    // Three ragged lines may end this close by chance, not on one point.
    const three = at === 3 ? 0.5 : SAME_EDGE;
    const alike = xs.filter((x) => Math.abs(x - edge) <= three).length;
    if (alike >= 3 && at >= 0.6 * xs.length && past * 20 <= xs.length)
      out.set(frame, edge);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 *  Down the page
 * ------------------------------------------------------------------ */

/** What one block of the document takes, down the page: points. */
interface Extent {
  /** The first and last baselines, in the PDF. */
  first: number;
  last: number;
  /** Word's: above the first baseline, below the last, and the whole. */
  above: number;
  below: number;
  height: number;
  /** A table cannot carry the space above it. */
  table: boolean;
  /** Where it stands in the PDF says nothing of the blocks around it. */
  loose?: boolean;
}

const baseline = (l: PlacedTextLine) => l.y0 + BASELINE_SHARE * (l.y1 - l.y0);

/** The line Word gives a line's words: size and height, points. */
export function lineOf(
  styles: readonly (DocxRunStyle | null)[] | undefined,
  line: PlacedTextLine,
) {
  let height = 0;
  let size = 0;
  let known = true;
  for (let k = line.from; k < line.to; k++) {
    const style = styles?.[k];
    const pt = (style?.halfPoints ?? WORD_DEFAULT_HALF_POINTS) / 2;
    const ems = LINE_HEIGHTS[style?.typeface ?? ""];
    if (ems === undefined) known = false;
    height = Math.max(height, pt * (ems ?? OTHER_LINE_HEIGHT));
    size = Math.max(size, pt);
  }
  return { height, size, known };
}

const wordLine = (p: ToPlace, cell: number, line: PlacedTextLine) =>
  lineOf(p.styles?.[cell], line);

/** The line spacing of a paragraph, and what it takes. */
function lineSpacing(
  p: Measured,
  area: number,
): Pick<DocxPlacement, "line" | "lineRule"> & Extent {
  // A label and its text take the lines of the text.
  const n = p.lines.length;
  const prose = p.lines[n - 1]!.length > 1 ? p.lines[n - 1]! : [];
  const lines = prose.length > 0 ? prose : p.lines.flat();
  const set =
    prose.length > 0
      ? prose.map((l) => wordLine(p, n - 1, l))
      : p.lines.flatMap((ls, c) => ls.map((l) => wordLine(p, c, l)));
  // Of its lines, not of its tallest: one bigger word is no measure of the
  // others, and Word applies a multiple to each line's own height.
  const natural = pick(
    set.map((s) => s.height),
    0.5,
  );
  let first = Infinity;
  let last = -Infinity;
  for (const l of lines) {
    first = Math.min(first, baseline(l));
    last = Math.max(last, baseline(l));
  }
  let count = 1;
  let line = 240;
  let lineRule: DocxPlacement["lineRule"] = "auto";
  if (prose.length > 1) {
    const steps = prose
      .slice(1)
      .map((l, k) => baseline(l) - baseline(prose[k]!))
      .sort((a, b) => a - b);
    const step = steps[Math.floor((steps.length - 1) / 2)]!;
    if (step > natural * 1.01 && step <= natural * 3) {
      line = twips(step);
      lineRule = "atLeast";
    } else if (
      step < natural * 0.99 &&
      set.every((s) => s.known) &&
      set.filter((s) => Math.abs(s.height - natural) <= 0.02 * natural)
        .length >=
        MOST_LINES * set.length
    )
      line = Math.round(240 * Math.max(step / natural, 0.8));
    // A column over the whole width has fewer lines than the PDF's.
    count = p.frame.column
      ? Math.ceil(
          prose.reduce((s, l) => s + l.x1 - l.x0, 0) / Math.max(area, 1),
        )
      : prose.length;
  }
  /** What Word gives a line of this height. */
  const taken = (h: number) =>
    lineRule === "auto" ? (h * line) / 240 : Math.max(h, line / TWIPS);
  const heights = set.map((s) => taken(s.height));
  const sum = heights.reduce((a, b) => a + b, 0);
  // The cells of a row stand on one line, as tall as its tallest.
  const one = prose.length < 2;
  const tallest = most(heights);
  const size = most(set.map((s) => s.size));
  return {
    line,
    lineRule,
    first,
    last,
    above:
      (one ? tallest : heights[0]!) -
      BELOW_BASELINE * (one ? size : set[0]!.size),
    below: BELOW_BASELINE * (one ? size : set[set.length - 1]!.size),
    height: one ? tallest : (sum * count) / prose.length,
    table: false,
    ...(p.turned ? { loose: true } : {}),
  };
}

/** A block of a page, in the document's order. */
export type PageItem =
  | { kind: "text"; index: number }
  /** Its edges in the PDF, and what it takes in Word: points. */
  | { kind: "picture"; top: number; bottom: number; height: number }
  /** A Word table, by its rows' paragraphs. */
  | {
      kind: "table";
      rows: readonly number[];
      /** Where the PDF draws its rows, and what they take in Word, points. */
      drawn?: { ys: readonly number[]; height: number };
    };

/** Under a picture's own line, which Word stands on the baseline. */
const PICTURE_BELOW = 3;
/** A row's border, points. */
const ROW_BORDER = 0.5;

/** What a table takes: each row as tall as its tallest cell. */
function tableExtent(rows: readonly Measured[]): Extent {
  let height = 0;
  let above = 0;
  let below = 0;
  let first = 0;
  let last = 0;
  rows.forEach((p, r) => {
    let row = 0;
    p.lines.forEach((lines, c) => {
      let cell = 0;
      for (const line of lines) {
        const set = wordLine(p, c, line);
        cell += set.height;
        if (r === 0)
          above = Math.max(above, set.height - BELOW_BASELINE * set.size);
        below = BELOW_BASELINE * set.size;
        last = Math.max(last, baseline(line));
      }
      if (r === 0 && lines[0]) first = Math.max(first, baseline(lines[0]));
      row = Math.max(row, cell);
    });
    height += row + ROW_BORDER;
  });
  return { height, above, below, first, last, table: true };
}

/** What a drawn table takes: `height` is what its rows do in Word. */
const drawnExtent = (ys: readonly number[], height: number): Extent => ({
  height,
  above: 0,
  below: 0,
  first: ys[0]!,
  last: ys[ys.length - 1]!,
  table: true,
});

/**
 * The space above each block, points: the PDF's distance less what Word's own
 * lines take, all of them made smaller together when the page would not hold
 * them. The first is the distance from the top margin. `reserve` is kept free
 * at the foot of a page that needs it: Word breaks lines anew, and one more
 * of them would take the page's last line onto a page of its own.
 */
function placeDown(
  extents: readonly Extent[],
  top: number,
  room: number,
  reserve: number,
): number[] {
  let prev: Extent | undefined;
  /** What the loose ones since `prev` take. */
  let between = 0;
  const gaps = extents.map((e, k) => {
    if (e.loose) {
      const gap = k === 0 ? 0 : UNKNOWN_GAP;
      between += gap + e.height;
      return gap;
    }
    const over = prev;
    const taken = between;
    prev = e;
    between = 0;
    if (!over) return Math.max(0, e.first - e.above - top - taken);
    const step = e.first - over.last;
    // Back up the page, to the next column or the other half of a header.
    if (step < -2) return UNKNOWN_GAP;
    return Math.max(0, step - over.below - e.above - taken);
  });
  const sum = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0);
  const blocks = sum(extents.map((e) => e.height));
  const wanted = sum(gaps);
  if (blocks + wanted + reserve <= room || wanted === 0) return gaps;
  // Longer than a page with no space at all: small ones, as a page that
  // runs on has.
  if (blocks >= room) return gaps.map((g) => Math.min(g, 2 * UNKNOWN_GAP));
  const left = Math.max((room - blocks) / 2, room - blocks - reserve);
  return gaps.map((g) => (g * left) / wanted);
}

/* ------------------------------------------------------------------ *
 *  A page
 * ------------------------------------------------------------------ */

export interface PagePlacement {
  /** One per item: its place; null for a table, which has none of these. */
  items: (DocxPlacement | null)[];
  /**
   * Space between the top margin and the page's first line, twips. Not in the
   * first item's `before`: Word ignores that after a page break.
   */
  start: number;
}

/** One page, measured across; {@link placePage} then places it down. */
export interface MeasuredPage {
  paragraphs: readonly Measured[];
  frame: Frame;
  across: Across[];
  /** Where a box of `width` points at `x0`..`x1` stands in the text area. */
  boxAt: (x0: number, x1: number, width: number) => Across;
  /**
   * Where a table whose first text is at `x` starts, twips, when it may be
   * `room` points wide ({@link tableRoom}). With a `mirror`, `x` and the
   * answer are counted from the right (`../pdf-text/reading-side`).
   */
  tableAt: (
    x: number,
    columns: readonly number[],
    room: number,
    mirror?: number | null,
  ) => number;
  /**
   * The same for a table drawn from `x0` to `x1`, whose cells have `white`
   * twips beside their text. It stands where it is drawn, in the margins of
   * the text too, but no nearer to the page's edge than {@link MIN_MARGIN}.
   */
  drawnAt: (
    x0: number,
    x1: number,
    columns: readonly number[],
    white: number,
    mirror?: number | null,
  ) => number;
}

/** Turned words as the one upright line Word makes of them. */
function asOneLine(pieces: readonly FlowPiece[]): PlacedTextLine {
  const boxes = pieces.map((p) => p.box);
  return {
    x0: least(boxes.map((b) => b[0])),
    x1: most(boxes.map((b) => b[2])),
    y0: least(boxes.map((b) => b[1])),
    y1: most(boxes.map((b) => b[3])),
    from: 0,
    to: pieces.length,
  };
}

/** Are these words fit to be placed: upright, and most of a known size? */
export function isPlaceable(
  page: PlacementPage,
  matched: number,
  total: number,
): boolean {
  if (total === 0 || matched < MIN_STYLED * total) return false;
  return !isSideways(page.pieces.flat(2));
}

export function measurePage(
  page: PlacementPage,
  toPlace: readonly ToPlace[],
  margins: DocumentFrame,
  width: number,
  extent = pageExtent(page),
): MeasuredPage | null {
  if (!extent) return null;
  const area = width - margins.left - margins.right;
  const frame = pageFrame(page, extent, margins, width);
  const turned = toPlace.map((p) => !p.inTable && isTurned(p.pieces));
  const lines = toPlace.map((p, i) =>
    p.pieces.map((pieces) =>
      turned[i] && pieces.length > 0
        ? [asOneLine(pieces)]
        : printedLines(pieces),
    ),
  );
  const frames = columnsOf(
    lines.map((cells, i) => (turned[i] ? [] : cells.flat())),
    frame,
  );
  const paragraphs = toPlace.map((p, i): Measured => ({
    ...p,
    lines: lines[i]!,
    frame: frames[i]!,
    turned: turned[i]!,
  }));
  const ctx: PageContext = {
    area,
    marginRight: margins.right,
    middle: (page.box[0] + page.box[2]) / 2,
    justified: justifiedEdges(paragraphs),
    ragged: margins.ragged ?? 0,
  };
  const columns = [...new Set(frames)].filter((f) => f.column);
  const frameOf = (x0: number, x1: number) =>
    columns.find((c) => x0 >= c.left - 2 && x1 <= c.right + 2) ?? frame;
  /** How far `x0` is from the side of its frame that x is counted from. */
  const fromEdge = (x0: number, x1: number, mirror: number | null) =>
    mirror === null
      ? x0 - frameOf(x0, x1).left
      : frameOf(mirror - x1, mirror - x0).right - (mirror - x0);
  return {
    paragraphs,
    frame,
    across: paragraphs.map((p, i) => {
      if (
        p.inTable ||
        p.turned ||
        p.lines.some((l) => l.length === 0) ||
        p.fromRight ||
        p.cells.some((c) => RTL.test(c))
      )
        return {};
      const beside = [paragraphs[i - 1], paragraphs[i + 1]].filter(
        (q) => q && !q.inTable,
      );
      return p.cells.length === 1
        ? withRoom(placeProse(p, beside, ctx), p, ctx)
        : placeTabs(p, beside, ctx);
    }),
    boxAt: (x0, x1, boxWidth) => {
      const f = frameOf(x0, x1);
      const left = x0 - f.left;
      const right = f.right - x1;
      const room = area - boxWidth;
      if (room < 2) return {};
      const middle = (x0 + x1) / 2 - f.left;
      if (Math.abs(middle - (f.right - f.left) / 2) <= 3)
        return across({ align: "center" });
      if (right <= AT_FRAME && left > 36) return across({ align: "right" });
      return across({ left: left < 2 ? 0 : Math.min(left, room) });
    },
    tableAt: (x, widths, room, mirror = null) => {
      const total = widths.reduce((s, w) => s + w, 0);
      const spare = Math.floor(room * TWIPS) - total;
      return Math.max(0, Math.min(twips(fromEdge(x, x, mirror)), spare));
    },
    drawnAt: (x0, x1, widths, white, mirror = null) => {
      const total = widths.reduce((s, w) => s + w, 0);
      const at = twips(fromEdge(x0, x1, mirror)) + white;
      const margin = mirror === null ? margins.left : margins.right;
      const least = twips(MIN_MARGIN) - twips(margin) + white;
      const most = least + twips(width) - 2 * twips(MIN_MARGIN) - total;
      return Math.max(least, Math.min(at, most));
    },
  };
}

/** The whole place of every block of a page, its items in document order. */
export function placePage(
  measured: MeasuredPage,
  items: readonly PageItem[],
  o: {
    /** The page's top edge in poppler's frame, plus the top margin. */
    top: number;
    /** The height of the text area, points. */
    room: number;
    area: number;
  },
): PagePlacement {
  const plain = { line: 240, lineRule: "auto" as const };
  const spacing = items.map((item): ReturnType<typeof lineSpacing> => {
    if (item.kind === "table") {
      const rows = item.rows.map((i) => measured.paragraphs[i]!);
      return {
        ...plain,
        ...(item.drawn
          ? drawnExtent(item.drawn.ys, item.drawn.height)
          : tableExtent(rows)),
      };
    }
    if (item.kind === "picture")
      return {
        ...plain,
        first: item.top,
        last: item.bottom,
        above: 0,
        below: PICTURE_BELOW,
        height: item.height + PICTURE_BELOW,
        table: false,
      };
    return lineSpacing(measured.paragraphs[item.index]!, o.area);
  });
  // The page's first paragraph, nobody's text, is one point tall.
  const running = items.flatMap((item, k) =>
    item.kind === "text" &&
    (measured.paragraphs[item.index]!.lines.at(-1)?.length ?? 0) > 1
      ? [spacing[k]!.above + spacing[k]!.below]
      : [],
  );
  const reserve = running.length > 0 ? pick(running, 0.5) : 0;
  const gaps = placeDown(spacing, o.top, o.room - 1, reserve).map(twips);
  return {
    start: gaps[0] ?? 0,
    items: items.map((item, k) => {
      if (item.kind === "table") return null;
      return {
        before: k === 0 ? 0 : gaps[k]!,
        // A table cannot say how far it stands from what is above it: the
        // paragraph above it does.
        after: spacing[k + 1]?.table ? gaps[k + 1]! : 0,
        line: spacing[k]!.line,
        lineRule: spacing[k]!.lineRule,
        ...(item.kind === "text" ? measured.across[item.index]! : {}),
      };
    }),
  };
}
