/**
 * The values the PDF to Excel and Extract Tables pages, and their guides,
 * name when they say what becomes a number or a date in the workbook — each
 * one RUN through the writer by `worker-tool-answers.test.ts`, so a sentence
 * naming it cannot outlive the rule.
 *
 * A leaf, imported by tool pages and guides only (server-rendered). Added
 * 2026-11-08 (audit pdf-to-excel#4), when the writer
 * (`workers/ooxml/sheet-cells.ts`) began accepting lakh grouping,
 * accounting negatives and unambiguous dates. The older examples stay in
 * `./pdf-office-export`, which client code imports through `tool-facts.ts`.
 *
 * {@link SHEET_DATE_RULE} is the ONE sentence that says which dates become
 * real dates. Until 2026-12-23 each page wrote its own, "a date that cannot
 * be read two ways becomes a real date", while the writer left
 * `05-Jan-2026`, `05 JAN 2026` and `Jan 05, 2026` as text. The writer now
 * reads those, and the pages name the spellings instead of a property.
 * `bank-statement-guide.test.ts` holds the sentence to the workbook over a
 * generated corpus of spellings.
 */

/** An amount in Indian lakh grouping, stored as 125000.00. */
export const SHEET_LAKH_EXAMPLE = "₹1,25,000.00";

/** Accounting negatives: a bracketed amount and a trailing minus. */
export const SHEET_NEGATIVE_EXAMPLES = ["(1,250.00)", "1,250.00-"] as const;

/** One date of each shape stored as a real date, and shown as printed. */
export const SHEET_DATE_EXAMPLES = [
  "2026-01-05",
  "2026/01/05",
  "05-Jan-2026",
  "05/Jan/2026",
  "12 March 2024",
  "Jan 05, 2026",
] as const;

/** A month in capitals is a date too; Excel has no capitals to show it in. */
export const SHEET_CAPITALS_DATE = {
  printed: "05 JAN 2026",
  shown: "05 Jan 2026",
} as const;

const [ISO, YEAR_SLASH, ...NAMED] = SHEET_DATE_EXAMPLES;

/** Which dates become real dates: the rule, in words, with no full stop. */
export const SHEET_DATE_RULE = `A date becomes a real date only when it is written in figures with the year first, like ${ISO} or ${YEAR_SLASH}, or with the month's English name and a four-digit year, like ${new Intl.ListFormat("en", { type: "disjunction" }).format(NAMED)}`;

/** A bare bracketed whole number: a note mark, so it stays text. */
export const SHEET_NOTE_MARK_EXAMPLE = "(3)";

/** Amounts in Arabic and in Persian digits, stored as 1500 and 980.75. */
export const SHEET_NATIVE_DIGIT_EXAMPLES = ["١٬٥٠٠", "۹۸۰٫۷۵"] as const;

/** Which amounts in those digits become numbers, and what does not. */
export const SHEET_NATIVE_DIGIT_RULE = `An amount in Arabic or Persian digits, such as ${SHEET_NATIVE_DIGIT_EXAMPLES.join(" or ")}, is a number too, and Excel shows it in those digits; a date in them stays text`;
