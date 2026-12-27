import { describe, expect, it } from "vitest";
import { isMostlyFromTheRight, readsFromTheRight } from "../reflow-direction";
import { linesFromTheRight } from "./line-direction";

/** The side each line of Compare PDF's list and download starts from. */

const LINES = [
  "الأجرة السنوية 36,000 ريال",
  "البرنامج: Microsoft Word 2019 للمكتب",
  "Contact: السيد أحمد at the office",
  "דמי השכירות 36,000 שקלים",
  "The yearly rent is 36,000 USD",
  "اردو معاہدہ",
  "36,000",
  "15/01/2027 - 2028",
  "Word מסמך",
  "",
];

describe("the side a line starts from", () => {
  it("is what PDF to HTML and PDF to EPUB say of the same line", () => {
    for (const document of [
      ["عقد إيجار بين الطرفين في مدينة الرياض", ...LINES],
      [
        "An agreement between two parties in the city of London",
        "And more words that are English, for most of it",
        ...LINES,
      ],
    ]) {
      const from = isMostlyFromTheRight(document.join("\n"));
      const { mostly, starts } = linesFromTheRight(document);
      expect(mostly).toBe(from);
      expect(document.map(starts)).toEqual(
        document.map((line) => readsFromTheRight(line, from)),
      );
    }
  });

  it("a number alone has the side of its document", () => {
    expect(linesFromTheRight(["عقد", "36,000"]).starts("36,000")).toBe(true);
    expect(linesFromTheRight(["Rent", "36,000"]).starts("36,000")).toBe(false);
    // Health: an empty comparison has a side too.
    expect(linesFromTheRight([]).mostly).toBe(false);
  });
});
