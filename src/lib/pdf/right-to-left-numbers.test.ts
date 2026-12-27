// @vitest-environment node
// @native-canvas
import { describe, expect, it } from "vitest";
import { kindOf } from "@/lib/workers/pdf-text/reading-letters";
import {
  linesFromRight,
  rightToLeftPdf,
  tableFromRight,
  type RightCell,
} from "@/tests/right-to-left-page";
import { readCell, type Drawn, type Side } from "./right-to-left-cell";
import { extractPdfText, type PdfTextReader } from "./text";

/**
 * Numbers at the two ends of a line that reads from the right (2026-12-28).
 * A browser draws a number by what stands before it: "2027-01-15" at the start
 * of an Arabic paragraph runs from left to right, and after an Arabic word its
 * parts run from the right. Compare PDF showed the first as "15-01-2027", a
 * phone number with its groups turned round, and "-500" at the end of a line
 * with its minus at the other side. `drawn` is what Chrome's page shows, from
 * left to right.
 */
const letters = (drawn: string): Drawn[] =>
  [...drawn].map((text, i) => ({
    text,
    kind: kindOf(text),
    x0: i,
    x1: i + 1,
    item: 0,
    nth: 0,
  }));
const read = (drawn: string, side: Partial<Side>) =>
  readCell(
    letters(drawn),
    { fromRight: true, arabic: false, starts: true, wraps: false, ...side },
    true,
  )
    .map((l) => l.text)
    .join("");
const back = (word: string) => [...word].reverse().join("");
const [AR, HE] = ["العقد", "החוזה"];

describe("a number at the start of an Arabic paragraph is as it is drawn", () => {
  it.each([
    ["2027-01-15", "2027-01-15"],
    ["0501-234-567", "0501-234-567"],
    ["5-7", "5-7"],
    ["۰۲۱-۸۸۷", "۰۲۱-۸۸۷"],
    ["€1.234,56", "€1.234,56"],
    ["1.234,56€", "1.234,56€"],
    ["#45", "#45"],
    ["±5", "±5"],
    // A sign with a digit on one side only stands at its right.
    ["$500-", "-$500"],
    ["500-", "-500"],
    // As before: these have one order only.
    ["15/01/2027", "15/01/2027"],
    ["10%", "10%"],
    ["AB-1200", "AB-1200"],
  ])("%s", (drawn, typed) => {
    expect(read(`${back(AR)} ${drawn}`, { arabic: true })).toBe(
      `${typed} ${AR}`,
    );
  });

  it("and where the paragraph goes on from the line above, its parts run from the right", () => {
    const side = { arabic: true, starts: false };
    expect(read(`${back(AR)} 15-01-2027`, side)).toBe(`2027-01-15 ${AR}`);
    // Digits that are written in Arabic run so at the start as well.
    expect(read(`${back(AR)} ٧-٥`, { arabic: true })).toBe(`٥-٧ ${AR}`);
  });

  it("and after an Arabic word its parts run from the right", () => {
    expect(read(`15-01-2027 ${back(AR)}`, { arabic: true })).toBe(
      `${AR} 2027-01-15`,
    );
  });
});

describe("the sign of a number at the end of a line", () => {
  it.each([
    [AR, "500-", "-500"],
    [AR, "1,250.00-", "-1,250.00"],
    [AR, "500+", "+500"],
    [HE, "500-", "-500"],
    [HE, "2.5%-", "-2.5%"],
    // Typed after its number, it is drawn at the left of it.
    [HE, "-500", "500-"],
    // The hyphen of a name goes with the name, as before.
    [HE, "INV-", "INV-"],
  ])("%s %s", (word, drawn, typed) => {
    expect(read(`${drawn} ${back(word)}`, { arabic: word === AR })).toBe(
      `${word} ${typed}`,
    );
  });

  it("a Hebrew line that broke at the hyphen of a phone number keeps it", () => {
    expect(read(`03- ${back(HE)}`, { wraps: true })).toBe(`${HE} 03-`);
  });
});

describe("a sign that goes with its number in Hebrew", () => {
  it.each([
    ["#45", "#45"],
    ["±5", "±5"],
  ])("%s", (drawn, typed) => {
    expect(read(`${drawn} ${back(HE)}`, {})).toBe(`${HE} ${typed}`);
    expect(read(`${back(HE)} ${drawn} ${back(HE)}`, {})).toBe(
      `${HE} ${typed} ${HE}`,
    );
  });
});

describe("where a paragraph starts and a line wraps is read from the page", () => {
  const legacy = (() =>
    import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfTextReader;
  const textOf = async (cells: RightCell[]) => {
    const pdf = await rightToLeftPdf([cells], "words");
    return (await extractPdfText(pdf, legacy)).text
      .split("\n")
      .map((l) => l.trim());
  };
  const linesOf = (typed: string[]) =>
    textOf(linesFromRight(typed, { step: 14 }));
  const LONG =
    "يلتزم الطرف الأول بأن يدفع للطرف الثاني مبلغا قدره ألف ريال سعودي في موعد أقصاه";

  it("a short line above, or none: the number starts its own paragraph", async () => {
    // Drawn as one run, from left to right.
    const typed = ["2027-01-15 موعد", "2028-02-16 موعد", LONG];
    expect(await linesOf(typed)).toEqual(typed);
  });

  it("lines of a few words: the longest of them is no full line", async () => {
    const typed = ["سداد المبلغ كاملا دون خصم", "2027-01-15 موعد"];
    expect(await linesOf(typed)).toEqual(typed);
  });

  it("a long line above that had room for the number: it starts a paragraph", async () => {
    const typed = [LONG, LONG.slice(0, 44), "2027-01-15 موعد"];
    expect(await linesOf(typed)).toEqual(typed);
  });

  it("a row of a table: only its first cell starts a line", async () => {
    // What a reader sees of the second is drawn after an Arabic word again,
    // and its parts run from the right there.
    expect(
      await textOf(
        tableFromRight([
          ["2027-01-15 موعد", "15-01-2027 دفعة"],
          ["2028-02-16 موعد", "16-02-2028 دفعة"],
        ]),
      ),
    ).toEqual([
      "2027-01-15 موعد 2027-01-15 دفعة",
      "2028-02-16 موعد 2028-02-16 دفعة",
    ]);
  });

  it("a Hebrew line that is full and ends in a hyphen goes on below", async () => {
    const words = "אפשר לפנות אל המשרד הראשי של החברה בכל יום בטלפון";
    const [line, below] = linesFromRight([words, "5551234 בלבד"], { step: 14 });
    // Beside the last word, drawn as a browser draws a number cut there.
    const cut = { text: "03-", right: 187, y: line!.y, fromLeft: true };
    expect((await textOf([line!, cut, below!]))[0]).toBe(`${words} 03-`);
    // Where a longer line shows that the next word had room, it is a sign.
    const [longer] = linesFromRight([`${words} ${words.slice(0, 20)}`], {
      y: line!.y + 14,
    });
    expect(
      (await textOf([longer!, line!, cut, { ...below!, text: "או" }]))[1],
    ).toBe(`${words} -03`);
  });

  it("a full line above: the number goes on from it", async () => {
    expect((await linesOf([LONG, "15-01-2027 موعد"]))[1]).toBe(
      "2027-01-15 موعد",
    );
  });
});
