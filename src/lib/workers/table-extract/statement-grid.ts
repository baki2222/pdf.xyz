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
  looksLikeAmount,
  looksLikeDate,
  NIL,
  TOTAL_LINE,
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
  const spans = [
    ...rows
      .flat()
      .filter((c) => c.kind === "text" && !within(c))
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
  return from < to && cell.start >= columns[from]!.start - EDGE ? from : -1;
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

type Row = { cells: string[]; kind: "heading" | "typed" | "text" };

/** A printed line as a row of these columns; null when it is not one. */
function rowOf(
  line: readonly Cell[],
  columns: readonly GridColumn[],
): Row | null {
  const cells = columns.map(() => "");
  let typed = false;
  for (const cell of line) {
    const c = columnOf(columns, cell);
    if (c < 0) return null;
    const column = columns[c]!;
    if (column.kind !== "text" && cells[c]) return null;
    if (column.kind === "amount" && cell.kind !== "amount") return null;
    if (column.kind !== "text" && column.kind === cell.kind) typed = true;
    cells[c] = cells[c] ? `${cells[c]} ${cell.text}` : cell.text;
  }
  // Text under the dates is a label only beside an amount ("Total deposits").
  const label = columns.findIndex((c) => c.kind === "date");
  if (!typed)
    return line.every((cell) => columnOf(columns, cell) > 0) &&
      (label < 0 || !cells[label])
      ? { cells, kind: "text" }
      : null;
  return { cells, kind: "typed" };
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
  cells = cutLeadingAmounts(cells);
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
  const labelsOf = (row: readonly Cell[]) => row.map((c) => c.text).join("|");
  const names = heading < 0 ? "" : labelsOf(cells[heading]!);
  const other = cells.findIndex(
    (row, i) =>
      i > first &&
      isHeadingLine(row) &&
      labelsOf(row) !== names &&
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
  const places =
    heading < 0
      ? placesOf(columns, before, !own.dated && isAlone(rows))
      : columns.length === before.length &&
          columns.every(
            (c, i) => c.kind !== "amount" || before[i]!.kind === "amount",
          )
        ? [{ at: columns.map((_, i) => i), clear: true }]
        : [];
  if (places.length === 0)
    return own.dated && columns.length >= before.length ? [own] : [];
  return places.map(({ at, clear }) => ({
    ...own,
    clear,
    columns: placed(columns, before, at),
    carried: true,
    rows: rows.map(
      (row) =>
        row && {
          kind: row.kind,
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
  { columns, carried, dated, rows }: Reading,
): GridPage | null {
  const { lines } = page;
  const heights = lines.map((l) => l.words?.[0]?.height ?? 10);
  const typedAt = rows.flatMap((r, i) => (r?.kind === "typed" ? [i] : []));
  if (typedAt.length === 0) return null;
  const pitch =
    middle(
      typedAt.slice(1).map((at, i) => lines[typedAt[i]!]!.y - lines[at]!.y),
    ) || 1.5 * heights[typedAt[0]!]!;
  // Runs of rows that follow each other, less text at either end that
  // stands apart from its payment.
  const runs: number[][] = [];
  rows.forEach((row, i) => {
    if (!row) return;
    const run = runs.at(-1);
    const gap = i > 0 ? lines[i - 1]!.y - lines[i]!.y : 0;
    const near =
      run?.at(-1) === i - 1 &&
      gap <=
        (row.kind === "text"
          ? Math.max(WRAP_HEIGHTS * heights[i]!, 1.2 * pitch)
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
