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
import {
  type Choose,
  type GridPage,
  type GridTable,
  statementGrid,
} from "./statement-grid";
import {
  BALANCE_LINE,
  bareAmount,
  COMMA_CENTS,
  looksLikeAmount,
  looksLikeDate,
  NIL,
  POINT_CENTS,
  SYMBOL,
  TOTAL_LINE,
  YEAR,
  figureIn,
  type Bare,
} from "./statement-shapes";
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

/** An overdrawn balance, whatever the other balances carry. */
const OVERDRAWN = /\d\s?O\/?D\.?$/;

/** Text that ends in an amount: two printed cells that ran together. */
const endsInAmount = (cell: string) =>
  /\s/.test(cell.trim()) && looksLikeAmount(cell.trim().split(/\s+/).at(-1)!);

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
  const debit = /^[dso]/i.test(side);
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
    /\b(?:debits?|dr)\b|withdraw|\b(?:money|paid|payments?) out\b|\bsoll\b|lastschrift|belastung|\bd[ée]bit|\bcargos?\b|addebit|\buscite\b|^(?:out|charges|dare|af)$/i,
  ],
  [
    "in",
    /\b(?:credits?|cr)\b|deposit|\b(?:money|paid|payments?) in\b|\bhaben\b|gutschrift|\bcr[ée]dit|\babonos?\b|accredit|\bentrate\b|^(?:in|avere|bij)$/i,
  ],
  ["amount", /\bamount\b|betrag|umsatz|\bmontant\b|\bimport[eo]\b|\bbedrag\b/i],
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

/** With a date: "TOTAL WINE" is a shop, and only a bare "Total" is a sum. */
const BARE_TOTAL =
  /^(?:(?:sub)?tota(?:ls?|le|al|ux)|sum(?:me|a))(?: (?:debits?|credits?|payments|withdrawals|deposits|in|out))*:?$/i;
/** A column beside the amounts that holds only the side each is on. */
const OUT_MARK = /^(?:dr?|db|debit|s|soll|af|[-−–])\.?$/i;
const IN_MARK = /^(?:cr?|credit|h|haben|a|bij|\+)\.?$/i;
/** What a page says of the next one is no part of the payment above it. */
const PAGE_TURN =
  /^(?:continued|please turn over|(?:see )?overleaf|page \d+ (?:of|\/) \d+|fortsetzung)\b/i;

/** One piece of the statement: a table, or a payment that stood alone. */
interface Part {
  page: number;
  rows: string[][];
  /** Where each row is printed, from the foot of the page up. */
  ys: number[];
  columns: Span[];
  /** The printed lines above it, nearest first, up to the part before it. */
  above: PageRow[];
  /** Another part comes before it on its page. */
  follows: boolean;
  pitch: number;
  /** Its columns are, one for one, those of the part before it. */
  carried: boolean;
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

const isCarried = (table: PlacedTable | GridTable) =>
  "carried" in table && table.carried;

const isPaymentLine = ({ phrases }: PageRow) =>
  phrases.length >= 2 &&
  looksLikeDate(phrases[0]!.text) &&
  phrases.slice(1).some((p) => looksLikeAmount(p.text));

/** A line that begins with a date, also where its text follows one space on. */
function beginsDated({ phrases }: PageRow): boolean {
  const words = phrases[0]?.text.split(" ") ?? [];
  return [1, 2, 3].some((n) => looksLikeDate(words.slice(0, n).join(" ")));
}

/**
 * Beside a page's payments, another table with dates and figures is payments
 * too when its heading names money in, out or an amount, or when it stands under the
 * same columns with no heading. "Rate from | Gross rate" is neither, and its
 * "1.50" must not be weighed with the statement's "1.234,56".
 */
function isAlsoPayments(
  table: PlacedTable,
  columns: readonly Span[] | null,
): boolean {
  const n = headingLines(table.rows);
  const kinds = kindsOf(table.rows.slice(n));
  return n > 0
    ? table.rows
        .slice(0, n)
        .reduce(mergeCells)
        .some(
          (label, c) =>
            kinds[c] === "amount" && !["balance", null].includes(roleOf(label)),
        )
    : !!columns && sameColumns(columns, table.columns);
}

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
function partsOf(pages: readonly GridPage[]) {
  const parts: Part[] = [];
  const other: DetectedTable[] = [];
  let leftOut = 0;
  let columns: Span[] | null = null;
  let heading: string[] | null = null;
  /** Which columns hold amounts, by their cells or by their heading. */
  let money: boolean[] = [];
  let pitch = 0;
  const read = pages.some((p) => p.tables.some((t) => "carried" in t));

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

  for (const { pageNumber: page, lines, tables, ...unread } of pages) {
    leftOut += unread.unplaced ?? 0;
    for (const { rows } of unread.aside ?? [])
      other.push({ pageNumber: page, rows });
    const mine = tables.filter(
      (t) =>
        ("paid" in t && t.paid) ||
        (isStatement(kindsOf(t.rows)) &&
          (!read || "carried" in t || isAlsoPayments(t, columns))),
    );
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
      carried = false,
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
        ys: lines.slice(from, to + 1).map(({ y }) => y),
        columns: cols,
        above: lines
          .slice(done < 0 ? Math.max(0, from - LINES_ABOVE) : done + 1, from)
          .reverse(),
        follows: done >= 0,
        pitch: height,
        carried: carried && parts.length > 0,
      });
      done = to;
      columns = cols;
      pitch = height;
    };
    /** Whether more of the page's payments stand below line `i`. */
    const between = (i: number) => done >= 0 && mine.some((t) => t.from > i);
    /**
     * A figure right where the amounts end, in a line that is no row and that
     * no other rule counts: "204" beside a date, or among the payments.
     */
    const maybePaid = (line: PageRow, i: number) =>
      !!columns &&
      parts.length > 0 &&
      (looksLikeDate(line.phrases[0]?.text ?? "") || between(i)) &&
      !TOTAL_LINE.test(line.phrases[0]!.text) &&
      !BALANCE_LINE.test(line.phrases[0]!.text) &&
      line.phrases
        .slice(1)
        .some(
          (p) =>
            figureIn(p.text) &&
            columns!.some((c, k) => money[k] && Math.abs(c.end - p.x1) <= 3),
        );
    const paidLater = (line: PageRow) => parts.length > 0 && beginsDated(line);
    /** A table with no dates, as rows of the statement's columns, or null. */
    const undatedTable = (table: PlacedTable | GridTable) => {
      const last = parts.at(-1);
      if (!columns || !last || page - last.page > 1) return null;
      const fitted = isCarried(table) ? table : underColumns(table, columns);
      if (
        !isCarried(table) &&
        (fitted.columns.length !== columns.length ||
          !fitted.columns.every((c, i) => {
            const at = over(columns!, c.start, c.end);
            return at.length === 1 && at[0] === i;
          }))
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
          ? isCarried(table)
            ? table
            : underColumns(table, columns)
          : undatedTable(table);
        if (part)
          add(
            table.from,
            table.to,
            part.rows,
            part.columns,
            table.rows.length > 1
              ? Math.max(
                  1,
                  (table.top - table.bottom) / (table.rows.length - 1),
                )
              : "pitch" in table
                ? table.pitch
                : pitch,
            isCarried(table),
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
        if (what === null || !(near || alone)) {
          if (what ? between(i) : maybePaid(line, i)) leftOut++;
          continue;
        }
        if (what === "misses" && !near) {
          if (between(i) || paidLater(line)) leftOut++;
          continue;
        }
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
  /** Where each of those rows is printed. */
  ys: number[][];
  lastPage: number;
}

/** A line's phrases; two that stand no further apart than words are one. */
function closePhrases({ phrases, words }: PageRow): PageRow["phrases"] {
  const space = 0.7 * (words?.[0]?.height ?? 0);
  const out: PageRow["phrases"][number][] = [];
  for (const phrase of phrases) {
    const last = out.at(-1);
    if (last && phrase.x0 - last.x1 <= space)
      out[out.length - 1] = {
        ...last,
        x1: phrase.x1,
        text: `${last.text} ${phrase.text}`,
      };
    else out.push(phrase);
  }
  return out;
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
  const ys: number[] = [];
  let y: number | null = null;
  for (const line of part.above) {
    if (y !== null && line.y - y > 2.5 * part.pitch) break;
    y = line.y;
    const [first, ...rest] = closePhrases(line);
    if (!first) continue;
    if (rest.length > 0) {
      const row: string[] | null = heading ? null : asRow(line, columns);
      if (
        row &&
        !row.some((cell) => /\d/.test(cell)) &&
        row.some((cell) => roleOf(cell))
      ) {
        heading = row;
        continue;
      }
      break;
    }
    // Over a heading stands a section's name, whatever its indent.
    // Between two parts of one page, a line that starts right of the first
    // column is a description too wide for its column, not a section's name.
    const from = columns.findIndex((c) => first.x0 < c.end);
    if (follows && from > 0 && !title && !heading) {
      text.unshift(columns.map((_, c) => (c === from ? first.text : "")));
      ys.unshift(line.y);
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
  return { title, heading, text, ys };
}

const isAmounts = (cells: readonly string[]) =>
  cells.some(looksLikeAmount) ||
  (cells.length > 0 && cells.every((cell) => bareAmount(cell)));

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
    const fits =
      !!last &&
      last.columns.length === part.columns.length &&
      (part.carried || sameColumns(last.columns, part.columns));
    const heading = printed ?? (fits ? last.heading : null);
    const body = [...above.text, ...part.rows.slice(n)];
    const ys = [...above.ys, ...part.ys.slice(n)];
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
      if (part.page === last.lastPage) {
        last.pages.at(-1)!.push(...body);
        last.ys.at(-1)!.push(...ys);
      } else {
        last.pages.push(body);
        last.ys.push(ys);
      }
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
        ys: [ys],
        lastPage: part.page,
      });
  }
  for (const block of blocks) {
    const body = block.pages.flat();
    // A column of a few words and one amount, or of whole numbers, holds
    // amounts if its heading says so.
    block.kinds = kindsOf(body).map((kind, c) =>
      kind === "text" &&
      roleOf(block.heading?.[c] ?? "") &&
      isAmounts(body.map((row) => row[c] ?? "").filter(holds))
        ? "amount"
        : kind,
    );
  }
  return blocks;
}

// ───────────────────────────────── payments ─────────────────────────────────

/**
 * Which rows of a page are lines of one payment, by the space between them:
 * `true` where a row follows the one above it more closely than two payments
 * follow each other. Null when every line stands equally far from the next, or
 * when that would put two amounts in one payment.
 */
function closeRows(
  shape: readonly string[],
  ys: readonly (readonly number[])[],
): boolean[][] | null {
  if (shape.some((s, p) => s.length !== ys[p]!.length)) return null;
  const gaps = ys.map((page) => page.map((y, i) => (i ? page[i - 1]! - y : 0)));
  const between = (of: RegExp) =>
    gaps.flatMap((page, p) =>
      page.filter((_, i) => i > 0 && of.test(shape[p]!.slice(i - 1, i + 1))),
    );
  // Two amounts one under the other are two payments; with none such in the
  // document, the closest lines are of one payment and the others tell.
  const apart = between(/[PA]{2}/);
  const beside = between(/T/);
  if (beside.length === 0) return null;
  const least = beside.reduce((a, b) => Math.min(a, b));
  const limit =
    apart.length > 0
      ? 0.9 * apart.reduce((a, b) => Math.min(a, b))
      : 1.1 * least;
  if (least >= limit || !gaps.flat().some((gap) => gap > limit)) return null;
  const close = gaps.map((page) => page.map((gap, i) => i > 0 && gap < limit));
  const single = shape.every((s, p) => {
    let amounts = 0;
    let dates = 0;
    return [...s].every((letter, i) => {
      if (!close[p]![i]) amounts = dates = 0;
      if (/[PA]/.test(letter)) amounts++;
      if (/[PD]/.test(letter)) dates++;
      return amounts < 2 && dates < 2;
    });
  });
  return single ? close : null;
}

/**
 * Join the lines of one payment. Where the page sets two payments further
 * apart than the lines of one ({@link closeRows}), that settles it, and lines
 * above the amounts belong to them as much as those below. Otherwise a line of text alone (no date, no amount)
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
  // "02.01." over "2026" is one date. Under a date with its year, "2026" is a
  // word of the line it stands in.
  const words = kinds.indexOf("text");
  const worded = (a: readonly string[], b: readonly string[]) =>
    b.map((cell, c) => {
      const twice = (k: number) =>
        kinds[k] === "date" &&
        YEAR.test(b[k] ?? "") &&
        /(?:19|20)\d{2}/.test(a[k] ?? "");
      if (words >= 0 && twice(c)) return "";
      const years = b.filter((_, k) => c === words && twice(k));
      return [...years, cell].filter(Boolean).join(" ");
    });
  const join = (a: readonly string[], below: readonly string[]) => {
    const b = worded(a, below);
    return mergeCells(a, b).map((cell, c) =>
      kinds[c] === "date" &&
      YEAR.test(b[c] ?? "") &&
      /\d[./-]$/.test(a[c] ?? "")
        ? `${a[c]}${b[c]}`
        : cell,
    );
  };
  // A value date that wraps ("01 JAN" over "2026") begins no payment.
  const dates = kinds.indexOf("date");
  const type = (row: readonly string[]) =>
    (holds(row[dates] ?? "") && !YEAR.test(row[dates]!) ? "D" : "") +
      (has(row, "amount") ? "A" : "") || "T";
  // One letter a row: P a whole payment, D a date with no amount, A an amount
  // with no date, T text alone.
  const shape = block.pages.map((rows) =>
    rows.map((row) => type(row).replace("DA", "P")).join(""),
  );
  const close = closeRows(shape, block.ys);
  if (close)
    return block.pages.flatMap((rows, p) => {
      const out: string[][] = [];
      const alone = (row: readonly string[]) =>
        row.some(
          (c, k) =>
            kinds[k] === "text" && (BALANCE_LINE.test(c) || PAGE_TURN.test(c)),
        );
      rows.forEach((row, i) => {
        if (close[p]![i] && !alone(row) && !alone(rows[i - 1]!))
          out.push(join(out.pop()!, row));
        else out.push(row);
      });
      return out;
    });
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
          out.push(rows.slice(i, ++to).reduce(join));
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
      } else if (open) out.push(join(out.pop()!, row));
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
  /** A payment printed without its date. */
  undated: boolean;
  /** It reads as a sum of other rows: it moves the balance only if that shows. */
  total: boolean;
}

/** Whether a row prints what the payments above it add up to. */
const isSumOf = (
  sums: { out: number; plus: number },
  out: Move,
  plus: Move,
): boolean =>
  (out !== null || plus !== null) &&
  (out === null || Math.abs(Number(out)) === Math.abs(sums.out)) &&
  (plus === null || plus === sums.plus);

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
      totals.push({ at, flow });
      if (typeof balance !== "number") continue;
      // It moves the balance alone, or with the totals waiting above it.
      const moving = [[totals.at(-1)!], totals].find(
        (some) =>
          known &&
          previous !== null &&
          previous + moved + some.reduce((sum, t) => sum + t.flow, 0) ===
            balance,
      );
      if (moving) {
        checked += rows + moving.length;
        paid.push(...moving.map((t) => t.at));
        settle(balance);
      } else totals.pop();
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
  const outs = steps.flatMap(({ out, total }) =>
    out && out !== "unread" && !total ? [out] : [],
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
  return sheetOf(statementGrid(pages, byBalance));
}

/**
 * A page that lacks a column and has no heading can leave open whether its
 * amounts are money out or money in. Its balances settle it: one reading adds
 * them up and no other does. Anything less, and nobody has shown it.
 */
const byBalance: Choose = (shown, choices) => {
  const follow = (pages: readonly GridPage[]) =>
    sheetOf(pages.map((page, i) => ({ ...page, pageNumber: i + 1 })))?.found;
  const without = follow(shown);
  const right = choices.flatMap((choice, i) => {
    const found = follow([...shown, choice]);
    return found &&
      found.balanceWrong === (without?.balanceWrong ?? 0) &&
      found.balanceChecked > (without?.balanceChecked ?? 0)
      ? [i]
      : [];
  });
  return right.length === 1 ? right[0]! : -1;
};

function sheetOf(pages: readonly GridPage[]): StatementSheet | null {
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
    // A column that says "Dr" or "Cr" beside each amount: the amounts stay as
    // printed, and the balance is followed by their sides.
    const marks = kinds.findIndex((kind, c) => {
      const cells = body.map((row) => row[c]).filter(filled);
      return (
        kind === "text" &&
        cells.length > 1 &&
        cells.every((cell) => OUT_MARK.test(cell!) || IN_MARK.test(cell!)) &&
        cells.some((cell) => !NIL.test(cell!) && cell !== "+")
      );
    });
    const steps: Step[] = [];
    /** What the payments so far add up to: a sum of them is no payment. */
    let sums = { out: 0, plus: 0, rows: 0 };
    /** Undated lines that begin with "Total" and are no sum of these. */
    let named = 0;
    for (const row of body) {
      const cells = row.map((text, c): ReadCell => {
        const number =
          kinds[c] === "date"
            ? readDate(text, evidence)
            : kinds[c] === "amount"
              ? readAmount(
                  text,
                  evidence,
                  sided[c]! || (roles[c] === "balance" && OVERDRAWN.test(text)),
                )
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
      const plus =
        into === "unread" || amount === "unread"
          ? "unread"
          : into === null && amount === null
            ? null
            : (into ?? 0) + (amount ?? 0);
      const adds = !dated && sums.rows > 1 && isSumOf(sums, out, plus);
      const total = adds || (dated ? BARE_TOTAL : TOTAL_LINE).test(label);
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
      if (total && moved && !adds && !BARE_TOTAL.test(label)) named++;
      if (adds) sums = { out: 0, plus: 0, rows: 0 };
      else if (moved && !total && !isBalance)
        sums = {
          out: sums.out + (Number(out) || 0),
          plus: sums.plus + (Number(plus) || 0),
          rows: sums.rows + 1,
        };
      const mark = marks < 0 ? "" : (row[marks] ?? "");
      const side = OUT_MARK.test(mark) ? -1 : IN_MARK.test(mark) ? 1 : null;
      steps.push({
        at: rows.length,
        out: fused ? "unread" : out,
        plus: isBalance
          ? null
          : marks < 0 || typeof plus !== "number"
            ? plus
            : side === null || plus < 0
              ? "unread"
              : side * plus,
        balance: at("balance"),
        undated: !dated && moved && !total && !isBalance,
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
      (marks >= 0 ||
        rows
          .slice(-body.length)
          .some((row) => row[amountAt]?.number?.value.startsWith("-")));
    if (!oneOf("balance") || !(signed || (oneOf("in") && oneOf("out")))) {
      // Nothing to follow: in a list that prints a date once for several
      // payments, "TOTAL ENERGIES" with no date is one more of them.
      if (steps.some((step) => step.undated)) payments += named;
      continue;
    }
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
