import { describe, expect, it } from "vitest";
import { placePage, type Change } from "./view-marks";
import { markWords } from "./words";

/**
 * Where a changed number is on a page that is read from the right
 * (2026-12-28). The items are as a browser drew them, from the left of the
 * page to the right, and the line is as it was typed; a sign can be far from
 * its number, and the groups of a date can be in another order.
 */

interface Case {
  drawn: string[];
  before: string;
  after: string;
  /** What is marked as changed, in the order it is drawn. */
  marked: string[];
}

const CASES: Record<string, Case> = {
  "a number that is one piece": {
    drawn: ["ريال", " ", "36,000", " ", "الأجرة السنوية"],
    before: "الأجرة السنوية 36,000 ريال",
    after: "الأجرة السنوية 42,000 ريال",
    marked: ["36,000"],
  },
  // Until numbers were one word this line was marked whole: the "02" of the
  // month is in "2027" as well.
  "a date whose month is in its year too": {
    drawn: ["15/02/2027", " ", "تبدأ من"],
    before: "تبدأ من 15/02/2027",
    after: "تبدأ من 15/01/2027",
    marked: ["15/02/2027"],
  },
  "a date with its groups in another order": {
    drawn: ["في الرياض", " ", "15-01-2027", " ", "تاريخ التوقيع"],
    before: "تاريخ التوقيع 2027-01-15 في الرياض",
    after: "تاريخ التوقيع 2027-03-15 في الرياض",
    marked: ["15-01-2027"],
  },
  "a date in another order beside a date that stays": {
    drawn: ["03-05-2026", " إلى ", "15-01-2027", " من"],
    before: "من 2027-01-15 إلى 2026-05-03",
    after: "من 2027-03-15 إلى 2026-05-03",
    marked: ["15-01-2027"],
  },
  "a percent sign on the far side of the words": {
    drawn: ["%", " من المبلغ", "10", " ", "نسبة الخصم"],
    before: "نسبة الخصم 10% من المبلغ",
    after: "نسبة الخصم 15% من المبلغ",
    marked: ["%", "10"],
  },
  "a minus sign that ends the words before it": {
    drawn: ["ريال", " ", "1,250.00", "الرصيد -"],
    before: "الرصيد -1,250.00 ريال",
    after: "الرصيد -1,450.00 ريال",
    marked: ["1,250.00", "-"],
  },
  // Until then the hyphens inside it, of which there are two, had the whole
  // line marked, "Phone" with it.
  "a phone number whose plus ends the words before it": {
    drawn: ["972-3-1234567", "טלפון: +"],
    before: "טלפון: +972-3-1234567",
    after: "טלפון: +972-3-1234599",
    marked: ["972-3-1234567", "+"],
  },
  "a number whose figures are in a longer one too": {
    drawn: ["15", " إلى ", "5", " من"],
    before: "من 5 إلى 15",
    after: "من 6 إلى 15",
    marked: ["5"],
  },
  // Two cells of a table touch where the page has no space between them.
  "a number that a date follows without a space": {
    drawn: ["15/02/2027", "15%", " ريال", "42,000", "المبلغ"],
    before: "المبلغ 42,000 ريال 15% 15/02/2027",
    after: "المبلغ 42,000 ريال 10% 15/02/2027",
    marked: ["15%"],
  },
  "a negative number beside a clause that ends like it": {
    drawn: ["5", "יתרה -", " ", "12-5", " ", "סעיף"],
    before: "סעיף 12-5 יתרה -5",
    after: "סעיף 12-5 יתרה -9",
    marked: ["5", "-"],
  },
  "a word that starts another one": {
    drawn: ["فيها", " ", "المبلغ", " ", "في"],
    before: "في المبلغ فيها",
    after: "من المبلغ فيها",
    marked: ["في"],
  },
  "a word that ends another one": {
    drawn: ["رأسمال", " ", "الشركة", " ", "مال"],
    before: "مال الشركة رأسمال",
    after: "ربح الشركة رأسمال",
    marked: ["مال"],
  },
  "a percent in brackets whose figures are in another one": {
    drawn: ["15%", " או ", "(5%)", " הנחה"],
    before: "הנחה (5%) או 15%",
    after: "הנחה (6%) או 15%",
    marked: ["5%"],
  },
  // Two numbers of the same figures: which of them changed is not guessed.
  "the same groups twice": {
    drawn: ["15-01", " إلى ", "15-01", " من"],
    before: "من 01-15 إلى 01-15",
    after: "من 01-15 إلى 02-15",
    marked: ["15-01 إلى 15-01 من"],
  },
};

describe("the changed number on the page", () => {
  it.each(Object.entries(CASES))("%s", (_, c) => {
    const { pairs } = markWords([[0, 0]], [c.before], [c.after]);
    const change = {
      hunk: 0,
      kind: "removed",
      line: { text: c.before, page: 1, occurrence: 0 },
      tokens: pairs[0]!.tokens,
    } as unknown as Change;
    const items = c.drawn.map((str) => ({ str }));
    const { lines, flagged } = placePage(items, [c.before], [change], false);
    expect(flagged).toEqual([]);
    const { segments } = lines[0]!;
    const read = (ranges: (typeof segments)[number]["ranges"]) =>
      ranges.map((r) => c.drawn[r.item]!.slice(r.start, r.end)).join("");
    expect(
      segments.filter((s) => s.kind !== "line").map((s) => read(s.ranges)),
    ).toEqual(c.marked);
    // Every sign of the line is in one segment, once.
    expect(segments.map((s) => read(s.ranges)).join("")).toBe(
      c.drawn.join("").trim(),
    );
  });
});
