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
 * ways"), which `05-Jan-2026` cannot be. bank-statement-guide.test.ts holds
 * every example named here to the downloaded workbook, and holds a corpus of
 * statement shapes to these names.
 */
import { XLSX_TEXT_EXAMPLE } from "@/lib/jobs/pdf-office-export";

/** Written after an amount: a credit or debit balance. */
export const STATEMENT_TEXT_SUFFIXES = ["Cr", "Dr"] as const;
/** Written before an amount: a currency code. */
export const STATEMENT_TEXT_CODES = ["BDT", "Tk"] as const;
/** Dates the writer keeps as text. */
export const STATEMENT_TEXT_DATES = [
  "05-Jan-2026",
  "05-01-2026",
  "05.01.2026",
  XLSX_TEXT_EXAMPLE,
] as const;

const or = (items: readonly string[]) =>
  new Intl.ListFormat("en", { type: "disjunction" }).format(items);

/** The sentence (no final full stop), used by the section and the FAQ. */
export const STATEMENT_TEXT_CELLS = `An amount with ${or(STATEMENT_TEXT_SUFFIXES)} after it, or with a code such as ${or(STATEMENT_TEXT_CODES)} before it, stays text, and so does a date written as ${or(STATEMENT_TEXT_DATES)}`;
