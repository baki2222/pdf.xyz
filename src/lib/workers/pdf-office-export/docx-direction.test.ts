/** Which way the text of a Word file runs (2026-12-27). */
import { describe, expect, it, vi } from "vitest";
import {
  alignIn,
  arabicLanguage,
  type PageReading,
  runsBySide,
  startsAtRight,
} from "./docx-direction";

const RIGHT: PageReading = { fromRight: true };
const LEFT: PageReading = { fromRight: false };

/** The runs of `text`: those from the right in ‹ ›. */
const marked = (text: string, fromRight = true, page: PageReading = RIGHT) =>
  runsBySide([{ text, style: null }], fromRight, page)
    .map((r) => (r.fromRight ? `‹${r.text}›` : r.text))
    .join("");

describe("arabicLanguage", () => {
  it.each([
    ["جائیداد کی حفاظت کرے گا", "ur-PK"],
    ["شرکت مبلغ را می‌پردازد", "fa-IR"],
    ["توافق الشركة على إعادته", "ar-SA"],
    // Kurdish has letters of Persian, and its own.
    ["کۆمپانیا ڕازی پارە", undefined],
    // Some fonts name the Persian yeh in Arabic text.
    ["علی", undefined],
    ["שלום", undefined],
    ["Hello", undefined],
  ])("%s", (text, language) => {
    expect(arabicLanguage(text)).toBe(language);
  });
});

describe("startsAtRight", () => {
  it("goes by the words, and by the page where they say nothing", () => {
    expect(startsAtRight("العميل Smart City", LEFT)).toBe(false);
    expect(startsAtRight("مشروع Smart في الرياض", LEFT)).toBe(true);
    expect(startsAtRight("1,250.00", RIGHT)).toBe(true);
    expect(startsAtRight("1,250.00", LEFT)).toBe(false);
    expect(startsAtRight("", RIGHT)).toBe(true);
    expect(startsAtRight("بند Item", RIGHT)).toBe(true);
    expect(startsAtRight("بند Item", LEFT)).toBe(false);
  });
});

describe("runsBySide", () => {
  it("leaves a number with a slash out, and has its neighbours in", () => {
    expect(marked("قبل 15/01/2027، ثم 20")).toBe("‹قبل ›15/01/2027‹، ثم 20›");
    expect(marked("قبل ١٥/٠١/٢٠٢٧ ثم")).toBe("‹قبل ›١٥/٠١/٢٠٢٧‹ ثم›");
  });

  it("leaves a Latin phrase out, without the sign after it", () => {
    expect(marked("مشروع Smart City 2030، سيستمر 5-7 سنوات")).toBe(
      "‹مشروع ›Smart City 2030‹، سيستمر 5-7 سنوات›",
    );
    expect(marked("مبلغ (USD 500) فقط")).toBe("‹مبلغ (›USD 500‹) فقط›");
    expect(marked("شركة ABC (UK) فقط")).toBe("‹شركة ›ABC (UK)‹ فقط›");
    expect(marked("موقع www.example.com.")).toBe("‹موقع ›www.example.com‹.›");
  });

  it("has a phrase whole that starts with a number and its letter", () => {
    expect(marked("شبكة 5G Network هنا")).toBe("‹شبكة ›5G Network‹ هنا›");
  });

  it("gives a run the language of its own letters, before its paragraph's", () => {
    const runs = ["العقد ", "חוזה", " 5"].map((text) => ({
      text,
      style: { bold: text === "חוזה" } as never,
    }));
    const page: PageReading = { fromRight: true, arabic: "ar-SA" };
    expect(runsBySide(runs, true, page).map((r) => r.language)).toEqual([
      "ar-SA",
      "he-IL",
      "ar-SA",
    ]);
  });

  it("in an English line has only the words from the right in, not their brackets", () => {
    expect(marked("The tenant (عقد إيجار) pays 5", false, LEFT)).toBe(
      "The tenant (‹عقد إيجار›) pays 5",
    );
    expect(marked("Due عقد 1/2/2027 عقد now", false, LEFT)).toBe(
      "Due ‹عقد ›1/2/2027‹ عقد› now",
    );
  });

  it("looks a paragraph of many runs over once, not for each run", () => {
    const read = (runs: number) => {
      const all = Array.from({ length: runs }, (_, i) => ({
        text: i % 2 ? "-" : "1",
        style: null,
        way: i % 2 ? ("right" as const) : ("left" as const),
      }));
      let letters = 0;
      const { test } = RegExp.prototype;
      const spy = vi
        .spyOn(RegExp.prototype, "test")
        .mockImplementation(function (this: RegExp, text: string) {
          letters += text.length;
          return test.call(this, text);
        });
      const out = runsBySide(
        [...all, { text: " שלום", style: null }],
        true,
        RIGHT,
      );
      spy.mockRestore();
      // HEALTH: the runs of signs have the paragraph's language.
      expect(out[1]).toMatchObject({ text: "-", language: "he-IL" });
      return letters;
    };
    const small = read(200);
    expect(small).toBeGreaterThan(200);
    expect(read(2000)).toBeLessThan(12 * small);
  });

  it("keeps the text and each part's style, whatever the parts", () => {
    const text = "قبل 15/01/2027، ثم Smart City (2030) و INV-204.";
    const styles = [..."abcd"].map((family) => ({ family }) as never);
    for (let cut = 1; cut < 15; cut++) {
      const runs = styles.map((style, i) => ({
        text: text.slice(i * cut, i === 3 ? undefined : (i + 1) * cut),
        style,
      }));
      for (const fromRight of [true, false]) {
        const out = runsBySide(runs, fromRight, RIGHT);
        expect(out.length).toBeGreaterThanOrEqual(4);
        for (const { style, text: own } of runs)
          expect(
            out
              .filter((r) => r.style === style)
              .map((r) => r.text)
              .join(""),
          ).toBe(own);
        expect(out.map((r) => r.text).join("")).toBe(text);
      }
    }
  });

  it("names the language, for Word draws numbers by it", () => {
    const languages = (texts: string[], page: PageReading) =>
      runsBySide(
        texts.map((text) => ({ text, style: null })),
        true,
        page,
      ).map((r) => r.language);
    const urdu = { fromRight: true, arabic: "ur-PK" };
    expect(languages(["رقم ", "5-7"], urdu)).toEqual(["ur-PK", "ur-PK"]);
    expect(languages(["رقم ", "5-7"], RIGHT)).toEqual([undefined, undefined]);
    // Its own run or not, a Hebrew phone number is no Arabic one.
    expect(languages(["טלפון ", "03-1234567"], RIGHT)).toEqual([
      "he-IL",
      "he-IL",
    ]);
    // By itself in a cell it has no letters to go by, whatever the page.
    expect(languages(["5-7"], urdu)).toEqual(["x-none"]);
  });
});

describe("alignIn", () => {
  it("says the other side only where a paragraph runs against its table", () => {
    for (const side of [true, false])
      for (const align of [undefined, "right", "center", "both"] as const)
        expect(alignIn(align, side, side)).toBe(align);
    expect(alignIn(undefined, true, false)).toBe("right");
    expect(alignIn("right", true, false)).toBeUndefined();
    expect(alignIn("right", false, true)).toBeUndefined();
    expect(alignIn("center", true, false)).toBe("center");
  });
});
