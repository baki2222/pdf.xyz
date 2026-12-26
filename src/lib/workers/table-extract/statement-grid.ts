/**
 * Where a bank statement's columns are, on each page (2026-12-26).
 *
 * The shared table finder (`./detect`) asks of any page: which white space runs
 * down all of these rows? A statement's page breaks that question three ways,
 * and on 300 made-up statements with known payments they were behind nearly
 * every wrong sheet:
 *
 *  - the short list of sums above the payments has no gap below it that marks
 *    its end, so its rows were read as the first rows of the table, and laid
 *    their own white space over the payments' columns;
 *  - columns stand closer together than the finder's rule for a gap, and one
 *    row in three may bridge two columns, so "05/01/2026 48,977.60 DR" became
 *    one cell and a page's Debit the next page's Credit;
 *  - a few short descriptions share a space, and it became a column.
 *
 * A statement tells more than white space does: its dates stand under each
 * other, its amounts end under each other, and a heading names them. So the
 * columns come from the dates and the amounts first, the text between them is
 * cut only where no text of the page crosses, and the first payment, with the
 * heading over it, is where the table starts. Every line that does not fit
 * those columns stays outside, where `./statement` reads or counts it.
 *
 * Extract Tables and PDF to Excel do not come here: their finder is unchanged.
 */
import {
  type PageRow,
  type PageTables,
  type PlacedTable,
  placeTablesOnPage,
  type PositionedTextItem,
  type Span,
} from "./detect";
import {
  BALANCE_LINE,
  figureIn,
  looksLikeAmount,
  looksLikeDate,
  NIL,
  TOTAL_LINE,
  YEAR,
} from "./statement-shapes";

type Kind = "date" | "amount" | "text";

/** Words printed one word space apart, and what they are together. */
interface Cell extends Span {
  text: string;
  kind: Kind;
  /** A dash or a bare zero where an amount would stand. */
  nil: boolean;
  words: readonly PositionedTextItem[];
}

export interface GridColumn extends Span {
  kind: Kind;
}

/** A table of a statement's page. */
export interface GridTable extends PlacedTable {
  /** Its columns are, one for one, those of the statement table before it. */
  carried: boolean;
  /** How far apart its page prints two payments, in points. */
  pitch: number;
  /** One of its rows has a date and something in a column of amounts. */
  paid: boolean;
}

export interface GridPage extends PageTables {
  tables: (PlacedTable | GridTable)[];
  /** Payments of a page that does not show which columns its amounts are in. */
  unplaced?: number;
  /** Its tables that are not of the statement, when its payments are not read. */
  aside?: PlacedTable[];
}

const CLOSE_SPACES = 1.25;
/** How far apart two edges of one column may be printed, in points. */
const EDGE = 2;
/** A line of text this many line heights under a payment is not part of it. */
const WRAP_HEIGHTS = 2.2;
/** Under a page's last payment, a line from the left edge must be closer. */
const FOOT_HEIGHTS = 1.7;
/** A gap this many row pitches wide ends the statement's table. */
const END_PITCHES = 3;
/** A heading row stands at most this many lines above the first date. */
const HEADING_LINES = 8;
/** No statement has more columns; a page that seems to is not one. */
const MOST_COLUMNS = 12;

const right = (word: PositionedTextItem) => word.x + word.width;
const middle = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
const overlap = (a: Span, b: Span) =>
  Math.min(a.end, b.end) - Math.max(a.start, b.start);

/**
 * The widest gap that is still a space between two words, for a height of one:
 * a page's foot is set smaller than its table.
 */
function wordSpace(rows: readonly (readonly PositionedTextItem[])[]): number {
  const gaps = rows
    .flatMap((row) =>
      row
        .slice(1)
        .map((word, i) => (word.x - right(row[i]!)) / (word.height || 10)),
    )
    .filter((gap) => gap > 0.1 && gap < 1);
  // Most small gaps are spaces: a third of the way up is one for certain.
  const space = gaps.sort((a, b) => a - b)[Math.floor(gaps.length / 3)] ?? 0;
  return Math.max(CLOSE_SPACES * space, 0.4);
}

const textOf = (words: readonly PositionedTextItem[]) =>
  words.map((word) => word.text.trim()).join(" ");

function cellOf(words: readonly PositionedTextItem[]): Cell {
  const text = textOf(words);
  const nil = NIL.test(text);
  const kind =
    nil || looksLikeAmount(text)
      ? "amount"
      : looksLikeDate(text)
        ? "date"
        : "text";
  return {
    text,
    kind,
    nil,
    words,
    start: words[0]!.x,
    end: Math.max(...words.map(right)),
  };
}

function cellsOf(words: readonly PositionedTextItem[], space: number): Cell[] {
  const groups: PositionedTextItem[][] = [];
  words.forEach((word, i) => {
    if (i > 0 && word.x - right(words[i - 1]!) <= space * (word.height || 10))
      groups.at(-1)!.push(word);
    else groups.push([word]);
  });
  return groups.map(cellOf).flatMap(cutPair);
}

/** Two figures in two columns a space apart: "01/01/26 436.33". */
function cutPair(cell: Cell): Cell[] {
  if (cell.kind !== "text" || cell.words.length > 2 * TYPED_WORDS)
    return [cell];
  for (let n = 1; n < cell.words.length; n++) {
    const a = cellOf(cell.words.slice(0, n));
    const b = cellOf(cell.words.slice(n));
    if (a.kind !== "text" && b.kind === "amount" && !a.nil && !b.nil)
      return [a, b];
  }
  return [cell];
}

/** How many words a date or an amount can have: "1 234 567,89 CR". */
const TYPED_WORDS = 5;

/**
 * The date a row begins with, cut from the text it ran into: a column as wide
 * as its dates leaves one space beside them.
 */
function leadingDate(first: Cell | undefined): readonly Cell[] {
  if (first?.kind === "date") return [first];
  if (first?.kind === "text")
    for (let n = Math.min(3, first.words.length - 1); n > 0; n--) {
      const date = cellOf(first.words.slice(0, n));
      if (date.kind === "date") return [date, cellOf(first.words.slice(n))];
    }
  return [];
}

function cutLeadingDate(cells: readonly Cell[], at: Span): readonly Cell[] {
  const [first, ...rest] = cells;
  const cut = leadingDate(first);
  return cut.length > 1 && Math.abs(first!.start - at.start) <= EDGE
    ? [...cut, ...rest]
    : cells;
}

/**
 * A balance one space before the text, in most rows: "8,123.16 CARD SHOP".
 * The text of all of them starts at one place, so it is a column's edge.
 */
function cutLeadingAmounts(
  rows: readonly (readonly Cell[])[],
): (readonly Cell[])[] {
  const cut = (cell: Cell): Cell[] => {
    if (cell.kind === "text")
      for (let n = Math.min(TYPED_WORDS, cell.words.length - 1); n > 0; n--) {
        const amount = cellOf(cell.words.slice(0, n));
        const text = cellOf(cell.words.slice(n));
        if (amount.kind === "amount" && !amount.nil && text.kind === "text")
          return [amount, text];
      }
    return [];
  };
  const starts = rows.flatMap((row) =>
    row.flatMap((cell) => cut(cell).slice(1)),
  );
  const at = middle(starts.map((text) => text.start));
  const stands = (text: Cell | undefined) =>
    !!text && Math.abs(text.start - at) <= EDGE;
  const count = starts.filter(stands).length;
  if (count < 3 || 2 * count <= rows.filter((r) => r.length > 1).length)
    return [...rows];
  return rows.map((row) =>
    row.flatMap((cell) => {
      const parts = cut(cell);
      return stands(parts[1]) ? parts : [cell];
    }),
  );
}

/**
 * Amounts that are not printed like the others: "204" or "204.1" among
 * "204.13", "287.23*", "131.82 OD". Alone they could be anything. What tells
 * is the place: they end where amounts of the page end, or of the page before.
 * A whole number needs a date or "Carried forward" beside it, or a page number and the "4455" of a
 * reference would be amounts. On a page that prints a date once for several
 * payments any text will do, but not where a page's balances end: a figure
 * there alone is no payment.
 */
function withOddAmounts(
  rows: readonly (readonly Cell[])[],
  before: readonly GridColumn[] | null,
): (readonly Cell[])[] {
  const ends = new Set(
    [
      ...rows.flat().filter((c) => c.kind === "amount" && !c.nil),
      ...(before ?? []).filter((c) => c.kind === "amount"),
    ].map((c) => Math.round(c.end)),
  );
  const last = Math.max(0, ...ends);
  const balances = rows.some(
    (row) => row.filter((c) => c.kind === "amount" && !c.nil).length > 1,
  );
  const left = Math.max(
    0,
    ...rows.flatMap((row) => (row[0]?.kind === "date" ? [row[0].start] : [])),
  );
  const undated = rows.some(
    (row) =>
      row[0]?.kind === "text" &&
      row[0].start > left + 4 * EDGE &&
      !TOTAL_LINE.test(row[0].text) &&
      !BALANCE_LINE.test(row[0].text) &&
      row.some((c) => c.kind === "amount" && !c.nil),
  );
  return rows.map((row) =>
    row.map((cell, i) => {
      const beside =
        i > 0 &&
        (row[0]!.kind === "date" ||
          BALANCE_LINE.test(row[0]!.text) ||
          (undated && !(balances && cell.end > last - 2 * EDGE)));
      const figure = cell.kind === "text" ? figureIn(cell.text) : null;
      // "N/C" beside a date, in the column that the page before has there.
      if (
        i > 1 &&
        cell.kind === "text" &&
        row[0]!.kind === "date" &&
        endsUnder(before ?? [], cell) >= 0
      )
        return { ...cell, kind: "amount" as const };
      if (!figure || (!figure.cents && !beside)) return cell;
      // A mark can hang over the edge that the figures end at.
      const over = 0.7 * (cell.words[0]!.height || 10) * figure.after + EDGE;
      for (let e = Math.floor(cell.end - over); e <= cell.end + EDGE; e++)
        if (ends.has(e)) return { ...cell, kind: "amount" as const };
      return cell;
    }),
  );
}

/** An amount that ran into the text before it, cut off under its column. */
function cutTrailingAmount(
  cell: Cell,
  columns: readonly GridColumn[],
): readonly Cell[] {
  const last = cell.words.length - 1;
  if (cell.kind !== "text" || last < 1) return [cell];
  const under = columns.find(
    (c) =>
      c.kind === "amount" && c.start < cell.end && cell.end <= c.end + EDGE,
  );
  if (!under) return [cell];
  for (let n = Math.max(1, last + 1 - TYPED_WORDS); n <= last; n++) {
    const amount = cellOf(cell.words.slice(n));
    if (amount.kind === "amount" && amount.start >= under.start - EDGE)
      return [cellOf(cell.words.slice(0, n)), amount];
  }
  return [cell];
}

/**
 * Two labels printed closer than two words, each over its own amounts:
 * "Debit Credit" over two columns is two labels.
 */
function cutLabels(label: Cell, columns: readonly GridColumn[]): Cell[] {
  const last = label.words.length - 1;
  if (last > 0 && SIDES.test(label.words[last]!.text.trim()))
    return [
      ...cutLabels(cellOf(label.words.slice(0, last)), columns),
      cellOf(label.words.slice(last)),
    ];
  const groups: { at: number; words: PositionedTextItem[] }[] = [];
  for (const word of label.words) {
    const at = labelled(columns, cellOf([word]));
    const before = groups.at(-1);
    if (before && (at < 0 || before.at < 0 || before.at === at)) {
      before.words.push(word);
      before.at = Math.max(before.at, at);
    } else groups.push({ at, words: [word] });
  }
  return groups.length > 1 && isAscending(groups.map((g) => g.at))
    ? groups.map(({ words }) => cellOf(words))
    : [label];
}

const isAscending = (at: readonly number[]) =>
  at.every((a, i) => i === 0 || a > at[i - 1]!);

/** "Dr/Cr", "D/H", "S/H": the label over the side of each amount. */
const SIDES = /^\p{L}{1,2}\/\p{L}{1,2}$/u;

/** "244,24 D" under two labels, "Importe" and "D/H", is two cells. */
function cutSide(cell: Cell, labels: readonly Cell[]): readonly Cell[] {
  if (cell.kind !== "amount" || cell.words.length < 2) return [cell];
  const side = cellOf(cell.words.slice(-1));
  const amount = cellOf(cell.words.slice(0, -1));
  return /^\p{L}/u.test(side.text) &&
    amount.kind === "amount" &&
    labels.some((l) => overlap(l, side) > 0 && overlap(l, amount) <= 0)
    ? [amount, side]
    : [cell];
}

/** Spans joined where they overlap, left to right, with how many made each. */
function clusters(spans: readonly Span[]): (Span & { count: number })[] {
  const out: (Span & { count: number })[] = [];
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && start < last.end) {
      last.end = Math.max(last.end, end);
      last.count++;
    } else out.push({ start, end, count: 1 });
  }
  return out;
}

/** Of columns printed left to right, those a span overlaps: [from, to). */
function range(columns: readonly Span[], span: Span): [number, number] {
  let low = 0;
  let high = columns.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (columns[mid]!.end <= span.start) low = mid + 1;
    else high = mid;
  }
  let to = low;
  while (to < columns.length && columns[to]!.start < span.end) to++;
  return [low, to];
}

/**
 * The columns of one kind: where these cells stand under each other and more of
 * them stand there than text does. "1.50" at the end of a description is an
 * amount in a column of text.
 */
function typedColumns(rows: readonly (readonly Cell[])[], kind: Kind) {
  const cells = rows.flat();
  const found = clusters(cells.filter((c) => c.kind === kind));
  const crossed = found.map(() => 0);
  if (found.length > 200) return [];
  for (const cell of cells)
    if (cell.kind === "text") {
      const [from, to] = range(found, cell);
      for (let i = from; i < to; i++) crossed[i]!++;
    }
  return found
    .filter((c, i) => c.count > crossed[i]!)
    .map((c) => ({ ...c, kind }));
}

const byStart = (a: Span, b: Span) => a.start - b.start;

/** A text cell's span up to the next date or amount column: it may run over. */
const clipped = (cell: Span, typed: readonly Span[]): Span => {
  const next = typed.find((c) => c.start > cell.start);
  return {
    start: cell.start,
    end: Math.min(cell.end, next?.start ?? Infinity),
  };
};

/**
 * All columns of a page. `rows` hold a date or an amount each; `heading` is
 * the heading row's cells, which also name columns that no row fills.
 */
function columnsOf(
  rows: readonly (readonly Cell[])[],
  heading: readonly Span[],
): GridColumn[] {
  const dates = typedColumns(rows, "date");
  const amounts = typedColumns(rows, "amount");
  const all = [...dates, ...amounts].sort(byStart);
  // An amount or two where the heading names nothing are no column. A label
  // set flush left can end before the amounts under it begin.
  const named = (c: Span) =>
    heading.length === 0 ||
    heading.some((h) => overlap(h, c) > 0) ||
    heading.some(
      (h) =>
        h.end <= c.start &&
        !touches(all, h) &&
        !all.some((o) => o.start >= h.end && o.end <= c.start),
    );
  const typed = [
    ...dates,
    ...amounts.filter((c) => named(c) || 3 * c.count > rows.length),
  ].sort(byStart);
  // A date and an amount printed over each other: no statement's columns.
  if (typed.some((c, i) => i > 0 && typed[i - 1]!.end > c.start)) return [];
  const within = (cell: Span) =>
    typed.some(
      (c) => cell.start >= c.start - EDGE && cell.start < c.end - EDGE,
    );
  // "Pending" or "N/C" where the amounts end is in their column.
  const flush = (cell: Span) => endsUnder(typed, cell) >= 0;
  const spans = [
    ...rows
      .flat()
      .filter((c) => c.kind === "text" && !within(c) && !flush(c))
      .map((c) => clipped(c, typed)),
  ];
  const text = clusters(spans).filter(
    (c) =>
      c.count > 1 || rows.length < 4 || heading.some((h) => overlap(h, c) > 0),
  );
  const columns = [
    ...typed,
    ...text.map(({ start, end }): GridColumn => ({ start, end, kind: "text" })),
  ].sort(byStart);
  // A label over none of them. Flush left over amounts set flush right, it
  // stands beside its own column, the one next to it that has no label. With
  // no such column it names one that no row fills; beside an amount column
  // that is one too, a month with no money in.
  const labels = heading.filter((h) => !touches(columns, h));
  const bare = (c: GridColumn | undefined) =>
    !!c && !heading.some((h) => overlap(h, c) > 0);
  // From the right: the label nearest to an amount is its own.
  for (const { start, end } of labels.reverse()) {
    const next = columns.findIndex((c) => c.start > start);
    const right = next < 0 ? undefined : columns[next];
    const left = columns[(next < 0 ? columns.length : next) - 1];
    const own = bare(right)
      ? right
      : bare(left) && left?.kind !== "amount"
        ? left
        : undefined;
    if (own) {
      own.start = Math.min(own.start, start);
      own.end = Math.max(own.end, end);
      continue;
    }
    const kind = [left, right].some((c) => c?.kind === "amount")
      ? "amount"
      : "text";
    columns.push({ start, end, kind });
    columns.sort(byStart);
  }
  return columns;
}

const touches = (columns: readonly Span[], cell: Span) => {
  const [from, to] = range(columns, cell);
  return to > from;
};

/** The amount column whose right edge a short text ends at, or -1. */
const endsUnder = (columns: readonly GridColumn[], cell: Span): number =>
  columns.findIndex(
    (c, i) =>
      c.kind === "amount" &&
      Math.abs(c.end - cell.end) <= EDGE &&
      cell.end - cell.start <= 2 * (c.end - c.start) &&
      cell.start >= (columns[i - 1]?.end ?? -Infinity) - EDGE,
  );

/** The column a cell belongs to, or -1. */
function columnOf(columns: readonly GridColumn[], cell: Cell): number {
  const [from, to] = range(columns, cell);
  if (cell.kind !== "text") {
    for (let i = from; i < to; i++)
      if (columns[i]!.kind === cell.kind) return i;
  } else
    // One long figure can touch the text column beside it.
    for (let i = from; i < to; i++)
      if (
        columns[i]!.kind === "text" &&
        Math.abs(columns[i]!.start - cell.start) <= EDGE
      )
        return i;
  // Text runs over to the right only: its own column is where it starts.
  if (from < to && cell.start >= columns[from]!.start - EDGE) return from;
  return cell.kind === "text" ? endsUnder(columns, cell) : -1;
}

/** The column a heading's label names: the one it stands over most. */
function labelled(columns: readonly GridColumn[], label: Span): number {
  const [from, to] = range(columns, label);
  let best = from < to ? from : -1;
  for (let i = from; i < to; i++) {
    const score = (c: Span) =>
      overlap(c, label) +
      (Math.min(Math.abs(c.end - label.end), Math.abs(c.start - label.start)) <=
      EDGE
        ? 1000
        : 0);
    if (score(columns[i]!) > score(columns[best]!)) best = i;
  }
  return best;
}

interface Row {
  cells: string[];
  kind: "heading" | "typed" | "text";
  /** It has a date, and something under the amounts. */
  paid?: boolean;
  /** A text line that begins under the first column, like a page's foot. */
  foot?: boolean;
  /** One phrase from the first column on: a section's name, or a second line. */
  name?: boolean;
}

/**
 * "10:42 UTR 6001" under a date and its description, one space apart: two
 * cells, where a word starts right under the descriptions. A section's name
 * has no figure in its first words.
 */
function cutUnderDate(
  cell: Cell,
  columns: readonly GridColumn[],
): readonly Cell[] {
  const text = columns[1];
  if (columns[0]?.kind !== "date" || text?.kind !== "text") return [cell];
  const n = cell.words.findIndex((w) => Math.abs(w.x - text.start) <= EDGE);
  const head = cell.words.slice(0, Math.max(n, 0));
  return /\d/.test(textOf(head))
    ? [cellOf(head), cellOf(cell.words.slice(n))]
    : [cell];
}

/** The column of the descriptions: the widest that holds text. */
function widestText(columns: readonly GridColumn[]): number {
  const width = (i: number) =>
    columns[i] ? columns[i].end - columns[i].start : -1;
  return columns.reduce(
    (best, c, i) => (c.kind === "text" && width(i) > width(best) ? i : best),
    -1,
  );
}

/**
 * A printed line as a row of these columns; null when it is not one.
 *
 * What does not fit a column is not a reason to leave the line out: until
 * 2026-12-26 it was, and a payment of "204", or the reference printed beside a
 * time under the date, left the sheet without a word. A payment keeps such a
 * cell in the column it stands in, as text. A line of text under a payment
 * joins its cells to the description, except a year under a date.
 */
function rowOf(
  printed: readonly Cell[],
  columns: readonly GridColumn[],
): Row | null {
  const line =
    printed.length === 1 ? cutUnderDate(printed[0]!, columns) : printed;
  const cells = columns.map(() => "");
  const at = line.map((cell) => columnOf(columns, cell));
  const typed = line.some(
    (cell, i) => cell.kind !== "text" && columns[at[i]!]?.kind === cell.kind,
  );
  const dated = line.some(
    (cell, i) => cell.kind === "date" && columns[at[i]!]?.kind === "date",
  );
  const put = (c: number, cell: Cell) => {
    cells[c] = cells[c] ? `${cells[c]} ${cell.text}` : cell.text;
  };
  if (!typed) {
    // A heading's words, or one line over the first column: a section's name.
    const kinds = at.map((c) => columns[c]?.kind);
    if (
      isHeadingLine(line) &&
      kinds.includes("date") &&
      kinds.includes("amount")
    )
      return null;
    // Cut close beside its date, a description's next line starts in the dates.
    if (line.length === 1 && at[0]! <= 0) {
      const text = columns.findIndex((c) => c.kind === "text");
      if (text !== 1 || line[0]!.start < columns[1]!.start - 4 * EDGE) {
        const c = widestText(columns);
        if (c < 0 || !/\d/.test(line[0]!.text)) return null;
        put(c, line[0]!);
        return { cells, kind: "text", name: true };
      }
      at[0] = 1;
    }
    // One word under the amounts ("Carried over") is the page's.
    if (line.length === 1 && kinds[0] !== "text" && !/\d/.test(line[0]!.text))
      return null;
  }
  const own = at.find((c) => columns[c]?.kind === "text");
  for (const [i, cell] of line.entries()) {
    const c = at[i]!;
    const column = columns[c];
    if (column?.kind === "text") {
      put(c, cell);
      continue;
    }
    const fits = column && column.kind === cell.kind;
    // Text under the dates of a payment is a label ("Total deposits"); text
    // under the amounts beside a date stands for an amount ("N/C").
    const kept =
      typed &&
      column &&
      (column.kind === "date" || (dated && !/\d ?%/.test(cell.text)));
    const year = column?.kind === "date" && YEAR.test(cell.text);
    if ((fits || kept || year) && !cells[c]) {
      put(c, cell);
      continue;
    }
    const text = own ?? widestText(columns);
    // A rate ("4.50%") under the amounts: the line is of another table.
    const rate = column?.kind === "amount" && /\d ?%/.test(cell.text);
    if (cell.kind === "amount" || rate || text < 0) return null;
    put(text, cell);
  }
  // Years alone say nothing.
  if (!typed && !columns.some((c, i) => c.kind === "text" && cells[i]))
    return null;
  const paid =
    dated && columns.some((c, i) => c.kind === "amount" && !!cells[i]);
  const foot = !typed && line.length > 1 && at[0] === 0;
  return { cells, kind: typed ? "typed" : "text", paid, foot };
}

function headingOf(
  line: readonly Cell[],
  columns: readonly GridColumn[],
): Row | null {
  const cells = columns.map(() => "");
  for (const label of line) {
    const c = labelled(columns, label);
    // Two labels over one column of text: it holds two that ran together.
    if (c < 0 || (cells[c] && columns[c]!.kind !== "text")) return null;
    cells[c] = cells[c] ? `${cells[c]} ${label.text}` : label.text;
  }
  return { cells, kind: "heading" };
}

/** The columns, each as wide as its label too, as far as its neighbours. */
function underLabels(
  columns: readonly GridColumn[],
  labels: readonly Span[],
): GridColumn[] {
  const wide = columns.map((c) => ({ ...c }));
  for (const label of labels) {
    const c = labelled(columns, label);
    if (c < 0) continue;
    const column = wide[c]!;
    const [from, to] = [wide[c - 1]?.end, wide[c + 1]?.start];
    column.start = Math.min(
      column.start,
      Math.max(label.start, from ?? -Infinity),
    );
    column.end = Math.max(column.end, Math.min(label.end, to ?? Infinity));
  }
  return wide;
}

const isHeadingLine = (line: readonly Cell[]) =>
  line.length >= 2 &&
  line.every((c) => c.kind === "text" && !/\d/.test(c.text));

interface Reading {
  columns: GridColumn[];
  carried: boolean;
  /** Where its columns are printed settles which ones they are. */
  clear: boolean;
  /** Some payment of the page has its date beside it. */
  dated: boolean;
  /** Payments without a date, printed anew: these only if the balance follows. */
  unsure?: boolean;
  rows: (Row | null)[];
}

/** An amount column further than this from its old place is another one. */
const SHIFT = 45;

/** Every way to put `n` things, in order, on `m` places; few of both. */
function placings(n: number, m: number, from = 0): number[][] {
  if (n === 0) return [[]];
  const out: number[][] = [];
  for (let i = from; i <= m - n; i++)
    for (const rest of placings(n - 1, m, i + 1)) out.push([i, ...rest]);
  return out;
}

/**
 * For each column of a page with no heading of its own, the column of the page
 * before that it is, nearest first; none when it is another table.
 *
 * Amounts are set flush right, so they are told by where they end. A page
 * with no money in has one column fewer, and `clear` says whether the ones it
 * has lie much nearer to their own places than to any others. Text columns
 * follow from the dates and amounts they stand between.
 */
function placesOf(
  columns: readonly GridColumn[],
  before: readonly GridColumn[],
  alone: boolean,
): { at: number[]; clear: boolean }[] {
  const described = (all: readonly GridColumn[]) =>
    all.find((c, i) => c.kind === "text" && all[i - 1]?.kind === "date")?.start;
  const moved = Math.abs((described(columns) ?? 0) - (described(before) ?? 0));
  const ways = (kind: Kind) => {
    const edge = (c: Span) => (kind === "date" ? c.start : c.end);
    const mine = columns.flatMap((c, i) => (c.kind === kind ? [i] : []));
    const theirs = before.flatMap((c, i) => (c.kind === kind ? [i] : []));
    const all = placings(mine.length, theirs.length)
      .map((way) => {
        const places = way.map((t, k) => [mine[k]!, theirs[t]!] as const);
        const off = Math.max(
          0,
          ...places.map(([m, t]) =>
            Math.abs(edge(before[t]!) - edge(columns[m]!)),
          ),
        );
        return { places, off };
      })
      .sort((a, b) => a.off - b.off);
    const [least, next] = all;
    // A page set anew with a column fewer moves the others anywhere.
    const same = mine.length === theirs.length || moved <= 3 * EDGE;
    const clear =
      !!least &&
      same &&
      least.off <= (mine.length === theirs.length ? SHIFT : 3 * EDGE) &&
      (!next || next.off >= 2 * least.off + EDGE);
    return { all, clear };
  };
  const dates = ways("date");
  if (dates.all.length === 0 || !(dates.clear || alone)) return [];
  const amounts = ways("amount");
  return amounts.all.flatMap(({ places }) => {
    const at = columns.map(() => -1);
    for (const [m, t] of [...dates.all[0]!.places, ...places]) at[m] = t;
    let floor = -1;
    for (let i = 0; i < columns.length; i++) {
      if (at[i]! >= 0) {
        if (at[i]! <= floor) return [];
        floor = at[i]!;
        continue;
      }
      const ceiling = at.slice(i).find((a) => a >= 0) ?? before.length;
      const last =
        i > 0 && columns[i - 1]!.kind === "text" ? at[i - 1]! : floor;
      let place = -1;
      for (let b = Math.max(0, last); b < ceiling; b++)
        if (
          before[b]!.kind === "text" &&
          (place < 0 || before[b]!.start <= columns[i]!.start + 4 * EDGE)
        )
          place = b;
      if (place < 0) return [];
      at[i] = place;
    }
    return [{ at, clear: amounts.clear }];
  });
}

/** The columns of the page before, where this page prints them. */
function placed(
  columns: readonly GridColumn[],
  before: readonly GridColumn[],
  at: readonly number[],
): GridColumn[] {
  const out: GridColumn[] = [];
  before.forEach((column, b) => {
    const mine = columns.filter((_, i) => at[i] === b);
    const floor = out.at(-1)?.end ?? -Infinity;
    if (mine.length > 0) {
      out.push({ ...column, start: mine[0]!.start, end: mine.at(-1)!.end });
      return;
    }
    // A column this page leaves empty: its old place, less its neighbours.
    const next = columns.find((_, i) => at[i]! > b)?.start ?? Infinity;
    const start = Math.min(Math.max(column.start, floor), next);
    out.push({
      ...column,
      start,
      end: Math.max(start, Math.min(column.end, next)),
    });
  });
  return out;
}

/**
 * One page's lines read under its columns. Several readings when the page
 * does not show which of the columns before it one of its own is.
 */
function readPage(
  lines: readonly PageRow[],
  before: readonly GridColumn[] | null,
): Reading[] {
  const words = lines.map((line) => line.words ?? []);
  const space = wordSpace(words);
  let cells: (readonly Cell[])[] = words.map((w) => cellsOf(w, space));

  // The dates that stand under each other at the left, and the first of them
  // with an amount beside it, or under it before the next date.
  const starts = clusters(
    cells.flatMap((row) => leadingDate(row[0]).slice(0, 1)),
  );
  const dates = starts.reduce<(Span & { count: number }) | null>(
    (best, c) => (!best || c.count > best.count ? c : best),
    null,
  );
  if (dates) cells = cells.map((row) => cutLeadingDate(row, dates));
  cells = withOddAmounts(cutLeadingAmounts(cells), before);
  const dated = (row: readonly Cell[]) =>
    !!dates && row[0]?.kind === "date" && overlap(row[0], dates) > 0;
  const paid = (row: readonly Cell[]) =>
    row.some((c, i) => i > 0 && c.kind === "amount" && !c.nil);
  let first = cells.findIndex((row, i) => {
    if (!dated(row)) return false;
    for (let k = i; k < i + 4 && k < cells.length; k++) {
      if (k > i && dated(cells[k]!)) return false;
      if (paid(cells[k]!)) return true;
    }
    return false;
  });
  // A page that goes on from the page before may begin with a payment of the
  // same day, whose date is not printed again, or print no date at all: its
  // amounts end where that page's do.
  if (before) {
    const goesOn = cells.findIndex(
      (row, i) =>
        (first < 0 || i < first) &&
        paid(row) &&
        row.every(
          (c, k) =>
            k === 0 ||
            c.kind !== "amount" ||
            before.some(
              (b) => b.kind === "amount" && Math.abs(b.end - c.end) <= SHIFT,
            ),
        ),
    );
    if (
      goesOn >= 0 &&
      (first < 0 || !cells.slice(goesOn, first).some(isHeadingLine))
    )
      first = goesOn;
  }
  if (first < 0) return [];
  const typedRow = (row: readonly Cell[]) => dated(row) || paid(row);
  // What stands under the dates and is none: "Up to 1,000", "Closing balance".
  const under = dates ?? before?.find((c) => c.kind === "date");
  const notDated = (row: readonly Cell[]) =>
    !!under && row[0]!.start < under.end && !dated(row);

  // The heading: the nearest line above with two labels and no figure.
  let heading = -1;
  for (let i = first - 1; i >= 0 && i >= first - HEADING_LINES; i--)
    if (isHeadingLine(cells[i]!)) {
      heading = i;
      break;
    }
  // Another heading, over amounts of its own, begins another table: rates,
  // or fees. The same heading again is the same table, after a section.
  const labelsOf = (row: readonly Cell[]) => row.map((c) => c.text).join(" ");
  const names = heading < 0 ? "" : labelsOf(cells[heading]!);
  // Two words under a payment ("CARD | via app") are no heading, when the next
  // payment stands right under them in the same places.
  const ends = cells
    .slice(first)
    .find((row) => dated(row) && paid(row))
    ?.filter((c) => c.kind === "amount");
  const step = middle(
    lines.slice(first + 1).map((line, i) => lines[first + i]!.y - line.y),
  );
  const isUnderPayment = (i: number): boolean => {
    const next = cells[i + 1];
    return (
      !!next &&
      cells[i]!.length === 2 &&
      lines[i - 1]!.y - lines[i]!.y <= 1.2 * step &&
      lines[i]!.y - lines[i + 1]!.y <= 1.2 * step &&
      typedRow(cells[i - 1]!) &&
      dated(next) &&
      next.some(
        (c) =>
          c.kind === "amount" &&
          ends?.some((e) => Math.abs(e.end - c.end) <= EDGE),
      )
    );
  };
  const other = cells.findIndex(
    (row, i) =>
      i > first &&
      isHeadingLine(row) &&
      labelsOf(row) !== names &&
      !isUnderPayment(i) &&
      !!cells[i + 1]?.some(
        (c, k) =>
          k > 0 &&
          c.kind === "amount" &&
          (row.some((l) => overlap(l, c) > 0) || notDated(cells[i + 1]!)),
      ),
  );
  const end = other < 0 ? cells.length : other;
  const body = () => cells.slice(first, end).filter(typedRow);
  const wordsOnly = (row: readonly Cell[]) =>
    row.every((c) => c.kind === "text" && !/\d/.test(c.text));
  /** Whether line `i` is printed right under the line before it. */
  const close = (i: number) =>
    lines[i - 1]!.y - lines[i]!.y <=
    WRAP_HEIGHTS * (words[i]![0]?.height ?? 10);
  // "Money | Money" over "out | in" are two labels, not four.
  const labelSpans = () => {
    if (heading < 0) return [];
    let top = heading;
    while (
      top > 0 &&
      heading - top < 2 &&
      isHeadingLine(cells[top - 1]!) &&
      close(top)
    )
      top--;
    return clusters(cells.slice(top, heading + 1).flat());
  };
  const read = () => columnsOf(body(), labelSpans());
  let columns = read();
  // An amount that ran into the text beside it hid that text's column.
  cells = cells.map((row) =>
    row.flatMap((cell) => cutTrailingAmount(cell, columns)),
  );
  if (heading >= 0) {
    // By the amounts alone: a label must not hide the columns it stands over.
    const own = columnsOf(body(), []);
    const labels = cells[heading]!.flatMap((label) => cutLabels(label, own));
    cells = cells.map((row, i) =>
      i === heading ? labels : row.flatMap((cell) => cutSide(cell, labels)),
    );
  }
  columns = read();
  const has = (kind: Kind) => columns.some((c) => c.kind === kind);
  if (
    columns.length < 2 ||
    columns.length > MOST_COLUMNS ||
    !has("amount") ||
    !(has("date") || before)
  )
    return [];
  const rows = cells.map((row, i) =>
    row.length > 0 && i < end ? rowOf(row, columns) : null,
  );

  if (heading >= 0) {
    const wide = underLabels(columns, labelSpans());
    const top = headingOf(cells[heading]!, wide);
    const over = top?.cells.some((c, i) => c && columns[i]!.kind !== "text");
    if (!top || !over) heading = -1;
    else {
      rows[heading] = top;
      // A heading over two or three lines.
      for (let n = 0; n < 2 && heading > 0; n++) {
        const line = cells[heading - 1]!;
        const more =
          line.length > 0 &&
          wordsOnly(line) &&
          line.every((c) => {
            const [from, to] = range(wide, c);
            return to - from === 1;
          }) &&
          close(heading)
            ? headingOf(line, wide)
            : null;
        if (!more) break;
        rows[--heading] = more;
      }
    }
  }
  if (heading >= 0) {
    rows.fill(null, 0, heading);
    // Its further lines: "Closing" over "Balance". One label alone goes on
    // from the heading over amounts, or where it stands nearer to the heading
    // than to the line below ("Posting" over "date"); else it names a section.
    for (let i = heading + 1; i < first; i++) {
      const line = cells[i]!;
      if (!wordsOnly(line)) break;
      const over = line.map((c) => columns[labelled(columns, c)]?.kind);
      if (
        !over.includes("amount") &&
        !(
          over.includes("date") &&
          (line.length > 1 ||
            lines[i - 1]!.y - lines[i]!.y <
              0.8 * (lines[i]!.y - lines[i + 1]!.y))
        )
      )
        break;
      const more = headingOf(line, columns);
      if (!more) break;
      rows[i] = more;
    }
  }
  // The same heading further down the page begins the next section or account.
  if (heading >= 0) {
    const texts = cells.map(labelsOf);
    let last = heading;
    while (rows[last + 1]?.kind === "heading") last++;
    for (let i = first + 1; i < end; i++)
      for (let n = last; n >= heading; n--)
        if (
          texts[i + n - last] === texts[n] &&
          (n === last || rows[i]?.kind === "heading")
        )
          rows[i + n - last] = rows[n]!;
        else break;
  }
  // One line with a date and an amount is a letter's, not a statement's.
  if (
    !before &&
    heading < 0 &&
    rows.filter((row) => row?.kind === "typed").length < 2
  )
    return [];
  const own = {
    columns,
    carried: false,
    clear: true,
    dated: has("date"),
    rows,
  };
  // A page with a heading names its own columns, unless it prints no date:
  // then its heading has as many labels as the page before has columns.
  if (!before || (heading >= 0 && own.dated)) return [own];
  // With no date on the page, the balance says whether these are payments of
  // the same day. One alone is counted if it does not; more are a table.
  const unsure = heading < 0 && !own.dated && !isAlone(rows);
  const settled = unsure ? placesOf(columns, before, false) : [];
  const places =
    heading < 0
      ? settled.length > 0
        ? settled
        : placesOf(columns, before, !own.dated)
      : columns.length === before.length &&
          columns.every(
            (c, i) => c.kind !== "amount" || before[i]!.kind === "amount",
          )
        ? [{ at: columns.map((_, i) => i), clear: true }]
        : [];
  if (places.length === 0)
    return own.dated && columns.length >= before.length ? [own] : [];
  const byBalance = unsure && settled.length === 0;
  return places.map(({ at, clear }) => ({
    ...own,
    clear: clear && !byBalance,
    unsure: byBalance,
    columns: placed(columns, before, at),
    carried: true,
    rows: rows.map(
      (row) =>
        row && {
          ...row,
          cells: before.map((_, b) =>
            row.cells.filter((cell, i) => cell && at[i] === b).join(" "),
          ),
        },
    ),
  }));
}

/** The table finder run again on some of a page's lines. */
function placedAmong(
  page: PageTables,
  from: number,
  to: number,
): PlacedTable[] {
  const items = page.lines.slice(from, to).flatMap((l) => l.words ?? []);
  const again = placeTablesOnPage({
    pageNumber: page.pageNumber,
    width: 0,
    height: 0,
    items: [...items],
  });
  // The same words make the same lines, unless the lines left out had set the
  // usual height: then a table is kept only where its rows are lines here.
  const at = (y: number) => {
    for (let i = from; i < to; i++)
      if (Math.abs(page.lines[i]!.y - y) < 0.01) return i;
    return -1;
  };
  return again.tables.flatMap((t) => {
    const [a, b] = [at(t.top), at(t.bottom)];
    return a < 0 || b < 0 ? [] : [{ ...t, from: a, to: b }];
  });
}

/** One payment and no other: with no date, it may be a line of a price list. */
const isAlone = (rows: readonly (Row | null)[]) =>
  rows.filter((row) => row?.kind === "typed").length === 1;

/** The page with its statement's tables in these columns; null for none. */
function laidOut(
  page: PageTables,
  { columns, carried, dated, rows: read }: Reading,
): GridPage | null {
  let rows = read;
  const { lines } = page;
  const heights = lines.map((l) => l.words?.[0]?.height ?? 10);
  const typedAt = rows.flatMap((r, i) => (r?.kind === "typed" ? [i] : []));
  if (typedAt.length === 0) return null;
  const pitch =
    middle(
      typedAt.slice(1).map((at, i) => lines[typedAt[i]!]!.y - lines[at]!.y),
    ) || 1.5 * heights[typedAt[0]!]!;
  // "Overdraft limit 500.00" a little below the payments is not one of them.
  const date = columns.findIndex((c) => c.kind === "date");
  rows = rows.map((row, i) => {
    const label = date < 0 ? "" : row?.cells[date];
    return row?.kind === "typed" &&
      i > 0 &&
      lines[i - 1]!.y - lines[i]!.y > 1.2 * pitch &&
      label &&
      !looksLikeDate(label) &&
      !TOTAL_LINE.test(label) &&
      !BALANCE_LINE.test(label) &&
      row.cells.filter(looksLikeAmount).length === 1
      ? null
      : row;
  });
  // One phrase with a figure, from the left edge on: "10:42 ref 6001" printed
  // closer to the payment above it than to what is below, or a section's name.
  // Under the last payment it could be the page's foot, unless others had one.
  let named = false;
  const typedLast = rows.map((row) => row?.kind).lastIndexOf("typed");
  rows = rows.map((row, i) => {
    if (!row?.name) return row;
    const above = i > 0 ? lines[i - 1]!.y - lines[i]!.y : Infinity;
    const under =
      !!rows[i - 1] &&
      above <= FOOT_HEIGHTS * heights[i]! &&
      (i > typedLast ? named : above < 0.8 * (lines[i]!.y - lines[i + 1]!.y));
    named ||= under;
    return under ? row : null;
  });
  // Runs of rows that follow each other, less text at either end that
  // stands apart from its payment.
  const runs: number[][] = [];
  rows.forEach((row, i) => {
    if (!row) return;
    const run = runs.at(-1);
    const gap = i > 0 ? lines[i - 1]!.y - lines[i]!.y : 0;
    const near =
      run?.at(-1) === i - 1 &&
      !(row.kind === "heading" && rows[i - 1]!.kind !== "heading") &&
      gap <=
        (row.kind === "text"
          ? row.foot && i > typedAt.at(-1)!
            ? FOOT_HEIGHTS * heights[i]!
            : Math.max(WRAP_HEIGHTS * heights[i]!, 1.2 * pitch)
          : Math.max(END_PITCHES * pitch, WRAP_HEIGHTS * heights[i]!));
    if (near) run!.push(i);
    else runs.push([i]);
  });
  const kept = runs.filter((run) => run.some((i) => rows[i]!.kind === "typed"));
  if (kept.length === 0) return null;
  // One line on a page with no date may be a sum. Any other follows the
  // balance or is counted (see `statementGrid`).
  if (
    isAlone(rows) &&
    !dated &&
    !rows.some((r) => r?.kind === "heading") &&
    rows[typedAt[0]!]!.cells.some(
      (c) => TOTAL_LINE.test(c) || BALANCE_LINE.test(c),
    )
  )
    return null;
  const tables: (PlacedTable | GridTable)[] = kept.map((run): GridTable => ({
    pageNumber: page.pageNumber,
    rows: run.map((i) => rows[i]!.cells),
    top: lines[run[0]!]!.y,
    bottom: lines[run.at(-1)!]!.y,
    columns: columns.map(({ start, end }) => ({ start, end })),
    from: run[0]!,
    to: run.at(-1)!,
    carried,
    pitch,
    paid: run.some((i) => rows[i]!.paid),
  }));
  let from = 0;
  for (const run of [...kept, [lines.length]]) {
    if (run[0]! > from) tables.push(...placedAmong(page, from, run[0]!));
    from = run.at(-1)! + 1;
  }
  tables.sort((a, b) => a.from - b.from);
  return { ...page, tables };
}

/**
 * Of several readings of a page, the one that is right, or -1. `shown` are the
 * pages that lead up to it: the last with a heading, and the one before.
 */
export type Choose = (
  shown: readonly GridPage[],
  choices: readonly GridPage[],
) => number;

/** The pages with their statement's tables read by their columns. */
export function statementGrid(
  pages: readonly PageTables[],
  choose: Choose,
): GridPage[] {
  let before: GridColumn[] | null = null;
  let headed: GridPage | null = null;
  let last: GridPage | null = null;
  return pages.map((page) => {
    const readings = readPage(page.lines, before);
    const laid = readings.flatMap((reading) => {
      const grid = laidOut(page, reading);
      return grid ? [{ reading, grid }] : [];
    });
    if (laid.length === 0) return page;
    let at = 0;
    if (laid.length > 1 || !laid[0]!.reading.clear) {
      const shown = [headed, last === headed ? null : last];
      at = choose(
        shown.filter((p) => p !== null),
        laid.map(({ grid }) => grid),
      );
      if (at < 0 && laid[0]!.reading.clear) at = 0;
      if (at < 0 && laid[0]!.reading.unsure) return page;
      if (at < 0) {
        const unplaced = laid[0]!.reading.rows.filter((row) =>
          row?.cells.some((cell) => looksLikeAmount(cell)),
        ).length;
        return {
          pageNumber: page.pageNumber,
          lines: [],
          tables: [],
          unplaced,
          aside: laid[0]!.grid.tables.filter((t) => !("carried" in t)),
        };
      }
    }
    const { reading, grid } = laid[at]!;
    before = reading.columns;
    last = grid;
    if (!reading.carried) headed = grid;
    return grid;
  });
}
