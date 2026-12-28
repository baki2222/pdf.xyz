import { CELL_GAP_EMS, isListItem, LONG_CELL_WORDS } from "../pdf-text/flow";
import { headingPairs } from "../pdf-text/heading-columns";
import { fitsAsCell as fitsAsCellIn } from "../pdf-text/table-grid";
import {
  columnsUnderWrapped,
  joinWrappedRows,
  linesOf,
  standsWrapped,
  stepBetween,
} from "./wrapped-rows";

/**
 * The table detector `extract-tables` runs on the worker, over pdftotext's
 * positioned words, and PDF to Markdown runs in the browser, over pdf.js's
 * items split into words (`@/lib/pdf/pdf-to-markdown-tables`). Its own module
 * since 2026-11-08 so the browser takes only this, never `./engine`'s ZIP and
 * XLSX writers. Moved verbatim; see `./engine` for the engine's contract.
 */

/** One positioned selectable-text run. Coordinates are PDF points; y grows upward. */
export interface PositionedTextItem {
  text: string;
  /** Left edge (PDF x). */
  x: number;
  /** Baseline/bottom (PDF y); larger y is higher on the page. */
  y: number;
  /** Rendered width of the run in points. */
  width: number;
  /** Rendered (font) height of the run in points. */
  height: number;
  /** How the page draws it, where the text is in reading order. */
  drawn?: string;
  /** See `DrawnWord` (`../pdf-text/parse`). */
  leads?: true;
}

/** One page's positioned text plus its media box, 1-based page number. */
export interface PdfLayoutPage {
  pageNumber: number;
  width: number;
  height: number;
  items: PositionedTextItem[];
  /**
   * The page reads from the right and its items are mirrored, so that its
   * first column, the rightmost, is the leftmost (`../pdf-text/reading-tables`).
   */
  rightToLeft?: boolean;
}

/** A detected table: its source page and its cells as ordered rows × columns. */
export interface DetectedTable {
  pageNumber: number;
  rows: string[][];
  /** Its first column is the rightmost one on the page. */
  rightToLeft?: true;
}

// ---------------------------------------------------------------------------
// Table detection
// ---------------------------------------------------------------------------

/**
 * Two words on one row belong to the same cell when the gap between them is
 * under this many line heights. A word space is ~0.3 of the height (Helvetica
 * 11pt: 3.06pt of 10.18pt, measured through poppler 25.07); a table gutter is
 * rarely under one em, and 0.5 still splits cells set half an em apart. A
 * justified line's stretched spaces are wider than this; `phrasesOf` joins
 * those by where they fall, not by how wide they are.
 */
export const PHRASE_GAP_HEIGHTS = 0.5;
/**
 * The same, for a gap in line with one of the table ROW above or below and not
 * of the very next line (`./wrapped-rows`). A word space placed by estimate can
 * come to half a height, and among more lines one is always in line with it.
 */
const ROW_GAP_HEIGHTS = 1;
/** A vertical gap over this many times a run's usual row pitch ends a table. */
export const TABLE_BREAK_PITCHES = 2;
/**
 * A first or last row further than this many row pitches from the rest of its
 * table, straddling its gutters, is not one of its rows ({@link looseEdge}).
 */
export const LOOSE_EDGE_PITCHES = 1.25;

/**
 * A region of more places than this, with more than so many to each run of
 * text, is a scatter and no table (2026-12-27). Each place takes memory, and a
 * page of runs that share no column has as many as its rows times its runs:
 * 4,000 rows took over a gigabyte, for a sheet with nothing but gaps.
 */
const SCATTER_PLACES = 100_000;
const SCATTER_PLACES_A_RUN = 50;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const hi = sorted[mid];
  const lo = sorted[mid - 1];
  if (hi === undefined) return 0;
  return sorted.length % 2 === 0 && lo !== undefined ? (lo + hi) / 2 : hi;
}

/**
 * Greedily cluster 1-D values into groups whose members are within
 * `tolerance` of the running cluster mean. Returns each cluster's mean, sorted
 * ascending.
 */
function clusterAnchors(values: number[], tolerance: number): number[] {
  if (values.length === 0) return [];
  const sorted = [...values].sort((a, b) => a - b);
  const clusters: { sum: number; count: number }[] = [];
  for (const value of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && value - last.sum / last.count <= tolerance) {
      last.sum += value;
      last.count += 1;
    } else {
      clusters.push({ sum: value, count: 1 });
    }
  }
  return clusters.map((c) => c.sum / c.count);
}

function nearestIndex(anchors: number[], value: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < anchors.length; i += 1) {
    const anchor = anchors[i];
    if (anchor === undefined) continue;
    const dist = Math.abs(anchor - value);
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

/** Words of one row that sit close enough together to be one cell's text. */
export interface Phrase {
  text: string;
  x0: number;
  x1: number;
  words: number;
  /** Its last line, when it is a cell of several (`./wrapped-rows`). */
  last?: string;
  /** The runs it is of, where the page is turned (`../pdf-text/sheet-marks`). */
  from?: PositionedTextItem[];
}

/** One printed row of the page: its phrases, left to right. */
export interface PageRow {
  y: number;
  /** Its last line's baseline, when it has more than one (`./wrapped-rows`). */
  low?: number;
  phrases: Phrase[];
  /** The words the phrases were joined from, left to right. */
  words?: readonly PositionedTextItem[];
}

export interface Span {
  start: number;
  end: number;
}

/** A row's words left to right, and the gaps between neighbours. */
interface WordRow {
  words: PositionedTextItem[];
  /** `gaps[i]` is the white space between `words[i]` and `words[i + 1]`. */
  gaps: Span[];
  height: number;
}

function wordRowOf(items: PositionedTextItem[], fallback: number): WordRow {
  const words = [...items].sort((a, b) => a.x - b.x);
  const gaps = words.slice(1).map((word, i) => ({
    start: words[i]!.x + words[i]!.width,
    end: word.x,
  }));
  const height = Math.max(0, ...words.map((w) => w.height)) || fallback;
  return { words, gaps, height };
}

/** A row's gaps at least {@link PHRASE_GAP_HEIGHTS} wide. */
function wideGaps(row: WordRow): Span[] {
  return row.gaps.filter(
    (g) => g.end - g.start >= PHRASE_GAP_HEIGHTS * row.height,
  );
}

/**
 * A row's words, left to right, joined into phrases. A gap splits two cells
 * when it is
 *  - {@link CELL_GAP_EMS} line heights or wider (the width PDF to Word splits
 *    a line into cells at), or
 *  - wider than a word space ({@link PHRASE_GAP_HEIGHTS}) and LINED UP with a
 *    gap as wide in the row above or below — a gutter runs down a table.
 * Every other gap joins its words: a word space, and the stretched space of a
 * JUSTIFIED line, which lands somewhere else on every line.
 *
 * Measured, poppler 25.07, `letterPdf`: justification stretched every space
 * of a line to 15.9pt in 11pt text, a space and a half. Split at every gap
 * wider than a word space, three such lines became a row of one-word cells
 * each, and a thirteen-column "table". Width alone cannot tell those spaces
 * from a tight gutter: the heading row of an auto-sized table
 * (`autoSizedTablePdf`), each heading as wide as its column, sets its
 * headings one padding apart, as evenly as justification — and those gaps
 * line up with the rows under it.
 */
function phrasesOf(
  row: WordRow,
  neighbours: readonly WordRow[],
  /** Lines of the table rows next to it: only a gap this wide counts there. */
  ofRows: readonly WordRow[] = [],
): Phrase[] {
  const { words, gaps, height } = row;
  const beside = neighbours.flatMap(wideGaps);
  const further = ofRows.flatMap((other) =>
    other.gaps.filter((g) => g.end - g.start >= ROW_GAP_HEIGHTS * other.height),
  );
  const splits = gaps.map((g) => {
    const width = g.end - g.start;
    if (width < PHRASE_GAP_HEIGHTS * height) return false;
    if (width >= CELL_GAP_EMS * height) return true;
    const inLine = (b: Span) => b.start < g.end && b.end > g.start;
    return (
      beside.some(inLine) ||
      (width >= ROW_GAP_HEIGHTS * height && further.some(inLine))
    );
  });
  const phrases: Phrase[] = [];
  words.forEach((word, i) => {
    const text = word.text.trim();
    const count = text.split(/\s+/).length;
    const last = phrases[phrases.length - 1];
    if (last && i > 0 && !splits[i - 1]) {
      last.text = `${last.text} ${text}`;
      last.x1 = Math.max(last.x1, word.x + word.width);
      last.words += count;
      last.from?.push(word);
    } else
      phrases.push({
        text,
        x0: word.x,
        x1: word.x + word.width,
        words: count,
        ...(word.drawn === undefined ? {} : { from: [word] }),
      });
  });
  return phrases;
}

/** {@link phrasesOf} for the rows of a page, top to bottom. */
export function phrasesOfRows(
  rows: readonly (readonly PositionedTextItem[])[],
): Phrase[][] {
  const wordRows = rows.map((items) => wordRowOf([...items], 0));
  return wordRows.map((row, r) =>
    phrasesOf(
      row,
      [wordRows[r - 1], wordRows[r + 1]].filter(
        (w): w is WordRow => w !== undefined,
      ),
    ),
  );
}

/**
 * The columns of a run of table rows, as x-spans between GUTTERS: x-ranges no
 * row's phrase covers. Columns come from whitespace, never from left edges, so
 * a column of right-aligned amounts under a left-aligned header is ONE column
 * (every one of its phrases overlaps the others), and a multi-word cell is one
 * phrase in one column.
 *
 * One row in three may bridge a gutter the others agree on — a header that
 * spans two columns — without merging them, but only when every phrase over
 * that range crosses it end to end. A phrase that sits INSIDE the range (a
 * header over a column its rows leave empty) is a column of its own, not a
 * bridge.
 */
function columnsOf(rows: readonly PageRow[]): Span[] {
  const phrases = rows.flatMap((row) => row.phrases);
  const edges = [...new Set(phrases.flatMap((p) => [p.x0, p.x1]))].sort(
    (a, b) => a - b,
  );
  if (edges.length < 2) return [];
  const tolerated = Math.floor(rows.length / 3);
  // Each elementary interval between consecutive edges, with how many rows
  // cover it. Each phrase is read once: its row adds one where its cover
  // starts and takes one where it ends. Asking every row about every interval
  // made one tall page of 3,000 rows take 30 seconds (review of 2026-12-23).
  const at = new Map(edges.map((edge, i) => [edge, i]));
  const change = edges.map(() => 0);
  for (const row of rows) {
    const spans = row.phrases
      .filter((p) => p.x1 > p.x0)
      .sort((a, b) => a.x0 - b.x0);
    let covered = -Infinity;
    for (const { x0, x1 } of spans) {
      if (x1 <= covered) continue;
      const from = Math.max(x0, covered);
      change[at.get(from)!]! += 1;
      change[at.get(x1)!]! -= 1;
      covered = x1;
    }
  }
  let count = 0;
  const pieces = edges.slice(0, -1).map((start, i) => {
    count += change[i]!;
    return { start, end: edges[i + 1]!, count };
  });

  const gutters: Span[] = [];
  const addZeroRuns = (from: number, to: number) => {
    for (let i = from; i <= to; i++) {
      if (pieces[i]!.count > 0) continue;
      const start = pieces[i]!.start;
      while (i + 1 <= to && pieces[i + 1]!.count === 0) i++;
      gutters.push({ start, end: pieces[i]!.end });
    }
  };
  for (let i = 0; i < pieces.length; i++) {
    if (pieces[i]!.count > tolerated) continue;
    const from = i;
    while (i + 1 < pieces.length && pieces[i + 1]!.count <= tolerated) i++;
    const low = { start: pieces[from]!.start, end: pieces[i]!.end };
    const interior = from > 0 && i < pieces.length - 1;
    const bridged =
      tolerated > 0 &&
      interior &&
      phrases
        .filter((p) => p.x1 > low.start && p.x0 < low.end)
        .every((p) => p.x0 <= low.start && p.x1 >= low.end);
    if (bridged) gutters.push(low);
    else addZeroRuns(from, i);
  }

  const columns: Span[] = [];
  let start = edges[0]!;
  for (const gutter of gutters) {
    columns.push({ start, end: gutter.start });
    start = gutter.end;
  }
  columns.push({ start, end: edges[edges.length - 1]! });
  return columns;
}

/** The columns a phrase overlaps, by index. */
function overlapped(columns: readonly Span[], phrase: Phrase): number[] {
  const out: number[] = [];
  columns.forEach((span, i) => {
    if (phrase.x1 > span.start && phrase.x0 < span.end) out.push(i);
  });
  return out;
}

/** The column a phrase lands in: the leftmost it overlaps, else the nearest. */
function columnFor(columns: readonly Span[], phrase: Phrase): number {
  const hit = overlapped(columns, phrase)[0];
  if (hit !== undefined) return hit;
  let best = 0;
  let bestDist = Infinity;
  columns.forEach((span, i) => {
    const dist = Math.min(
      Math.abs(span.start - phrase.x1),
      Math.abs(phrase.x0 - span.end),
    );
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  });
  return best;
}

/**
 * A one-phrase row belongs to the table around or directly above it only when
 * it sits in ONE column past the first: a wrapped description, an amount-only
 * total. A title, caption, paragraph line or footer starts in the first column
 * or spans several, and ends the table there.
 */
function fitsAsCell(columns: readonly Span[], row: PageRow): boolean {
  const phrase = row.phrases[0]!;
  // One definition, shared with PDF to Word's wrapped cells (#28 slice 3).
  return fitsAsCellIn(
    columns.map((s) => [s.start, s.end] as const),
    phrase.x0,
    phrase.x1,
  );
}

/**
 * Join two neighbouring columns that no row fills both of, when the left one
 * holds only the FIRST row's cell and the right one two or more values. That is
 * a heading set flush LEFT over values set flush RIGHT in a column wider than
 * both (`reportTablesPdf`, "Staff"): no phrase of one overlaps the other, so
 * white space runs between them on every row and the gutter rule splits
 * them, one column holding only the heading. Joining never puts two cells of
 * one row together, so it cannot merge data; and it needs the heading row,
 * so two lines of runs that share no column — a staircase — stay apart.
 *
 * A heading set in the MIDDLE over values at the left has them on its other
 * side: {@link joinCentredHeadings}, first.
 */
function joinComplementaryColumns(cells: Phrase[][][]): Phrase[][][] {
  let out = joinCentredHeadings(cells);
  let c = 0;
  while (c + 1 < (out[0]?.length ?? 0)) {
    const a = out.map((row) => row[c]!.length > 0);
    const b = out.map((row) => row[c + 1]!.length > 0);
    const disjoint = a.every((filled, r) => !(filled && b[r]));
    const heading = (f: boolean[]) =>
      f[0] === true && f.filter(Boolean).length === 1;
    const values = (f: boolean[]) => f.filter(Boolean).length >= 2;
    if (disjoint && heading(a) && values(b)) {
      out = out.map((row) => [
        ...row.slice(0, c),
        [...row[c]!, ...row[c + 1]!],
        ...row.slice(c + 2),
      ]);
      c = Math.max(0, c - 1);
    } else c += 1;
  }
  return out;
}

/**
 * Values without a heading, and a heading without values to the right of them
 * that no row fills both of: one column, its heading set in its middle (a
 * Polish invoice from Word, 2026-12-28). {@link headingPairs} says where such
 * halves pair without one left over. The first column alone does not count: its
 * names often have no heading. Every other one must have its own after the
 * join. And never a heading with its values to the right of it, which is
 * {@link joinComplementaryColumns}'.
 */
function joinCentredHeadings(cells: Phrase[][][]): Phrase[][][] {
  const filled = cells.map((row) => row.map((c) => c.length > 0));
  const to = headingPairs(filled);
  const joins = to.map(
    (at, c) =>
      c > 0 &&
      at === to[c - 1] &&
      filled[0]![c] === true &&
      filled.filter((row) => row[c - 1]).length >= 2,
  );
  // A column still without one says that the first row is no row of headings.
  const isHeaded = filled[0]!.every((has, c) => c === 0 || has || joins[c + 1]);
  if (joins.lastIndexOf(true) < 2 || !isHeaded) return cells;
  return cells.map((row) => {
    const out: Phrase[][] = [];
    row.forEach((phrases, c) => {
      if (joins[c]) out.push([...out.pop()!, ...phrases]);
      else out.push(phrases);
    });
    return out;
  });
}

/** The same for a page that reads from the right ({@link headingPairs}). */
function joinHeadings(cells: Phrase[][][]): Phrase[][][] {
  const to = headingPairs(cells.map((row) => row.map((c) => c.length > 0)));
  const count = (to.at(-1) ?? -1) + 1;
  if (count === to.length) return cells;
  return cells.map((row) => {
    const out: Phrase[][] = Array.from({ length: count }, () => []);
    row.forEach((phrases, c) => out[to[c]!]!.push(...phrases));
    return out;
  });
}

/** A candidate region: its rows top to bottom, and the columns they define. */
interface Region {
  rows: PageRow[];
  columns: Span[];
}

const isMulti = (row: PageRow) => row.phrases.length >= 2;

/**
 * The index of a first or last row that is set apart from the table and is
 * not one of its rows, or null: a row of two or more phrases more than
 * {@link LOOSE_EDGE_PITCHES} of the other rows' pitch away from them, with a
 * phrase that straddles one of THEIR gutters. That is the line above a header
 * or below a total that happens to hold two runs — an address beside a
 * `Period: …` note, a footer's text beside its page number — which, taken
 * in, laid its runs across the table's columns. A heading that spans the
 * columns under it sits at the table's own pitch and stays.
 */
function looseEdge(rows: readonly PageRow[]): number | null {
  if (rows.filter(isMulti).length < 3) return null;
  const pitchOf = (part: readonly PageRow[]) =>
    median(part.slice(1).map((row, i) => stepBetween(part[i]!, row)));
  const straddles = (row: PageRow, rest: readonly PageRow[]) => {
    const columns = columnsOf(rest.filter(isMulti));
    return row.phrases.some((p) => overlapped(columns, p).length >= 2);
  };
  const [top, next] = [rows[0]!, rows[1]!];
  const below = rows.slice(1);
  if (
    stepBetween(top, next) > LOOSE_EDGE_PITCHES * pitchOf(below) &&
    straddles(top, below)
  )
    return 0;
  const end = rows.length - 1;
  const [bottom, prev] = [rows[end]!, rows[end - 1]!];
  const above = rows.slice(0, end);
  if (
    stepBetween(prev, bottom) > LOOSE_EDGE_PITCHES * pitchOf(above) &&
    straddles(bottom, above)
  )
    return end;
  return null;
}

/**
 * Settle a run of rows (starting and ending on multi-phrase rows) into
 * regions: compute its columns, and split it at the first one-phrase row that
 * does not fit them. Each part is settled again against its own columns.
 */
function settle(run: PageRow[]): Region[] {
  const first = run.findIndex(isMulti);
  let last = run.length - 1;
  while (last >= 0 && !isMulti(run[last]!)) last -= 1;
  if (first === -1 || first === last) return [];
  const rows = run.slice(first, last + 1);
  const loose = looseEdge(rows);
  if (loose !== null)
    return settle(loose === 0 ? rows.slice(1) : rows.slice(0, -1));
  const columns = columnsOf(rows.filter(isMulti));
  const breakAt = rows.findIndex(
    (row) => !isMulti(row) && !fitsAsCell(columns, row),
  );
  if (breakAt === -1) return [{ rows, columns }];
  return [
    ...settle(rows.slice(0, breakAt)),
    ...settle(rows.slice(breakAt + 1)),
  ];
}

/** Split rows wherever the vertical gap is far above the run's usual pitch. */
function splitAtGaps(rows: PageRow[]): PageRow[][] {
  if (rows.length < 2) return [rows];
  const gaps = rows.slice(1).map((row, i) => stepBetween(rows[i]!, row));
  const limit = TABLE_BREAK_PITCHES * median(gaps);
  const parts: PageRow[][] = [[rows[0]!]];
  rows.slice(1).forEach((row, i) => {
    if (gaps[i]! > limit) parts.push([row]);
    else parts[parts.length - 1]!.push(row);
  });
  return parts;
}

/**
 * The rules a region must pass to be reported as a table, so prose and
 * accidental alignments are not:
 *  - two columns each filled in two or more rows. Two lines of two runs
 *    that share no column — a staircase, as a letterhead's lines can be —
 *    are not a table;
 *  - a column of VALUES: one column in which every cell is under
 *    {@link LONG_CELL_WORDS} words, and fewer than half of them list items.
 *    Two columns of prose share baselines and gutters exactly like a table,
 *    and two bulleted lists side by side are short and aligned too
 *    (`columnListsPdf`); neither has such a column. PDF to Word tells a
 *    table from columns of text the same way (`pdf-text/flow`), and also
 *    asks that column's cells to share an edge; this does not;
 *  - no sentence WRAPS from one row into the next: a cell of
 *    {@link LONG_CELL_WORDS}+ words above a cell, in the same column, that
 *    starts in lowercase. That is a paragraph set beside a short list, whose
 *    list gives the region its column of values. Checked only between rows
 *    that each hold two or more phrases, so a table cell that wraps onto a
 *    one-phrase continuation row does not reject its table. A cell of several
 *    lines (`./wrapped-rows`) is asked about with its last one.
 */
function isTableGrid(
  rows: string[][],
  columnCount: number,
  multi: readonly boolean[],
  lastLines: readonly string[][],
): boolean {
  const filled = (cell: string | undefined) => (cell?.length ?? 0) > 0;
  const columnFilled = Array.from(
    { length: columnCount },
    (_, c) => rows.filter((cells) => filled(cells[c])).length,
  );
  if (columnFilled.filter((count) => count >= 2).length < 2) return false;
  const words = (cell: string) => cell.split(/\s+/).filter(Boolean).length;
  const columns = Array.from({ length: columnCount }, (_, c) => c);
  const hasValueColumn = columns.some((c) => {
    const cells = rows.map((row) => row[c] ?? "").filter(Boolean);
    const listItems = cells.filter(isListItem).length;
    return (
      cells.every((cell) => words(cell) < LONG_CELL_WORDS) &&
      2 * listItems < cells.length
    );
  });
  if (!hasValueColumn) return false;
  const wraps = rows
    .slice(1)
    .some(
      (below, i) =>
        multi[i] &&
        multi[i + 1] &&
        columns.some(
          (c) =>
            words(lastLines[i]![c] ?? "") >= LONG_CELL_WORDS &&
            /^\p{Ll}/u.test(below[c] ?? ""),
        ),
    );
  return !wraps;
}

/**
 * Recover the tables on a single page from its positioned WORDS — what
 * `pdftotext -bbox-layout` gives, one item per word.
 *
 *  1. Rows: words clustered by baseline, top to bottom.
 *  2. Phrases: a row's neighbouring words joined across word spaces and the
 *     stretched spaces of justified text (`phrasesOf`), so "North America"
 *     and "Unit price" are one cell each and a justified line one phrase.
 *     A cell on several lines is one phrase of one row, where the page sets
 *     its rows further apart than its lines (`./wrapped-rows`).
 *  3. Regions: runs of rows with two or more phrases, split at a vertical gap
 *     well above the run's pitch ({@link TABLE_BREAK_PITCHES}) and at any
 *     one-phrase row that is not a cell of the table (a title, a caption, a
 *     paragraph line), less a first or last row set apart that straddles the
 *     others' gutters (`looseEdge`). A page can hold several tables; each is
 *     its own.
 *  4. Columns: per region, from whitespace GUTTERS (see `columnsOf`), each
 *     phrase in the column it overlaps — so right-aligned amounts under a
 *     left-aligned header stay in one column.
 *  5. Each region passes `isTableGrid`, and is no scatter
 *     ({@link SCATTER_PLACES}), or is not reported.
 *
 * Until 2026-09-27 this clustered every WORD by its left edge over the whole
 * page and reported the page as one grid or none. On the words poppler
 * really gives, "Units sold" became two columns, a right-aligned amount
 * column two more, a title a data row, and a title plus one sentence of prose
 * made a page with a clean table report none; while every two-column prose
 * page was reported as a table. Its tests fed it one item per CELL and one
 * per LINE, shapes the extractor never emits. The tests now read captured
 * poppler output (`@/tests/poppler-samples`) and real poppler.
 *
 * Known limits: two tables side by side on the same rows read as one wide
 * table; a wrapped cell in the FIRST column ends its table where the rows stand
 * as near to each other as the lines of a cell; a centred one-line note
 * directly under a table can be taken as its last row.
 */
export function detectTablesOnPage(page: PdfLayoutPage): DetectedTable[] {
  return placeWholeTablesOnPage(page).tables.map(
    ({ pageNumber, rows, rightToLeft }) => ({
      pageNumber,
      rows,
      ...(rightToLeft ? { rightToLeft } : {}),
    }),
  );
}

/**
 * A detected table and where it sits: the row anchors (baseline y, PDF
 * points, y up) of its first and last rows.
 */
export interface DetectedTableRegion extends DetectedTable {
  top: number;
  bottom: number;
}

/** A detected table, its columns and its place among the page's rows. */
export interface PlacedTable extends DetectedTableRegion {
  /** Where each column of `rows` is printed, left to right. */
  columns: Span[];
  /** Its first and last row, as indexes into {@link PageTables.lines}. */
  from: number;
  to: number;
}

/** A page's printed rows, and the tables found among them. */
export interface PageTables {
  pageNumber: number;
  lines: PageRow[];
  tables: PlacedTable[];
  /** Those as printed that one with whole cells took the place of. */
  replaced?: PlacedTable[];
}

/**
 * {@link detectTablesOnPage}, with each table's vertical extent — what PDF to
 * Markdown needs to put the table where its lines were. The tables are the
 * same ones, and after them come those that took no cell together: a page that
 * has lost a line of a joined table (a running header) can still place these.
 */
export function detectTableRegionsOnPage(
  page: PdfLayoutPage,
): DetectedTableRegion[] {
  const { tables, replaced = [] } = placeWholeTablesOnPage(page);
  return [...tables, ...replaced];
}

/**
 * The tables of a page together with the rows around them: what a statement
 * needs (`./statement`), whose section names, and payments that stand alone
 * between two of them, are in no table.
 *
 * Every printed line is a row here: a statement joins the lines of a payment by
 * its own rules. {@link placeWholeTablesOnPage} is for everything else.
 */
export function placeTablesOnPage(page: PdfLayoutPage): PageTables {
  const { pageNumber } = page;
  const rows = rowsOfPage(page);
  return { pageNumber, lines: rows, tables: tablesAmong(rows, page) };
}

/**
 * Is a printed line all one text, however its gaps lie? Beside rows that are
 * further apart than the page's lines, a line of text under or over the table
 * is no longer set apart from it, and its word spaces were read as gutters.
 */
const isOneText = ({ low, phrases, words = [] }: PageRow) =>
  low === undefined &&
  phrases.length > 1 &&
  phrases.slice(1).every((phrase, i) => {
    const height = Math.max(0, ...words.map((w) => w.height));
    return phrase.x0 - phrases[i]!.x1 < ROW_GAP_HEIGHTS * height;
  });
const asOneText = (row: PageRow): PageRow => ({
  ...row,
  phrases: [
    {
      text: row.phrases.map((p) => p.text).join(" "),
      x0: row.phrases[0]!.x0,
      x1: row.phrases.at(-1)!.x1,
      words: row.phrases.reduce((n, p) => n + p.words, 0),
    },
  ],
});

/** The same, with a cell on several lines as one cell (`./wrapped-rows`). */
export function placeWholeTablesOnPage(page: PdfLayoutPage): PageTables {
  const as = placeTablesOnPage(page);
  const { lines, tables: printed } = as;
  const wordRow = (words: readonly PositionedTextItem[]) =>
    wordRowOf([...words], 0);
  /** The printed lines that turned out to be one text ({@link isOneText}). */
  const texts = new Set<number>();
  const rows = joinWrappedRows(lines, (line, beside, ofRows) =>
    phrasesOf(wordRow(line), beside.map(wordRow), ofRows.map(wordRow)),
  ).map((row) => {
    if (!isOneText(row)) return row;
    texts.add(lines.findIndex((line) => line.y === row.y));
    return asOneText(row);
  });
  // Where no row was joined, or no table came of it, the page is as printed.
  if (rows.length === lines.length) return as;
  const meets = (a: PlacedTable, b: PlacedTable) =>
    a.from <= b.to && a.to >= b.from;
  // One that would lose a line or a column of a table is not better than it,
  // but for a line of text that was taken for the table's first or last row.
  const covers = (table: PlacedTable, old: PlacedTable) =>
    lines.every(
      (_, i) =>
        i < old.from ||
        i > old.to ||
        (i >= table.from && i <= table.to) ||
        texts.has(i),
    );
  /** The columns that something other than such a line stands in. */
  const columnsOf = (old: PlacedTable) =>
    old.columns.filter((_, c) =>
      old.rows.some((row, i) => row[c] !== "" && !texts.has(old.from + i)),
    ).length;
  const whole = tablesAmong(rows, page, lines).filter((table) =>
    printed.every(
      (old) =>
        !meets(table, old) ||
        (covers(table, old) && table.columns.length >= columnsOf(old)),
    ),
  );
  const isReplaced = (old: PlacedTable) => whole.some((t) => meets(t, old));
  const tables = [...printed.filter((old) => !isReplaced(old)), ...whole].sort(
    (a, b) => a.from - b.from,
  );
  return { ...as, tables, replaced: printed.filter(isReplaced) };
}

/** The printed lines of a page, top to bottom. */
function rowsOfPage(page: PdfLayoutPage): PageRow[] {
  const items = page.items.filter((item) => item.text.trim().length > 0);
  if (items.length === 0) return [];

  const medianHeight = median(items.map((item) => item.height)) || 10;
  const rowTolerance = Math.max(2, medianHeight * 0.6);

  // Rows: cluster by vertical anchor, then order top-to-bottom.
  const rowAnchors = clusterAnchors(
    items.map((item) => item.y),
    rowTolerance,
  )
    .slice()
    .sort((a, b) => b - a);
  const rowItems: PositionedTextItem[][] = rowAnchors.map(() => []);
  for (const item of items)
    rowItems[nearestIndex(rowAnchors, item.y)]!.push(item);
  const wordRows = rowItems.map((its) => wordRowOf(its, medianHeight));
  return rowAnchors.map((y, r) => ({
    y,
    words: wordRows[r]!.words,
    phrases: phrasesOf(
      wordRows[r]!,
      [wordRows[r - 1], wordRows[r + 1]].filter(
        (w): w is WordRow => w !== undefined,
      ),
    ),
  }));
}

/**
 * The tables among these rows. With `lines`, the page's own, the rows may be
 * of several of them, and only tables with such a row are given.
 */
function tablesAmong(
  rows: readonly PageRow[],
  page: PdfLayoutPage,
  lines?: readonly PageRow[],
): PlacedTable[] {
  // Too few words for a table, but still lines: a statement's last page can
  // hold one payment of three words.
  if (rows.reduce((n, row) => n + (row.words?.length ?? 0), 0) < 4) return [];

  const { pageNumber } = page;
  // Candidate regions: every row from the first multi-phrase one down, cut
  // at large vertical gaps, then settled against their own columns — which
  // is where titles, captions and paragraph lines drop out.
  const firstMulti = rows.findIndex(isMulti);
  const regions: Region[] =
    firstMulti === -1
      ? []
      : splitAtGaps(rows.slice(firstMulti)).flatMap(settle);

  // A region's tail: one-phrase rows directly below its last row that sit in
  // one of its columns (an amount-only total). It stops at a row of two or
  // more phrases (one `looseEdge` left out), at a gap over
  // TABLE_BREAK_PITCHES of the table's pitch (a page number under a column),
  // and at a row that does not fit as a cell (a note spanning columns, a
  // mark past the right edge).
  const tables: PlacedTable[] = [];
  for (const region of regions) {
    if (lines)
      region.columns = columnsUnderWrapped(region.rows, region.columns);
    const pitch = median(
      region.rows.slice(1).map((row, i) => stepBetween(region.rows[i]!, row)),
    );
    let at = rows.indexOf(region.rows[region.rows.length - 1]!);
    for (let next = rows[at + 1]; next; next = rows[at + 1]) {
      if (
        isMulti(next) ||
        stepBetween(rows[at]!, next) > TABLE_BREAK_PITCHES * pitch ||
        !fitsAsCell(region.columns, next)
      )
        break;
      region.rows.push(next);
      at += 1;
    }

    if (lines && !standsWrapped(region.rows, region.columns)) continue;

    const places = region.rows.length * region.columns.length;
    const runs = region.rows.reduce((n, row) => n + row.phrases.length, 0);
    if (places > Math.max(SCATTER_PLACES, SCATTER_PLACES_A_RUN * runs))
      continue;

    const placed = region.rows.map((row) => {
      const cells: Phrase[][] = region.columns.map(() => []);
      for (const phrase of row.phrases)
        cells[columnFor(region.columns, phrase)]!.push(phrase);
      return cells;
    });
    const joined = page.rightToLeft
      ? joinHeadings(placed)
      : joinComplementaryColumns(placed);
    const grid = joined.map((cells) =>
      cells.map((phrases) => phrases.map((p) => p.text).join(" ")),
    );
    const lastLines = joined.map((cells) =>
      cells.map((phrases) => phrases.map((p) => p.last ?? p.text).join(" ")),
    );
    const top = region.rows[0]!;
    const bottom = region.rows[region.rows.length - 1]!;
    if (
      isTableGrid(
        grid,
        grid[0]?.length ?? 0,
        region.rows.map(isMulti),
        lastLines,
      )
    )
      tables.push({
        pageNumber,
        rows: grid,
        ...(page.rightToLeft ? { rightToLeft: true as const } : {}),
        top: top.y,
        bottom: bottom.low ?? bottom.y,
        columns: joined[0]!.map((_, c) => {
          const phrases = joined.flatMap((cells) => cells[c]!);
          return {
            start: Math.min(...phrases.map((p) => p.x0)),
            end: Math.max(...phrases.map((p) => p.x1)),
          };
        }),
        ...(lines
          ? { from: linesOf(top, lines)[0], to: linesOf(bottom, lines)[1] }
          : { from: at - region.rows.length + 1, to: at }),
      });
  }
  return tables;
}
