/**
 * A bank statement as one sheet, for the page Bank Statement to Excel (audit
 * catalogue-missing-tools#11, 2026-12-26).
 *
 * The detector (`./detect`) already finds a statement's rows and columns.
 * What it hands over is still the printed PAGE: measured on the six layouts of
 * `@/tests/fixtures/statement-layouts`, a payment whose description wraps came
 * out as two or three rows, a two-line heading row left its second line among
 * the payments again on every page, and `1.234,56-`, `89,310.25 Cr` and
 * `15/01/2026` stayed text. This module reads the document as a statement:
 *
 *  1. which tables are one (a column of dates and a column of amounts);
 *  2. which of them carry on from the page before, under the same headings;
 *  3. which rows are one payment printed over several lines;
 *  4. what the whole document proves about its amounts and dates.
 *
 * A WRONG AMOUNT IS WORSE THAN A CELL LEFT AS TEXT. So every reading that one
 * cell cannot settle needs evidence from the others: a decimal comma counts
 * only when an amount in the document can be nothing else and none
 * contradicts it, a day comes before the month only when some date proves it,
 * and Cr/Dr give a sign only in a column where every amount carries one.
 * Otherwise the cell keeps its text. No printed cell is dropped but a heading
 * row that repeats, and none is added.
 */
import {
  dateCell,
  parseSheetNumber,
  type ReadCell,
  type SheetNumber,
} from "../ooxml/sheet-cells";
import {
  MAX_BALANCE_ROWS_LISTED,
  type StatementResultMeta,
} from "@/lib/jobs/table-extract-results";
import type { DetectedTable, PageRow, PageTables, Span } from "./detect";

type Kind = "date" | "amount" | "text";
type Role = "out" | "in" | "balance" | "amount";

// ───────────────────────────────── cells ────────────────────────────────────

const SYMBOL = "[$£€¥₹৳]";
const SPACES = /[\u00A0\u202F\u2009]/g;
/** A mark after an amount that says which side it is on. */
const SIDE = /^(.*\d)(\s?)(CR|DR|Cr|Dr|cr|dr|C|D|H|S)\.?$/;
/** A plus after an amount: `1.950,00+`. It changes nothing. */
const PLUS = /^(.*\d)\s?\+$/;
/** Two decimals after a comma can be nothing but cents: `1.234,56`, `19,99`. */
const COMMA_CENTS = /^(?:\d{1,3}(?:([.'’ ])\d{3})(?:\1\d{3})*|\d+),\d{2}$/;
const POINT_CENTS =
  /^(?:\d{1,3}(?:[,'’ ]\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d+)\.\d{2}$/;
const WHOLE = /^(?:\d{1,3}(?:[.,'’ ]\d{3})+|\d+)(?:\.\d+)?$/;

/** An amount's marks taken off: what is left, and what each mark was. */
interface Bare {
  digits: string;
  /** The same text with only its side mark (`Cr`) removed. */
  unsided: string;
  side: string;
}

function bareAmount(cell: string): Bare | null {
  const text = cell.replace(SPACES, " ").trim();
  const sided = SIDE.exec(text);
  const unsided = (sided?.[1] ?? PLUS.exec(text)?.[1] ?? text).trim();
  const digits = unsided
    .replace(/^\((.+)\)$/, "$1")
    .replace(/^[-−+]\s?|\s?[-−]$/g, "")
    .replace(new RegExp(`^${SYMBOL}\\s?|\\s?${SYMBOL}$`, "gu"), "")
    .replace(/^[-−]/, "")
    .trim();
  if (
    !COMMA_CENTS.test(digits) &&
    !POINT_CENTS.test(digits) &&
    !WHOLE.test(digits)
  )
    return null;
  return { digits, unsided, side: sided?.[3] ?? "" };
}

/** Cents, or thousands set apart: an amount, where `771204` may be a code. */
function looksLikeAmount(cell: string): boolean {
  const bare = bareAmount(cell);
  return (
    !!bare &&
    (COMMA_CENTS.test(bare.digits) ||
      POINT_CENTS.test(bare.digits) ||
      /^\d{1,3}(?:[.,]\d{3})+$/.test(bare.digits))
  );
}

const MONTH = "(?:jan|feb|m[aä]r|apr|ma[iy]|jun|jul|aug|sep|o[ck]t|nov|de[cz])";
const DATE_SHAPES = [
  /^\d{1,2}([/-])\d{1,2}(?:\1(?:\d{2}|\d{4}))?$/,
  /^\d{1,2}\.\d{1,2}\.(?:\d{2}|\d{4})?$/,
  /^\d{4}([-/.])\d{2}\1\d{2}$/,
  new RegExp(`^\\d{1,2}[ ./-]?${MONTH}\\p{L}*\\.?(?:[ ./-]?\\d{2,4})?$`, "iu"),
  new RegExp(`^${MONTH}\\p{L}*\\.? \\d{1,2}(?:,? \\d{4})?$`, "iu"),
];
const looksLikeDate = (cell: string) => {
  const text = cell.replace(SPACES, " ").trim();
  return DATE_SHAPES.some((shape) => shape.test(text));
};

/** `05/01/2026` and its like: figures that name no order of their own. */
const FIGURE_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})$/;

/** What every amount and date of the document, together, settles. */
interface Evidence {
  /** The decimal mark, or null when the amounts contradict each other. */
  decimal: "." | "," | null;
  /** The order of day and month in a date written in figures. */
  order: "day" | "month" | null;
}

function evidenceOf(
  amounts: readonly string[],
  dates: readonly string[],
): Evidence {
  const digits = amounts.flatMap((a) => bareAmount(a)?.digits ?? []);
  const comma = digits.some((d) => COMMA_CENTS.test(d));
  const point = digits.some((d) => POINT_CENTS.test(d));
  const figures = dates.flatMap((d) => {
    const m = FIGURE_DATE.exec(d.trim());
    return m ? [[Number(m[1]), Number(m[3])] as const] : [];
  });
  const dayFirst = figures.some(([a]) => a > 12);
  const monthFirst = figures.some(([, b]) => b > 12);
  return {
    decimal: comma === point ? null : comma ? "," : ".",
    order: dayFirst === monthFirst ? null : dayFirst ? "day" : "month",
  };
}

function readDate(cell: string, { order }: Evidence): SheetNumber | null {
  const named = parseSheetNumber(cell);
  // The shared reader takes `2026-01-05` and `05 Jan 2026`. A plain number
  // in a date column (`12.01`) is not a date and is not made an amount.
  if (named) return /[dy]/.test(named.format) ? named : null;
  const m = order && FIGURE_DATE.exec(cell.trim());
  if (!m) return null;
  const [, a, mark, b, year] = m as unknown as string[];
  const [day, month] = order === "day" ? [a!, b!] : [b!, a!];
  const code = (part: string, letter: string) => letter.repeat(part.length);
  const sep = mark === "/" ? "\\/" : mark!;
  const parts =
    order === "day"
      ? [code(day, "d"), code(month, "m")]
      : [code(month, "m"), code(day, "d")];
  return dateCell(
    Number(year),
    Number(month),
    Number(day),
    [...parts, "yyyy"].join(sep),
  );
}

/**
 * An amount as a number. The text is put into the one spelling the shared
 * reader takes (`1,234.56-`), so its rules on signs, brackets, symbols and
 * digits stay the only ones.
 *
 * `sided`: every amount of this column carries a `Cr` or `Dr`, so a debit is
 * below zero. In a column where only some do, the bare ones could be either.
 */
function readAmount(
  cell: string,
  { decimal }: Evidence,
  sided: boolean,
): SheetNumber | null {
  const bare = bareAmount(cell);
  if (!bare || (bare.side && !sided)) return null;
  const { digits, unsided, side } = bare;
  const cents = decimal === "," ? COMMA_CENTS : POINT_CENTS;
  // Three figures after the only mark (`1.234`) are thousands in one country
  // and a fraction in another. Beside cents printed with a point, a comma
  // can only be thousands; nothing else is certain.
  const certain =
    cents.test(digits) ||
    /^\d+$/.test(digits) ||
    (decimal === "." && /^\d{1,3}(?:,\d{3})+$/.test(digits));
  if (!certain) return null;
  const [whole = "", fraction] =
    decimal === "," ? digits.split(",") : digits.split(".");
  const plain =
    whole.includes(",") || /^\d+$/.test(whole)
      ? whole
      : whole.replace(/[.'’ ]/g, ",");
  // A symbol after the amount goes to the front, where the reader wants it.
  const symbol = new RegExp(SYMBOL, "u").exec(unsided)?.[0] ?? "";
  const amount = symbol + (fraction ? `${plain}.${fraction}` : plain);
  const minus = /[-−]/.test(unsided);
  const brackets = unsided.startsWith("(");
  if (side && (minus || brackets)) return null;
  const read = parseSheetNumber(
    brackets
      ? minus
        ? ""
        : `(${amount})`
      : /[-−]$/.test(unsided)
        ? `${amount}-`
        : minus
          ? `-${amount}`
          : amount,
  );
  if (!read || !side) return read;
  const debit = /^[ds]/i.test(side);
  const mark = `"${/\s\S+$/.test(cell.trim()) ? " " : ""}${side}"`;
  if (!debit) return { value: read.value, format: withMark(read.format, mark) };
  // The reader's own format for the negative: one section, whatever the
  // grouping, so that a second section can carry the mark.
  const below = parseSheetNumber(`-${amount}`)!;
  return {
    value: below.value,
    format: `${below.format};${below.format}${mark}`,
  };
}

/** `mark` after every section of a format (lakh grouping has three). */
const withMark = (format: string, mark: string) =>
  format
    .split(";")
    .map((section) => section + mark)
    .join(";");

// ───────────────────────────────── tables ───────────────────────────────────

const filled = (cell: string | undefined) => !!cell;

function kindsOf(rows: readonly (readonly string[])[]): Kind[] {
  return (rows[0] ?? []).map((_, c) => {
    const cells = rows.map((row) => row[c] ?? "").filter(filled);
    const dates = cells.filter(looksLikeDate).length;
    const amounts = cells.filter(looksLikeAmount).length;
    // A heading cell or two is neither, so half of the cells is enough; a
    // column with fewer is text with a figure in it.
    if (dates > 0 && 2 * dates >= cells.length - 1) return "date";
    if (amounts > 0 && 2 * amounts >= cells.length - 1) return "amount";
    return "text";
  });
}

const isStatement = (kinds: readonly Kind[]) => {
  const date = kinds.indexOf("date");
  return date >= 0 && kinds.indexOf("amount", date) > date;
};

/**
 * How many rows at the top are headings: no date and no amount in any of
 * them. A second or third heading line fills two or more cells; one cell of
 * text there is a section's name or the first line of a payment.
 */
function headingLines(rows: readonly (readonly string[])[]): number {
  let n = 0;
  while (n < 3 && n < rows.length) {
    const cells = rows[n]!.filter(filled);
    if (cells.length < 2 || cells.some((c) => /\d/.test(c))) break;
    n++;
  }
  return n;
}

const sameCells = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((cell, i) => cell === b[i]);

const mergeCells = (a: readonly string[], b: readonly string[]) =>
  a.map((cell, c) => [cell, b[c] ?? ""].filter(filled).join(" "));

/** Each column of `a` stands over the same column of `b`, and over no other. */
const sameColumns = (a: readonly Span[], b: readonly Span[]) =>
  a.length === b.length &&
  a.every((x, i) =>
    b.every((y, j) => (x.start < y.end && y.start < x.end) === (i === j)),
  );

const ROLE_WORDS: readonly [Role, RegExp][] = [
  ["balance", /\bbalance\b|saldo|kontostand|\bsolde\b/i],
  [
    "out",
    /\bdebits?\b|withdraw|\b(?:money|paid|payments?) out\b|\bsoll\b|lastschrift|\bd[ée]bit/i,
  ],
  [
    "in",
    /\bcredits?\b|deposit|\b(?:money|paid|payments?) in\b|\bhaben\b|gutschrift|\bcr[ée]dit/i,
  ],
  ["amount", /\bamount\b|betrag|umsatz|\bmontant\b|\bimporte\b/i],
];

/** What an amount column is, by its heading; null when it says two things. */
function roleOf(heading: string): Role | null {
  const roles = ROLE_WORDS.filter(([, words]) => words.test(heading)).map(
    ([role]) => role,
  );
  // "Withdrawal Amount" is a withdrawal.
  const sharp = roles.length > 1 ? roles.filter((r) => r !== "amount") : roles;
  return sharp.length === 1 ? sharp[0]! : null;
}

/** Text that a page repeats with other figures is the same line. */
const lineKey = (text: string) => text.replace(/\d+/g, "#").toLowerCase();
const withoutContinued = (title: string) =>
  title.replace(/[\s,(-]*\bcont(?:inued|'?d|\.)?\)?\.?$/i, "").trim();

/** One piece of the statement: a table, or a payment that stood alone. */
interface Part {
  page: number;
  rows: string[][];
  columns: Span[];
  /** The printed lines above it, nearest first, up to the part before it. */
  above: PageRow[];
  /** Another part comes before it on its page. */
  follows: boolean;
  pitch: number;
}

/** How many lines above a page's first part may name it. */
const LINES_ABOVE = 3;

/** Which columns a printed phrase stands over. */
const over = (columns: readonly Span[], x0: number, x1: number) =>
  columns.flatMap((c, i) => (x0 < c.end && c.start < x1 ? [i] : []));

/** A printed line as a row of these columns; null when a phrase fits none. */
function asRow(line: PageRow, columns: readonly Span[]): string[] | null {
  const row = columns.map(() => "");
  for (const phrase of line.phrases) {
    const at = over(columns, phrase.x0, phrase.x1);
    if (at.length !== 1 || row[at[0]!]) return null;
    row[at[0]!] = phrase.text;
  }
  return row;
}

/**
 * A table with no headings and fewer columns than the one before it, as rows
 * of that one's columns: a page with no payment in has no such column. Each of
 * its columns must stand under one of theirs, and no two under the same.
 */
function underColumns(
  table: { rows: string[][]; columns: Span[] },
  columns: readonly Span[] | null,
): { rows: string[][]; columns: Span[] } {
  if (
    !columns ||
    table.columns.length >= columns.length ||
    headingLines(table.rows) > 0
  )
    return table;
  const at = table.columns.map((c) => over(columns, c.start, c.end));
  if (
    at.some((hit) => hit.length !== 1) ||
    new Set(at.flat()).size !== at.length
  )
    return table;
  return {
    rows: table.rows.map((row) =>
      columns.map((_, c) => row[at.findIndex((hit) => hit[0] === c)] ?? ""),
    ),
    columns: columns.map((c, i) => {
      const own = table.columns[at.findIndex((hit) => hit[0] === i)] ?? c;
      return {
        start: Math.min(c.start, own.start),
        end: Math.max(c.end, own.end),
      };
    }),
  };
}

const isPaymentLine = ({ phrases }: PageRow) =>
  phrases.length >= 2 &&
  looksLikeDate(phrases[0]!.text) &&
  phrases.slice(1).some((p) => looksLikeAmount(p.text));

/**
 * The statement's tables in printed order, and with them every payment the
 * detector left out: one line between two section names is no table, but it is
 * a payment. A line with a date and an amount that stands under none of the
 * columns is counted, never guessed into one.
 */
function partsOf(pages: readonly PageTables[]) {
  const parts: Part[] = [];
  const other: DetectedTable[] = [];
  let leftOut = 0;
  let columns: Span[] | null = null;
  let pitch = 0;
  for (const { pageNumber: page, lines, tables } of pages) {
    const mine = tables.filter((t) => isStatement(kindsOf(t.rows)));
    for (const table of tables)
      if (!mine.includes(table))
        other.push({ pageNumber: page, rows: table.rows });
    columns ??= mine[0]?.columns ?? null;
    let done = -1;
    const add = (
      from: number,
      to: number,
      rows: string[][],
      cols: Span[],
      height: number,
    ) => {
      parts.push({
        page,
        rows,
        columns: cols,
        above: lines
          .slice(done < 0 ? Math.max(0, from - LINES_ABOVE) : done + 1, from)
          .reverse(),
        follows: done >= 0,
        pitch: height,
      });
      done = to;
      columns = cols;
      pitch = height;
    };
    for (let i = 0; i < lines.length; i++) {
      const table = tables.find((t) => i >= t.from && i <= t.to);
      if (table) {
        if (mine.includes(table)) {
          const { rows, columns: own } = underColumns(table, columns);
          add(
            table.from,
            table.to,
            rows,
            own,
            Math.max(1, (table.top - table.bottom) / (table.rows.length - 1)),
          );
        }
        i = table.to;
      } else if (isPaymentLine(lines[i]!)) {
        const row = columns && asRow(lines[i]!, columns);
        if (!row) {
          leftOut++;
          continue;
        }
        // Its own further lines, which no table carries either.
        const rows = [row];
        let to = i;
        for (let next = lines[i + 1]; next; next = lines[to + 1]) {
          const more = next.phrases.length === 1 && asRow(next, columns!);
          if (!more || more[0] || lines[to]!.y - next.y > 2 * pitch) break;
          rows.push(more);
          to++;
        }
        add(i, to, rows, columns!, pitch);
        i = to;
      }
    }
  }
  return { parts, other, leftOut };
}

/** Parts that are one table: the headings, and the rows of each page. */
interface Block {
  title: string;
  heading: string[] | null;
  kinds: Kind[];
  columns: Span[];
  /** One list per page: a page's end is not a place to join two rows. */
  pages: string[][][];
  lastPage: number;
}

/**
 * What the lines above a part say about it: a section's name right above it,
 * a heading row above that which the detector left out because one row alone
 * is no table, and text that goes on from the payment before.
 */
function aboveOf(part: Part, repeated: ReadonlySet<string>) {
  const { columns, follows } = part;
  let title = "";
  let heading: string[] | null = null;
  const text: string[][] = [];
  let y: number | null = null;
  for (const line of part.above) {
    if (y !== null && line.y - y > 2.5 * part.pitch) break;
    y = line.y;
    const [first, ...rest] = line.phrases;
    if (!first) continue;
    if (rest.length > 0) {
      const row = asRow(line, columns);
      if (
        row &&
        !row.some((cell) => /\d/.test(cell)) &&
        row.some((cell) => roleOf(cell))
      )
        heading = row;
      break;
    }
    // Between two parts of one page, a line that starts right of the first
    // column is a description too wide for its column, not a section's name.
    const from = columns.findIndex((c) => first.x0 < c.end);
    if (follows && from > 0 && !title) {
      text.unshift(columns.map((_, c) => (c === from ? first.text : "")));
      continue;
    }
    if (title || text.length > 0) break;
    if (
      !follows &&
      (/\d/.test(first.text) || repeated.has(lineKey(first.text)))
    )
      break;
    title = first.text;
  }
  return { title, heading, text };
}

function blocksOf(parts: readonly Part[]): Block[] {
  const seen = new Map<string, Set<number>>();
  for (const part of parts)
    for (const { phrases } of part.above)
      for (const { text } of phrases) {
        const key = lineKey(text);
        seen.set(key, (seen.get(key) ?? new Set()).add(part.page));
      }
  const repeated = new Set(
    [...seen].filter(([, pages]) => pages.size > 1).map(([key]) => key),
  );
  const blocks: Block[] = [];
  for (const part of parts) {
    const n = headingLines(part.rows);
    const above = aboveOf(part, repeated);
    const printed = n
      ? part.rows.slice(0, n).reduce(mergeCells)
      : above.heading;
    const last = blocks[blocks.length - 1];
    const fits = !!last && sameColumns(last.columns, part.columns);
    const heading = printed ?? (fits ? last.heading : null);
    const body = [...above.text, ...part.rows.slice(n)];
    const sameTitle =
      above.title === "" ||
      withoutContinued(above.title) === withoutContinued(last?.title ?? "");
    const joins =
      !!last &&
      sameTitle &&
      (printed
        ? part.page === last.lastPage + 1 &&
          !!last.heading &&
          sameCells(last.heading, printed)
        : fits && part.page - last.lastPage <= 1);
    if (joins) {
      if (part.page === last.lastPage) last.pages.at(-1)!.push(...body);
      else last.pages.push(body);
      last.lastPage = part.page;
      last.columns = last.columns.map((c, i) => ({
        start: Math.min(c.start, part.columns[i]!.start),
        end: Math.max(c.end, part.columns[i]!.end),
      }));
    } else
      blocks.push({
        title: above.title,
        heading,
        kinds: [],
        columns: part.columns,
        pages: [body],
        lastPage: part.page,
      });
  }
  for (const block of blocks) block.kinds = kindsOf(block.pages.flat());
  return blocks;
}

// ───────────────────────────────── payments ─────────────────────────────────

/** A balance the bank prints between payments: no description goes on it. */
const BALANCE_LINE =
  /balance|brought forward|carried forward|saldo|kontostand|\bsolde\b/i;

/**
 * Join the lines of one payment. A line of text alone (no date, no amount)
 * continues a payment, and the document shows which way round it prints them:
 *
 *  - amounts beside the FIRST line, the usual way: the text belongs to the
 *    payment above it;
 *  - amounts beside the LAST line: a date with text opens a payment, and the
 *    next amount closes it.
 *
 * A document that shows both keeps every line as printed. So does a line of
 * text with nothing to belong to: at the top of a page, or under a balance.
 */
function joinPayments(block: Block): string[][] {
  const { kinds } = block;
  const has = (row: readonly string[], kind: Kind) =>
    row.some((cell, c) => kinds[c] === kind && filled(cell));
  const type = (row: readonly string[]) =>
    (has(row, "date") ? "D" : "") + (has(row, "amount") ? "A" : "") || "T";
  // One letter a row: P a whole payment, D a date with no amount, A an amount
  // with no date, T text alone.
  const shape = block.pages.map((rows) =>
    rows.map((row) => type(row).replace("DA", "P")).join(""),
  );
  const opens = shape.some((s) => /DT*A/.test(s));
  const follows = shape.some((s) => /[PA]T+(?:[PD]|$)/.test(s));
  if (opens && follows) return block.pages.flat();
  return block.pages.flatMap((rows, p) => {
    if (opens) {
      const out: string[][] = [];
      for (const m of shape[p]!.matchAll(/DT*A|T+A|./g))
        out.push(rows.slice(m.index, m.index + m[0].length).reduce(mergeCells));
      return out;
    }
    const out: string[][] = [];
    let open = false;
    rows.forEach((row, i) => {
      if (shape[p]![i] !== "T") {
        out.push(row);
        open = !row.some((c, k) => kinds[k] === "text" && BALANCE_LINE.test(c));
      } else if (open) out.push(mergeCells(out.pop()!, row));
      else out.push(row);
    });
    return out;
  });
}

// ───────────────────────────── the running balance ──────────────────────────

/** Hundredths, exactly: the values are digits this module read. */
const cents = (value: string) => Math.round(Number(value) * 100);
const TOTAL_LINE = /^(?:sub)?totals?\b|turnover|^summe\b/i;

/** One row for the sum: its sheet row, what it moves, the balance after it. */
interface Step {
  at: number;
  flow: number | "unread" | null;
  balance: number | "unread" | null;
}

/** Whether each printed balance follows from the one before it. */
function followBalance(steps: readonly Step[]) {
  let previous: number | null = null;
  let moved = 0;
  let rows = 0;
  let known = true;
  let checked = 0;
  const wrong: number[] = [];
  for (const { at, flow, balance } of steps) {
    if (flow === "unread") known = false;
    else if (flow !== null) {
      moved += flow;
      rows++;
    }
    if (balance === null) continue;
    if (balance === "unread") previous = null;
    else {
      if (previous !== null && known && rows > 0) {
        checked += rows;
        if (previous + moved !== balance) wrong.push(at);
      }
      previous = balance;
    }
    moved = 0;
    rows = 0;
    known = true;
  }
  return { checked, wrong };
}

// ───────────────────────────────── the sheet ────────────────────────────────

export interface StatementSheet {
  /** The transactions sheet, each cell with its printed text and its value. */
  rows: ReadCell[][];
  /** Tables that are not transactions, as the detector gave them. */
  other: DetectedTable[];
  found: StatementResultMeta;
}

const textCell = (text: string): ReadCell => ({ text, number: null });

/**
 * The statement on these pages, or null when no table on them has a column of
 * dates and a column of amounts.
 */
export function statementSheet(
  pages: readonly PageTables[],
): StatementSheet | null {
  const { parts, other, leftOut } = partsOf(pages);
  if (parts.length === 0) return null;
  const blocks = blocksOf(parts).map((block) => ({
    ...block,
    body: joinPayments(block),
  }));
  const cellsOf = (kind: Kind) =>
    blocks.flatMap((b) =>
      b.body.flatMap((row) =>
        row.filter((cell, c) => b.kinds[c] === kind && filled(cell)),
      ),
    );
  const evidence = evidenceOf(cellsOf("amount"), cellsOf("date"));

  const rows: ReadCell[][] = [];
  let payments = 0;
  let amountsAsText = 0;
  let datesAsText = 0;
  let checked = 0;
  const wrong: number[] = [];
  for (const block of blocks) {
    const { kinds, body, heading, title } = block;
    if (rows.length > 0) rows.push([]);
    if (title) rows.push([textCell(title)]);
    if (heading) rows.push(heading.map(textCell));
    // A month with no payment in leaves its column empty: still a role.
    const roles = kinds.map((kind, c) =>
      kind === "amount" || !body.some((row) => row[c])
        ? roleOf(heading?.[c] ?? "")
        : null,
    );
    const sided = kinds.map((_, c) => {
      const marks = body
        .map((row) => bareAmount(row[c] ?? ""))
        .filter((b): b is Bare => !!b && /[1-9]/.test(b.digits));
      return (
        (roles[c] === "balance" || roles[c] === "amount") &&
        marks.every((b) => b.side !== "")
      );
    });
    const steps: Step[] = [];
    for (const row of body) {
      const cells = row.map((text, c): ReadCell => {
        const number =
          kinds[c] === "date"
            ? readDate(text, evidence)
            : kinds[c] === "amount"
              ? readAmount(text, evidence, sided[c]!)
              : null;
        if (text && !number && kinds[c] === "date") datesAsText++;
        if (text && !number && kinds[c] === "amount") amountsAsText++;
        return { text, number };
      });
      rows.push(cells);
      const at = (role: Role): number | "unread" | null => {
        const c = roles.indexOf(role);
        const cell = c < 0 ? undefined : cells[c];
        if (!cell?.text) return null;
        return cell.number ? cents(cell.number.value) : "unread";
      };
      const [out, into, amount] = [at("out"), at("in"), at("amount")];
      const label = row.filter((_, c) => kinds[c] === "text").join(" ");
      const moves = [out, into, amount].filter((v) => v !== null);
      const total = TOTAL_LINE.test(label.trim());
      const moved = row.some(
        (cell, c) => cell && kinds[c] === "amount" && roles[c] !== "balance",
      );
      if (
        moved &&
        !total &&
        !(
          moves.length === 0 ||
          (out === null && into === null && BALANCE_LINE.test(label))
        )
      )
        payments++;
      if (total) continue;
      steps.push({
        at: rows.length,
        flow: moves.includes("unread")
          ? "unread"
          : moves.length === 0
            ? null
            : ((into ?? 0) as number) +
              ((amount ?? 0) as number) -
              ((out ?? 0) as number),
        balance: at("balance"),
      });
    }
    // Two columns, or one whose amounts carry their sign: otherwise nothing
    // says which way a payment moves the balance.
    const oneOf = (role: Role) => roles.filter((r) => r === role).length === 1;
    const amountAt = roles.indexOf("amount");
    const signed =
      oneOf("amount") &&
      rows
        .slice(-body.length)
        .some((row) => row[amountAt]?.number?.value.startsWith("-"));
    if (!oneOf("balance") || !(signed || (oneOf("in") && oneOf("out"))))
      continue;
    // Some banks print the newest payment first.
    const [down, up] = [steps, [...steps].reverse()].map(followBalance);
    const best = up!.wrong.length < down!.wrong.length ? up! : down!;
    // More wrong than right is a statement this sum does not describe (a
    // loan, where a debit raises the balance), not a list of mistakes.
    if (2 * best.wrong.length > best.checked) continue;
    checked += best.checked;
    wrong.push(...best.wrong);
  }
  wrong.sort((a, b) => a - b);
  return {
    rows,
    other,
    found: {
      payments,
      amountsAsText,
      datesAsText,
      balanceChecked: checked,
      balanceWrong: wrong.length,
      balanceWrongRows: wrong.slice(0, MAX_BALANCE_ROWS_LISTED),
      otherTables: other.length,
      linesLeftOut: leftOut,
    },
  };
}
