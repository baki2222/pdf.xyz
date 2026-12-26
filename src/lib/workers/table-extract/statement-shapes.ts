/**
 * What an amount, a date and an empty cell look like on a bank statement.
 * Shared by the reading of the page (`./statement-grid`) and of the cells
 * (`./statement`), so the two cannot disagree on what an amount is.
 */

export const SYMBOL = "[$£€¥₹৳]";
const SPACES = /[\u00A0\u202F\u2009]/g;
/** A mark after an amount that says which side it is on. */
const SIDE = /^(.*\d)(\s?)(CR|DR|Cr|Dr|cr|dr|OD|O\/D|C|D|H|S)\.?$/;
/** A plus after an amount: `1.950,00+`. It changes nothing. */
const PLUS = /^(.*\d)\s?\+$/;
/** Two decimals after a comma can be nothing but cents: `1.234,56`, `19,99`. */
export const COMMA_CENTS =
  /^(?:\d{1,3}(?:([.'’ ])\d{3})(?:\1\d{3})*|\d+),\d{2}$/;
export const POINT_CENTS =
  /^(?:\d{1,3}(?:[,'’ ]\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d+)\.\d{2}$/;
const WHOLE = /^(?:\d{1,3}(?:[.,'’ ]\d{3})+|\d+)(?:\.\d+)?$/;

/** An amount's marks taken off: what is left, and what each mark was. */
export interface Bare {
  digits: string;
  /** The same text with only its side mark (`Cr`) removed. */
  unsided: string;
  side: string;
}

export function bareAmount(cell: string): Bare | null {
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
export function looksLikeAmount(cell: string): boolean {
  const bare = bareAmount(cell);
  return (
    !!bare &&
    (COMMA_CENTS.test(bare.digits) ||
      POINT_CENTS.test(bare.digits) ||
      /^\d{1,3}(?:[.,]\d{3})+$/.test(bare.digits))
  );
}

/**
 * One figure and at most a few signs around it that are not part of an amount
 * as this module reads it: "204.1", "287.23*", "Rs.204.13", "204.13 GBP".
 * `after` counts the signs behind it. A code ("ABC-12", "A/C 1234") is none,
 * nor is a word with a whole number ("REF 4455").
 */
export function figureIn(
  cell: string,
): { cents: boolean; after: number } | null {
  const text = cell.replace(SPACES, " ").trim();
  const m = /^([^\d/]{0,5})(\d(?:[\d.,'’ ]*\d)?)([^\d%]{0,5})$/.exec(text);
  if (!m) return null;
  const [, before, figure, after] = m as unknown as string[];
  const cents = /[.,]\d{1,3}$/.test(figure!);
  if (!cents && /\p{L}/u.test(before! + after!)) return null;
  return { cents, after: after!.trim().length };
}

/** The year of a date, printed under it. */
export const YEAR = /^(?:19|20)\d{2}$/;

const MONTH = "(?:jan|feb|m[aä]r|apr|ma[iy]|jun|jul|aug|sep|o[ck]t|nov|de[cz])";
const DATE_SHAPES = [
  /^\d{1,2}([/-])\d{1,2}(?:\1(?:\d{2}|\d{4}))?$/,
  /^\d{1,2}\.\d{1,2}\.(?:\d{2}|\d{4})?$/,
  /^\d{4}([-/.])\d{2}\1\d{2}$/,
  new RegExp(`^\\d{1,2}[ ./-]?${MONTH}\\p{L}*\\.?(?:[ ./-]?\\d{2,4})?$`, "iu"),
  new RegExp(`^${MONTH}\\p{L}*\\.? \\d{1,2}(?:,? \\d{4})?$`, "iu"),
];
export const looksLikeDate = (cell: string) => {
  const text = cell.replace(SPACES, " ").trim();
  return DATE_SHAPES.some((shape) => shape.test(text));
};

/** A dash printed where an amount would stand: nothing moved. */
export const NIL = /^[-–—−]+$/;

/**
 * A balance the bank prints among the payments, by the phrases banks use.
 * "NEW BALANCE LEEDS" is a shop and "Balance transfer" a payment.
 */
export const BALANCE_LINE = new RegExp(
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
export const TOTAL_LINE =
  /^(?:sub)?tota(?:ls?|le|al|ux)\b|turnover|^sum(?:me|a)\b/i;
