/**
 * What the bank-statement guide says STAYS TEXT in tables.xlsx, as data, so
 * the sentence and the test that holds it read one source.
 *
 * Added 2026-12-06 (review of audit catalogue-missing-tools#11): the guide
 * first said "the amounts are stored as numbers" and answered "Will Excel
 * add up the amounts?" with a flat "Yes", true of its own fixture and false
 * of common statements. `parseSheetNumber` (the XLSX writer's reader of a
 * cell) keeps `89,310.25 Cr`, `1,250.00 DR`, `BDT 1,250.00`, `Tk 1,250.00`,
 * `05-Jan-2026`, `05-01-2026` and `05.01.2026` as text, so SUM skips them;
 * Cr/Dr balances and dd-Mon-yyyy dates are common on South Asian
 * statements. The guide also gave a wrong REASON ("since it can be read two
 * ways"), which `05-Jan-2026` cannot be.
 *
 * Rewritten 2026-12-06 (verify of the same lane): the second version still
 * said "a date printed as 05 Jan 2026 becomes a real date" and then LISTED
 * the shapes that stay text. The writer keeps many more as text than any
 * list named: `05 JAN 2026` (month names are matched case-sensitively, and
 * many banks print them in capitals), `Jan 05, 2026`, two-digit years,
 * `2026/01/05`, `1,250.00 BDT`, `Tk.1,250.00`, `1,250.00Cr`. So the copy now
 * states the RULE — which two date shapes become dates, and that any letter
 * beside an amount keeps it text — and names examples only as examples.
 * bank-statement-guide.test.ts holds the rule to the downloaded workbook
 * over a GENERATED corpus of date and amount spellings, both directions.
 */
import { XLSX_TEXT_EXAMPLE } from "@/lib/jobs/pdf-office-export";

/** Written after an amount: a credit or debit balance. */
export const STATEMENT_TEXT_SUFFIXES = ["Cr", "Dr"] as const;
/** Written before an amount: a currency code. */
export const STATEMENT_TEXT_CODES = ["BDT", "Tk"] as const;
/** The one numeric date shape that becomes a real date. */
export const STATEMENT_ISO_DATE = "2026-01-05";
/** Day, English month name (Jan or January), four-digit year: real dates. */
export const STATEMENT_NAMED_DATES = ["05 Jan 2026", "5 January 2026"] as const;
/** Examples of dates the writer keeps as text (the rule covers the rest). */
export const STATEMENT_TEXT_DATES = [
  "05 JAN 2026",
  "05-Jan-2026",
  "05/01/26",
  XLSX_TEXT_EXAMPLE,
] as const;

const list = (items: readonly string[], type: "conjunction" | "disjunction") =>
  new Intl.ListFormat("en", { type }).format(items);
const or = (items: readonly string[]) => list(items, "disjunction");

/** Which dates become real dates: the rule, in words. */
export const STATEMENT_DATE_RULE = `A date becomes a real date only when it is written like ${STATEMENT_ISO_DATE}, or as the day, the month's English name written as Jan or January, and a four-digit year, like ${or(STATEMENT_NAMED_DATES)}`;
/** Every other date stays text. */
export const STATEMENT_DATE_TEXT = `Any other date stays text, such as ${or(STATEMENT_TEXT_DATES)}`;
/** Any letter beside an amount keeps the cell text. */
export const STATEMENT_AMOUNT_TEXT = `An amount with letters next to it stays text too, such as ${or(STATEMENT_TEXT_SUFFIXES)} after it or a code such as ${or(STATEMENT_TEXT_CODES)} before it`;

/** The sentences (no final full stop), used by the section and the FAQ. */
export const STATEMENT_TEXT_CELLS = `${STATEMENT_DATE_RULE}. ${STATEMENT_DATE_TEXT}. ${STATEMENT_AMOUNT_TEXT}`;
