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
 * Otherwise the cell keeps its text. No cell of a table is dropped but a
 * heading row that repeats, and none is added. A line outside every table
 * that may be a payment is a row, or it is counted in `linesLeftOut`.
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
import type {
  DetectedTable,
  PageRow,
  PageTables,
  PlacedTable,
  Span,
} from "./detect";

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
    .replace(/^[-−–+]\s?|\s?[-−]$/g, "")
    .replace(new RegExp(`^${SYMBOL}\\s?|\\s?${SYMBOL}$`, "gu"), "")
    .replace(/^[-−–]/, "")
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

/** Text that ends in an amount: two printed cells that ran together. */
const endsInAmount = (cell: string) =>
  /\s/.test(cell.trim()) && looksLikeAmount(cell.trim().split(/\s+/).at(-1)!);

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
  const minus = /[-−–]/.test(unsided);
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
/** A dash printed where an amount would stand: nothing moved. */
const NIL = /^[-–—−]+$/;
const holds = (cell: string | undefined) => !!cell && !NIL.test(cell);

function kindsOf(rows: readonly (readonly string[])[]): Kind[] {
  return (rows[0] ?? []).map((_, c) => {
    const cells = rows.map((row) => row[c] ?? "").filter(holds);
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
 * How many rows at the top are headings: no figure in any of them, and text
 * over the dates or the amounts of the rows below. A page can also begin with
 * the rest of a payment ("Payment | LEEDS GB"), which fills the text columns
 * only; taken as a heading, it cut the page off from the columns before it.
 *
 * One cell alone goes on from the heading above it where it stands over
 * amounts ("Closing" / "Balance"); elsewhere it is a section's name or the
 * first line of a payment.
 */
function headingLines(rows: readonly (readonly string[])[]): number {
  const kinds = kindsOf(
    rows.slice(
      Math.max(
        0,
        rows.findIndex((row) => /\d/.test(row.join(""))),
      ),
    ),
  );
  const names = (row: readonly string[], ...of: Kind[]) =>
    row.some((cell, c) => holds(cell) && of.includes(kinds[c]!));
  let n = 0;
  for (let i = 0; i < 3 && i < rows.length; i++) {
    const row = rows[i]!;
    if (/\d/.test(row.join(""))) break;
    if (
      row.filter(filled).length < 2 &&
      !(n === i && n > 0 && names(row, "amount"))
    )
      break;
    if (names(row, "date", "amount")) n = i + 1;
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
    /\b(?:debits?|dr)\b|withdraw|\b(?:money|paid|payments?) out\b|\bsoll\b|lastschrift|belastung|\bd[ée]bit|\bcargos?\b|^(?:out|charges|dare|af)$/i,
  ],
  [
    "in",
    /\b(?:credits?|cr)\b|deposit|\b(?:money|paid|payments?) in\b|\bhaben\b|gutschrift|\bcr[ée]dit|\babonos?\b|^(?:in|avere|bij)$/i,
  ],
  ["amount", /\bamount\b|betrag|umsatz|\bmontant\b|\bimporte\b/i],
];
/** "Balance (Dr/Cr)" says that the amounts carry a side, not which one. */
const BOTH_SIDES = /\(?\b(?:dr\s?\/\s?cr|cr\s?\/\s?dr)\b\)?/i;
/** The currency beside a heading: "£ Out", "In (EUR)". */
const HEADING_CURRENCY = new RegExp(`${SYMBOL}|\\(\\p{Lu}{3}\\)`, "gu");

/** What an amount column is, by its heading; null when it says two things. */
function roleOf(heading: string): Role | null {
  const words = heading
    .replace(BOTH_SIDES, "")
    .replace(HEADING_CURRENCY, "")
    .trim();
  const roles = ROLE_WORDS.filter(([, of]) => of.test(words)).map(
    ([role]) => role,
  );
  // "Withdrawal Amount" is a withdrawal.
  const sharp = roles.length > 1 ? roles.filter((r) => r !== "amount") : roles;
  return sharp.length === 1 ? sharp[0]! : null;
}

/** Text that a page repeats with other figures is the same line. */
const lineKey = (text: string) => text.replace(/\d+/g, "#").toLowerCase();
/** "Fees (continued)" → "Fees". Cut by hand: a title can be long. */
function withoutContinued(title: string): string {
  const mark = /\bcont(?:inued|'?d|\.)?\)?\.?$/i.exec(title);
  if (!mark) return title.trim();
  let end = mark.index;
  while (end > 0 && /[\s,(-]/.test(title[end - 1]!)) end--;
  return title.slice(0, end).trim();
}

/**
 * A balance the bank prints among the payments, by the phrases banks use.
 * "NEW BALANCE LEEDS" is a shop and "Balance transfer" a payment.
 */
const BALANCE_LINE = new RegExp(
  [
    "(?:brought|carried) forward|balance forward|kontostand",
    "^(?:opening|closing|previous|starting|ending|beginning|start|end) balance\\b",
    "\\bbalance\\s*(?:$|[:,(])",
    "\\bbalance (?:on|as|at|from|of|for|due|[bc]\\/?[fd]|\\d{1,2}(?:[ ./-]|st|nd|rd|th))",
    "^(?:(?:alter|neuer|letzter|nuevo|ancien|nouveau) )?(?:(?:anfangs|end|schluss)?saldo|solde)\\b",
  ].join("|"),
  "i",
);
/** A sum of rows above it, when no date stands beside it. */
const TOTAL_LINE = /^(?:sub)?totals?\b|turnover|^summe\b/i;
/** With a date: "TOTAL WINE" is a shop, and only a bare "Total" is a sum. */
const BARE_TOTAL =
  /^(?:sub)?totals?(?: (?:debits?|credits?|payments|withdrawals|deposits|in|out))*:?$/i;
/** What a page says of the next one is no part of the payment above it. */
const PAGE_TURN =
  /^(?:continued|please turn over|(?:see )?overleaf|page \d+ (?:of|\/) \d+|fortsetzung)\b/i;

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

/** What a line with no date is, once a statement's columns are known. */
type Undated = "fits" | "misses" | null;

/**
 * The statement's tables in printed order, and with them every payment the
 * detector left out: one line between two section names is no table, but it is
 * a payment. A line with an amount that stands under none of the columns is
 * counted, never guessed into one.
 *
 * Banks print a date once for several payments, so a line or a table with no
 * date can be payments too. It is taken where the page shows it: right under
 * the part before it, or with its amount and its balance both under theirs.
 * One alone on a new page, with one amount, may as well be a line of a price
 * list: counted, so that the reader looks. (2026-12-26: until then all of
 * these left the sheet without a word.)
 */
function partsOf(pages: readonly PageTables[]) {
  const parts: Part[] = [];
  const other: DetectedTable[] = [];
  let leftOut = 0;
  let columns: Span[] | null = null;
  let heading: string[] | null = null;
  /** Which columns hold amounts, by their cells or by their heading. */
  let money: boolean[] = [];
  let pitch = 0;

  const amountsIn = (row: readonly string[]) =>
    row.filter((cell, c) => money[c] && looksLikeAmount(cell)).length;
  /** Text beside an amount, and nothing that a payment does not have. */
  const undatedRow = (row: readonly string[]) =>
    amountsIn(row) > 0 &&
    row.every(
      (cell, c) => !holds(cell) || !money[c] || looksLikeAmount(cell),
    ) &&
    row.some((cell, c) => c > 0 && !money[c] && holds(cell)) &&
    !row[0];
  const undatedLine = (line: PageRow): Undated => {
    if (
      !columns ||
      line.phrases.length < 2 ||
      !line.phrases.slice(1).some((p) => looksLikeAmount(p.text))
    )
      return null;
    const label = line.phrases[0]!.text;
    const row = asRow(line, columns);
    if (row && undatedRow(row)) return "fits";
    return TOTAL_LINE.test(label) || BALANCE_LINE.test(label) ? null : "misses";
  };

  for (const { pageNumber: page, lines, tables } of pages) {
    const mine = tables.filter((t) => isStatement(kindsOf(t.rows)));
    if (!columns && mine[0]) {
      columns = mine[0].columns;
      money = kindsOf(mine[0].rows).map((kind) => kind === "amount");
    }
    let done = -1;
    /** No gap and no more than a few lines since the part before it. */
    const goesOn = (from: number) =>
      done >= 0 &&
      from - done <= LINES_ABOVE + 1 &&
      lines
        .slice(done, from)
        .every((line, i) => line.y - lines[done + i + 1]!.y <= 2.5 * pitch);
    const add = (
      from: number,
      to: number,
      rows: string[][],
      cols: Span[],
      height: number,
    ) => {
      const n = headingLines(rows);
      if (n > 0) heading = rows.slice(0, n).reduce(mergeCells);
      const kinds = kindsOf(rows.slice(n));
      money = cols.map(
        (_, c) =>
          kinds[c] === "amount" ||
          (n > 0 ? roleOf(heading![c]!) !== null : money[c] === true),
      );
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
    /** A table with no dates, as rows of the statement's columns, or null. */
    const undatedTable = (table: PlacedTable) => {
      const last = parts.at(-1);
      if (!columns || !last || page - last.page > 1) return null;
      const fitted = underColumns(table, columns);
      if (
        fitted.columns.length !== columns.length ||
        !fitted.columns.every((c, i) => {
          const at = over(columns!, c.start, c.end);
          return at.length === 1 && at[0] === i;
        })
      )
        return null;
      const n = headingLines(fitted.rows);
      if (
        n > 0 &&
        !(
          heading &&
          sameCells(heading, fitted.rows.slice(0, n).reduce(mergeCells))
        )
      )
        return null;
      const body = fitted.rows.slice(n);
      const fits =
        body.some(undatedRow) &&
        body.every(
          (row) =>
            undatedRow(row) || row.every((cell, c) => !cell || !money[c]),
        );
      const shown =
        n > 0 || goesOn(table.from) || body.some((row) => amountsIn(row) > 1);
      return fits && shown ? fitted : null;
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const table = tables.find((t) => i >= t.from && i <= t.to);
      if (table) {
        const part = mine.includes(table)
          ? underColumns(table, columns)
          : undatedTable(table);
        if (part)
          add(
            table.from,
            table.to,
            part.rows,
            part.columns,
            Math.max(1, (table.top - table.bottom) / (table.rows.length - 1)),
          );
        else other.push({ pageNumber: page, rows: table.rows });
        i = table.to;
        continue;
      }
      let row: string[] | null = null;
      if (isPaymentLine(line)) row = columns && asRow(line, columns);
      else {
        const what = undatedLine(line);
        const near = goesOn(i);
        // Above a page's own statement table stand its letterhead and sums.
        const alone = mine.length === 0 && parts.length > 0 && done < 0;
        if (what === null || !(near || alone)) continue;
        if (what === "misses" && !near) continue;
        const fitted = what === "fits" ? asRow(line, columns!) : null;
        if (fitted && (near || amountsIn(fitted) > 1)) row = fitted;
        else if (
          fitted?.some((c) => TOTAL_LINE.test(c) || BALANCE_LINE.test(c))
        )
          continue;
      }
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
  for (const block of blocks) {
    const body = block.pages.flat();
    // A column of a few words and one amount holds amounts if its heading
    // says so.
    block.kinds = kindsOf(body).map((kind, c) =>
      kind === "text" &&
      roleOf(block.heading?.[c] ?? "") &&
      body.some((row) => looksLikeAmount(row[c] ?? ""))
        ? "amount"
        : kind,
    );
  }
  return blocks;
}

// ───────────────────────────────── payments ─────────────────────────────────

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
 * What a page says of the next ("Continued on next page") is no payment's.
 */
function joinPayments(block: Block): string[][] {
  const { kinds } = block;
  const has = (row: readonly string[], kind: Kind) =>
    row.some((cell, c) => kinds[c] === kind && holds(cell));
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
      // A date or text, any text after it and the amount that closes them are
      // one payment; everything else is a row of its own. One pass.
      const out: string[][] = [];
      const letters = shape[p]!;
      for (let i = 0; i < rows.length;) {
        let to = i;
        if (letters[i] === "D") to++;
        while (letters[to] === "T") to++;
        if (to > i && letters[to] === "A")
          out.push(rows.slice(i, ++to).reduce(mergeCells));
        else out.push(...rows.slice(i, (to = Math.max(to, i + 1))));
        i = to;
      }
      return out;
    }
    const out: string[][] = [];
    let open = false;
    rows.forEach((row, i) => {
      if (shape[p]![i] !== "T") {
        out.push(row);
        open = !row.some((c, k) => kinds[k] === "text" && BALANCE_LINE.test(c));
      } else if (row.some((c) => PAGE_TURN.test(c))) {
        out.push(row);
        open = false;
      } else if (open) out.push(mergeCells(out.pop()!, row));
      else out.push(row);
    });
    return out;
  });
}

// ───────────────────────────── the running balance ──────────────────────────

/** Hundredths, exactly: the values are digits this module read. */
const cents = (value: string) => Math.round(Number(value) * 100);

/** What one printed amount moves: hundredths, or a cell nobody could read. */
type Move = number | "unread" | null;

/** One row for the sum: its sheet row, what it moves, the balance after it. */
interface Step {
  at: number;
  /** Under a "money out" heading, as printed. */
  out: Move;
  /** Under "money in", or a signed amount. */
  plus: Move;
  balance: Move;
  /** A dated row with no amount to be seen: a new balance is unexplained. */
  bare: boolean;
  /** It reads as a sum of other rows: it moves the balance only if that shows. */
  total: boolean;
}

/** What a row moves, under one reading of the columns' signs. */
type Reading = (out: number, plus: number) => number;

interface Followed {
  checked: number;
  /** Sheet rows whose balance does not follow. */
  wrong: number[];
  /** Rows that read as a total and are a payment ("TOTAL ENERGIES"). */
  paid: number[];
}

/** Whether each printed balance follows from the one before it. */
function followBalance(steps: readonly Step[], reading: Reading): Followed {
  let previous: number | null = null;
  let moved = 0;
  let rows = 0;
  let known = true;
  let checked = 0;
  let totals: { at: number; flow: number }[] = [];
  const wrong: number[] = [];
  const paid: number[] = [];
  const settle = (balance: number | null) => {
    previous = balance;
    moved = 0;
    rows = 0;
    known = true;
    totals = [];
  };
  for (const { at, out, plus, balance, bare, total } of steps) {
    const read = out !== "unread" && plus !== "unread";
    const flow = read ? reading(out ?? 0, plus ?? 0) : 0;
    if (total) {
      if (!read || flow === 0) continue;
      if (balance === null) totals.push({ at, flow });
      else if (
        known &&
        previous !== null &&
        previous + moved + flow === balance
      ) {
        checked += rows + 1;
        paid.push(at);
        settle(balance);
      }
      continue;
    }
    if (!read) known = false;
    else if (out !== null || plus !== null) {
      moved += flow;
      rows++;
    }
    if (balance === null) continue;
    if (balance === "unread") {
      settle(null);
      continue;
    }
    if (bare && rows === 0 && previous !== null && previous !== balance) {
      checked++;
      wrong.push(at);
    } else if (previous !== null && known && rows > 0) {
      checked += rows;
      const extra = totals.reduce((sum, t) => sum + t.flow, 0);
      if (previous + moved !== balance) {
        if (extra !== 0 && previous + moved + extra === balance) {
          checked += totals.length;
          paid.push(...totals.map((t) => t.at));
        } else wrong.push(at);
      }
    }
    settle(balance);
  }
  return { checked, wrong, paid };
}

/**
 * The reading of the columns under which the balances follow best. The usual
 * one first: "out" lowers the balance, with its amounts printed plain. Then
 *
 *  - a bank that prints the minus as well (`-20.00` under Money out), which
 *    counts only where every amount of that column has one, since one minus
 *    among plain amounts is a payment given back;
 *  - a loan or a card, whose balance is what is owed: a debit raises it. That
 *    is believed only when every balance follows, and more than one.
 */
function bestReading(steps: readonly Step[]): Followed {
  // Some banks print the newest payment first.
  const orders = [steps, [...steps].reverse()];
  const under = (reading: Reading) =>
    orders
      .map((order) => followBalance(order, reading))
      .reduce((a, b) => (b.wrong.length < a.wrong.length ? b : a));
  let best = under((out, plus) => plus - out);
  if (best.wrong.length === 0) return best;
  const outs = steps.flatMap(({ out }) =>
    out && out !== "unread" ? [out] : [],
  );
  if (outs.every((out) => out < 0)) {
    const printed = under((out, plus) => plus + out);
    if (printed.wrong.length < best.wrong.length) best = printed;
  }
  const owed = under((out, plus) => out - plus);
  return owed.wrong.length === 0 && owed.checked > 1 ? owed : best;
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
      kind === "amount" || !body.some((row) => holds(row[c]))
        ? roleOf(heading?.[c] ?? "")
        : null,
    );
    /**
     * With no heading that says "balance", the last amount column is taken
     * for one when a row fills it beside another amount: money out and money
     * in never stand on one row.
     */
    const lastAmount = kinds.lastIndexOf("amount");
    const guessed =
      !roles.includes("balance") &&
      lastAmount >= 0 &&
      roles[lastAmount] === null &&
      body.some(
        (row) =>
          holds(row[lastAmount]) &&
          row.some(
            (cell, c) => c < lastAmount && kinds[c] === "amount" && holds(cell),
          ),
      )
        ? lastAmount
        : -1;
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
        // "Total deposits" under the dates is no date, and a dash no amount.
        if (!number && /\d/.test(text)) {
          if (kinds[c] === "date") datesAsText++;
          if (kinds[c] === "amount") amountsAsText++;
        }
        return { text, number };
      });
      rows.push(cells);
      const at = (role: Role): Move => {
        const c = roles.indexOf(role);
        const cell = c < 0 ? undefined : cells[c];
        if (!holds(cell?.text)) return null;
        return cell!.number ? cents(cell!.number.value) : "unread";
      };
      const [out, into, amount] = [at("out"), at("in"), at("amount")];
      const dated = row.some(
        (cell, c) => kinds[c] === "date" && looksLikeDate(cell),
      );
      // The label can stand under the dates: "Total deposits".
      const label = row
        .filter(
          (cell, c) =>
            kinds[c] !== "amount" && holds(cell) && !looksLikeDate(cell),
        )
        .join(" ")
        .trim();
      const total = (dated ? BARE_TOTAL : TOTAL_LINE).test(label);
      const isBalance =
        out === null && into === null && BALANCE_LINE.test(label);
      const moved = row.some(
        (cell, c) =>
          holds(cell) &&
          kinds[c] === "amount" &&
          roles[c] !== "balance" &&
          c !== guessed,
      );
      // "CAFE 5.00": the amount ran into the text beside it, so no column has
      // it. It is a payment all the same, with an amount left as text.
      const fused =
        dated &&
        !moved &&
        !isBalance &&
        row.some((cell, c) => kinds[c] === "text" && endsInAmount(cell));
      if (fused) amountsAsText++;
      if ((moved && !total && !isBalance) || fused) payments++;
      const plus =
        into === "unread" || amount === "unread"
          ? "unread"
          : into === null && amount === null
            ? null
            : (into ?? 0) + (amount ?? 0);
      steps.push({
        at: rows.length,
        out: fused ? "unread" : out,
        plus: isBalance ? null : plus,
        balance: at("balance"),
        bare: dated && !moved && !fused && !isBalance,
        total,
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
    const best = bestReading(steps);
    checked += best.checked;
    payments += best.paid.length;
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
