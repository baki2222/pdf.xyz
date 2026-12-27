import { describe, expect, it } from "vitest";
import { markWords, pairChangedLines, tokenize } from "./words";

/**
 * A number is one word (2026-12-28). Until then "36,000" to "42,000" was
 * marked as "36" to "42" in front of an unchanged ",000", and in a line from
 * the right the mark cut the number where a reader must not see a cut.
 */

/** Each text, and the pieces of it that are one word because of a digit. */
const NUMBERS: [string, string[]][] = [
  ["rent 36,000 USD", ["36,000"]],
  ["from 15/01/2027 on", ["15/01/2027"]],
  ["on 2027-01-15, at noon", ["2027-01-15"]],
  ["at 10:30.", ["10:30"]],
  ["10% off", ["10%"]],
  ["owed -1,250.00 now", ["-1,250.00"]],
  ["owed (-5)", ["-5"]],
  ["$500, -$500, $-500 and 500$", ["$500", "-$500", "$-500", "500$"]],
  ["\u20aa36,000", ["\u20aa36,000"]],
  ["1\u2019250.50 CHF", ["1\u2019250.50"]],
  // Arabic digits with their own separators and percent sign.
  [
    "\u0663\u0666\u066c\u0660\u0660\u0660 \u0648 \u0661\u0665\u066a",
    ["\u0663\u0666\u066c\u0660\u0660\u0660", "\u0661\u0665\u066a"],
  ],
  // What ends a sentence, or stands apart, is not the number's.
  ["pay 100, then 200.", ["100", "200"]],
  ["10 % of 5 - 7", ["10", "5", "7"]],
  // A hyphen after a letter is no sign, and a word keeps its letters.
  ["COVID-19 on A4, the 10th, 1,234kg", ["19", "A4", "10th", "1,234kg"]],
  ["+966 11 234", ["+966", "11", "234"]],
];

describe("a number is one word", () => {
  it.each(NUMBERS)("%s", (text, want) => {
    const got = tokenize(text);
    expect(got.join("")).toBe(text);
    expect(got.filter((t) => /\p{Nd}/u.test(t))).toEqual(want);
  });

  it("the mark is on the whole number, in every direction of writing", () => {
    const marked = (l: string, r: string) =>
      markWords([[0, 0]], [l], [r])
        .pairs[0]!.tokens!.filter((t) => t.k !== "same")
        .map((t) => t.text);
    expect(marked("Rent 36,000 USD", "Rent 42,000 USD")).toEqual([
      "36,000",
      "42,000",
    ]);
    expect(marked("הנחה של 10% מהסכום", "הנחה של 15% מהסכום")).toEqual([
      "10%",
      "15%",
    ]);
    expect(marked("الرصيد -1,250.00 ريال", "الرصيد -1,450.00 ريال")).toEqual([
      "-1,250.00",
      "-1,450.00",
    ]);
  });

  it("which lines are versions of each other is as it was", () => {
    // Two numbers of three words changed: as whole numbers the two lines
    // share one word of three, and would be two unrelated lines.
    const ops = [
      { k: "removed", a: 0 },
      { k: "added", b: 0 },
    ] as const;
    expect(
      pairChangedLines(
        ops,
        ["Due 15/01/2027 1,000.00"],
        ["Due 15/02/2027 1,200.00"],
      ),
    ).toEqual([[0, 0]]);
  });

  it("a long run of digits and signs is read in one pass", () => {
    const steps = (n: number) => tokenize("1,".repeat(n)).length;
    // The last separator is no part of the number, however long that is.
    expect(steps(10)).toBe(2);
    expect(steps(50_000)).toBe(2);
  });
});
