/**
 * Number styles for Add Page Numbers, in a module of their own so the tool
 * page's facts can name them without importing the stamping engine.
 */

/**
 * How a number is written (audit page-numbers#1, 2026-11-29): figures, Roman
 * numerals or letters, each in lower or upper case. The labels are the
 * runner's buttons, so the tool page can name them from this list. `spoken`
 * goes before each label for a screen reader, which says "i, ii, iii" and
 * "I, II, III" the same (review of lane w2, 2026-11-29).
 */
export const NUMERALS = [
  { value: "arabic", label: "1, 2, 3", spoken: "Numbers" },
  { value: "roman", label: "i, ii, iii", spoken: "Lowercase Roman" },
  { value: "roman-upper", label: "I, II, III", spoken: "Uppercase Roman" },
  { value: "alpha", label: "a, b, c", spoken: "Lowercase letters" },
  { value: "alpha-upper", label: "A, B, C", spoken: "Uppercase letters" },
] as const;
export type Numeral = (typeof NUMERALS)[number]["value"];

/** The largest number each style can write: Roman stops at MMMCMXCIX. */
export const NUMERAL_MAX: Record<Numeral, number> = {
  arabic: Number.MAX_SAFE_INTEGER,
  roman: 3999,
  "roman-upper": 3999,
  // a..z, aa..zz, aaa..zzz: past three letters a label stops being readable.
  alpha: 78,
  "alpha-upper": 78,
};

const ROMAN: [number, string][] = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

/**
 * `n` written in `numeral`. Roman and letters have no zero or negatives and a
 * ceiling ({@link NUMERAL_MAX}); outside it the figure is written instead, and
 * `pageNumberPlanProblem` refuses the run before that could be drawn.
 */
export function formatNumeral(n: number, numeral: Numeral = "arabic"): string {
  if (numeral === "arabic" || n < 1 || n > NUMERAL_MAX[numeral])
    return String(n);
  let out = "";
  if (numeral === "roman" || numeral === "roman-upper") {
    let rest = n;
    for (const [value, letters] of ROMAN) {
      while (rest >= value) {
        out += letters;
        rest -= value;
      }
    }
  } else {
    const letter = String.fromCharCode(97 + ((n - 1) % 26));
    out = letter.repeat(Math.floor((n - 1) / 26) + 1);
  }
  return numeral.endsWith("-upper") ? out.toUpperCase() : out;
}

/** The refusal for a padded width with a numeral style. */
export const NUMERAL_NO_PADDING =
  "Zero padding like {n:6} works only with 1, 2, 3 numbers. Use {n} with Roman numerals or letters.";

/**
 * Why `n` cannot be written in `numeral`, or null. `label` is the style as
 * its button names it.
 */
export function numeralRangeProblem(
  n: number,
  numeral: Numeral,
): string | null {
  if (numeral === "arabic") return null;
  const label = NUMERALS.find((s) => s.value === numeral)!.label;
  if (n < 1)
    return `The ${label} style has no zero or negative numbers. Set First number to 1 or more.`;
  if (n > NUMERAL_MAX[numeral])
    return `The ${label} style stops at ${NUMERAL_MAX[numeral]}, and this run would need ${n}. Pick 1, 2, 3 or a lower First number.`;
  return null;
}
