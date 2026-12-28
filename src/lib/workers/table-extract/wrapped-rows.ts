import { LONG_CELL_WORDS } from "../pdf-text/flow";
import type { PageRow, Phrase, PositionedTextItem, Span } from "./detect";

/**
 * Cells on more than one line, for the table finder (`./detect`): the printed
 * lines of one table row made into one row before the columns are looked for.
 *
 * Until 2026-12-28 every printed line was a row of its own. A cell that wrapped
 * in the FIRST column was then a line of text across the page, and ended the
 * table there; two cells that wrapped side by side read as a paragraph beside a
 * list, and the table was lost.
 *
 * What tells them apart is the space. The lines of a cell stand one line pitch
 * from each other, and two rows of a table further than that, by the space
 * above and below a cell. A cell of one line may stand at the top, the middle
 * or the bottom of its row. Where the rows stand as near as the lines do, as in
 * a Word table with no space set, nothing says which is which, and the lines
 * stay rows as they were.
 *
 * It only says what COULD be a row. `./detect` keeps it where a table comes of
 * it ({@link standsWrapped}), and else reads the page as it is printed.
 */

/** Two rows are further apart than the lines of a cell by this factor. */
export const ROW_STEP_RATIO = 1.15;
/** The steps between the lines of one cell are even, to this factor. */
const EVEN = 1.08;
/** Lines of a cell are no further apart than this, in letter heights. */
const WIDEST_PITCH_HEIGHTS = 2.2;
/** More lines than this in one row is a page of text. */
const MOST_LINES = 60;
/** So many short lines, none going on in the next, are a column of names. */
const NAMES = 4;

/** A row, and the first and last of the page's lines that it is made of. */
interface JoinedRow extends PageRow {
  /** The baseline of its last line, when there is more than one. */
  low?: number;
  from: number;
  to: number;
}

/** From the last line of `above` to the first of `below`. */
export const stepBetween = (above: PageRow, below: PageRow) =>
  (above.low ?? above.y) - below.y;

interface Piece extends Phrase {
  line: number;
  y: number;
  height: number;
}

/** Each line's phrases with the baseline and height of their own words. */
function piecesOf(rows: readonly PageRow[]): Piece[][] {
  return rows.map((row, line) =>
    row.phrases.map((phrase) => {
      const own = (row.words ?? []).filter(
        (w) => w.x >= phrase.x0 && w.x < phrase.x1,
      );
      return {
        ...phrase,
        line,
        y: own[0]?.y ?? row.y,
        height: Math.max(0, ...own.map((w) => w.height)),
      };
    }),
  );
}

const overlap = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
const spanOf = (p: Phrase): Span => ({ start: p.x0, end: p.x1 });

/** The pitch of the cell that `line` begins or is part of, or null. */
function pitchFrom(pieces: readonly Piece[][], line: number): number | null {
  let pitch: number | null = null;
  // A cell in the middle of its row stands between two lines of the next one.
  for (const piece of pieces[line]!)
    for (const next of [
      ...(pieces[line + 1] ?? []),
      ...(pieces[line + 2] ?? []),
    ]) {
      if (!overlap(spanOf(piece), spanOf(next))) continue;
      const step = piece.y - next.y;
      if (step > 0 && step <= WIDEST_PITCH_HEIGHTS * piece.height)
        pitch = Math.min(pitch ?? step, step);
    }
  return pitch;
}

/** A number, an amount, a date in figures: nothing that runs over a line. */
const FIGURES = /^[\p{Sc}\p{P}\s]*\p{N}[\p{N}\p{P}\p{Sc}\s]*%?$/u;
const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;
/** A date or a number cut at its hyphen: "2026-03-" over "08". */
const isCutFigure = (above: string, below: string) =>
  /\p{N}[-\u2010]$/u.test(above) && /^\p{N}/u.test(below);
/** Does the text of `above` go on in `below`? */
const runsOn = (above: string, below: string) =>
  /^\p{Ll}/u.test(below) ||
  isCutFigure(above, below) ||
  // A script without capitals says nothing by them.
  (/^\p{Lo}/u.test(below) && wordCount(above) >= LONG_CELL_WORDS - 1);

/** Scripts that put no space between two words. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u3000-\u303f\uff00-\uffef]/u;

/** Two lines of a cell as one text, with every letter of both. */
function joinLines(above: string, below: string): string {
  const [end, start] = [[...above].at(-1)!, [...below][0]!];
  const isWhole =
    (UNSPACED.test(end) && UNSPACED.test(start)) ||
    /[\p{L}\p{N}][-\u2010\u00ad]$/u.test(above);
  return `${above}${isWhole ? "" : " "}${below}`;
}

/** The cells of the lines, left to right: phrases over one another are one. */
function cellsOf(lines: readonly Piece[][]): Piece[][] {
  const all = lines.flat().sort((a, b) => a.x0 - b.x0);
  const cells: { pieces: Piece[]; end: number }[] = [];
  for (const piece of all) {
    const last = cells.at(-1);
    if (last && piece.x0 < last.end) {
      last.pieces.push(piece);
      last.end = Math.max(last.end, piece.x1);
    } else cells.push({ pieces: [piece], end: piece.x1 });
  }
  return cells.map(({ pieces }) => pieces.sort((a, b) => a.line - b.line));
}

/** One row of these lines, or null when they are not the lines of one. */
function rowOfLines(
  rows: readonly PageRow[],
  lines: readonly Piece[][],
  from: number,
  pitch: number,
): JoinedRow | null {
  const cells = cellsOf(lines);
  if (cells.length < 2) return null;
  // Lines that all have every cell are rows, or two columns of text.
  if (lines.filter((line) => line.length === cells.length).length > 1)
    return null;
  const isEven = cells.every((cell) =>
    cell.slice(1).every((piece, i) => {
      const step = cell[i]!.y - piece.y;
      return step <= pitch * EVEN && step >= pitch / EVEN;
    }),
  );
  if (!isEven) return null;
  // The days of an empty time sheet stand under "Day" as near as lines do.
  const isNames = (cell: readonly Piece[]) =>
    cell.length >= NAMES &&
    !cell.slice(1).some((piece, i) => runsOn(cell[i]!.text, piece.text));
  if (cells.some(isNames)) return null;
  const pairs = cells.map((cell) =>
    cell.slice(1).map((piece, i) => [cell[i]!.text, piece.text] as const),
  );
  const isFigure = (a: string, b: string) =>
    FIGURES.test(b) && !isCutFigure(a, b);
  if (
    pairs.flat().some(([a, b]) => isFigure(a, b) && FIGURES.test(a)) ||
    // Two cells that go on beside one another are two rows as soon as not one
    // of them reads on, or one of them is a figure.
    (pairs.filter((cell) => cell.length > 0).length > 1 &&
      (pairs.flat().some(([a, b]) => isFigure(a, b)) ||
        !pairs.flat().some(([a, b]) => runsOn(a, b))))
  )
    return null;
  return {
    y: rows[0]!.y,
    low: rows.at(-1)!.y,
    from,
    to: from + rows.length - 1,
    words: rows.flatMap((row) => row.words ?? []),
    phrases: cells.map((cell) => ({
      text: cell.map((p) => p.text).reduce(joinLines),
      last: cell.at(-1)!.text,
      x0: Math.min(...cell.map((p) => p.x0)),
      x1: Math.max(...cell.map((p) => p.x1)),
      words: cell.reduce((n, p) => n + p.words, 0),
    })),
  };
}

/** From which line to which: one table row, by the space around it alone. */
type Block = readonly [from: number, to: number];

/** The page's lines in blocks, of one line or more, top to bottom. */
function blocksOf(rows: readonly PageRow[]): [Block, pitch: number][] {
  const pieces = piecesOf(rows);
  /** The white space from line `i` to the next, by their nearest words. */
  const steps = pieces
    .slice(1)
    .map(
      (below, i) =>
        Math.min(...pieces[i]!.map((p) => p.y)) -
        Math.max(...below.map((p) => p.y)),
    );
  const pitches = rows.map((_, line) => pitchFrom(pieces, line) ?? 0);
  const out: [Block, number][] = [];
  for (let from = 0; from < rows.length; from += 1) {
    const pitch = pitches[from]!;
    const isApart = (step: number | undefined) =>
      step === undefined || step >= pitch * ROW_STEP_RATIO;
    let to = from;
    while (
      isApart(steps[from - 1]) &&
      to + 1 < rows.length &&
      to - from < MOST_LINES &&
      steps[to]! <= pitch * EVEN
    )
      to += 1;
    // Lines nearer to each other than these: these are rows, and those a cell.
    const isRows = pitches
      .slice(from, to)
      .some((own) => own > 0 && own * EVEN < pitch);
    if (isRows || !isApart(steps[to])) to = from;
    out.push([[from, to], pitch]);
    from = to;
  }
  return out;
}

/**
 * The page's lines, those of one table row joined. `phrasesIn` splits a line
 * into cells by the gaps of the lines `beside` it, and by the wider ones of
 * all lines of the row above and the row below: next to a wrapped cell alone,
 * a row of figures has no gap to go by.
 */
export function joinWrappedRows(
  rows: readonly PageRow[],
  phrasesIn: (
    line: readonly PositionedTextItem[],
    beside: readonly (readonly PositionedTextItem[])[],
    ofRows: readonly (readonly PositionedTextItem[])[],
  ) => Phrase[],
): PageRow[] {
  const blocks = blocksOf(rows);
  if (blocks.length === rows.length) return [...rows];
  const wordsOf = ([from, to]: Block) =>
    rows.slice(from, to + 1).map((row) => row.words ?? []);
  const isNearWrapped = (b: number) =>
    [b - 1, b, b + 1].some((i) => {
      const block = blocks[i]?.[0];
      return block !== undefined && block[1] > block[0];
    });
  return blocks.flatMap(([block, pitch], b) => {
    const [from, to] = block;
    const printed = rows.slice(from, to + 1);
    if (!isNearWrapped(b)) return printed;
    const own = wordsOf(block);
    const ofRows = [blocks[b - 1], blocks[b + 1]].flatMap((other) =>
      other ? wordsOf(other[0]) : [],
    );
    const lines = printed.map((row, i) => ({
      ...row,
      phrases: phrasesIn(
        own[i]!,
        [rows[from + i - 1], rows[from + i + 1]].flatMap((line) =>
          line ? [line.words ?? []] : [],
        ),
        ofRows,
      ),
    }));
    if (to === from) return [{ ...lines[0]!, from, to }];
    const row = rowOfLines(lines, piecesOf(lines), from, pitch);
    return row ? [row] : printed;
  });
}

const isJoined = (row: PageRow) => row.low !== undefined;

/** The first and last of the page's lines that a row is made of. */
export function linesOf(
  row: PageRow | JoinedRow,
  lines: readonly PageRow[],
): Block {
  if ("from" in row) return [row.from, row.to];
  const at = lines.indexOf(row);
  return [at, at];
}

/**
 * The columns, without a gutter that is none: a heading in the middle of a wide
 * column stands clear of the short cells under it, and the two looked like two
 * columns. A wrapped cell fills its column, so where one lies over both, and no
 * row has something in each, they are one.
 */
export function columnsUnderWrapped(
  rows: readonly PageRow[],
  columns: readonly Span[],
): Span[] {
  const out: Span[] = [];
  for (const column of columns) {
    const last = out.at(-1);
    const isOne =
      last !== undefined &&
      rows.some((row) =>
        row.phrases.some(
          (p) =>
            p.last !== undefined &&
            overlap(last, spanOf(p)) &&
            overlap(column, spanOf(p)),
        ),
      ) &&
      rows.every(
        (row) =>
          row.phrases.filter(
            (p) => overlap(last, spanOf(p)) || overlap(column, spanOf(p)),
          ).length <= 1,
      );
    if (isOne) out[out.length - 1] = { start: last.start, end: column.end };
    else out.push(column);
  }
  return out;
}

/**
 * Is a region with rows of several lines a table? Its rows of ONE line say so:
 * two of them, or a heading over three columns or more. So do three rows of
 * three columns, as on the second page of a long table. An address beside a
 * date, twice, has none of it. And each joined cell has a column to itself.
 */
export function standsWrapped(
  rows: readonly PageRow[],
  columns: readonly Span[],
): boolean {
  const joined = rows.filter(isJoined);
  if (joined.length === 0) return false;
  const single = rows.filter(
    (row) => !isJoined(row) && row.phrases.length >= 2,
  );
  const isWide = columns.length >= 3;
  if (
    single.length < 2 &&
    !(isWide && (single[0] === rows[0] || joined.length >= 3))
  )
    return false;
  return joined.every((row) => {
    const at = row.phrases.map((p) =>
      columns.flatMap((c, i) => (overlap(c, spanOf(p)) ? [i] : [])),
    );
    return (
      at.every((of) => of.length <= 1) && new Set(at.flat()).size === at.length
    );
  });
}
