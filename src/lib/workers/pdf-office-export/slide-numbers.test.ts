/**
 * Numbers in runs that PowerPoint draws as the page does. How it draws each
 * was read off PowerPoint 16 through a printed PDF (2026-12-28).
 */
import { describe, expect, it } from "vitest";
import { back, ELSEWHERE, keyOf, paint } from "@/tests/painted-lines";
import { rightToLeftLines } from "./right-to-left-lines";

const HEBREW = paint(back("זה טקסט ארוך בעברית בעמוד"), { x: 100, y: 700 });
const PERSIAN = paint(back("گزارش پروژه چاپ شد"), { x: 100, y: 700 });
const runsOf = (drawn: string, page = HEBREW, byUnicode = true) =>
  rightToLeftLines(
    [paint(drawn, { x: 100 }), page],
    keyOf,
    undefined,
    byUnicode,
  )!.lines[0]!.runs.map(({ text, language }) => [text, language]);

describe("a number on a slide", () => {
  // Until 2026-12-28 the whole number was in English there, and "09:30-17:00"
  // was drawn "00:17-30:09": PowerPoint turns a colon in English as well.
  it("in Persian digits has its signs in English where the page turns it", () => {
    const [phone, turned] = ["۰۲۱-۸۸۷۷", "۸۸۷۷-۰۲۱"];
    expect(runsOf(`${turned} ${back("تلفن")}`, PERSIAN)).toEqual([
      ["تلفن ۰۲۱", "fa-IR"],
      ["-", undefined],
      ["۸۸۷۷", "fa-IR"],
    ]);
    expect(runsOf(`۱۷:۰۰-۰۹:۳۰ ${back("ساعت")}`, PERSIAN)).toEqual([
      ["ساعت ۰۹:۳۰", "fa-IR"],
      ["-", undefined],
      ["۱۷:۰۰", "fa-IR"],
    ]);
    // CONTROL: at the start of a paragraph the page does not.
    expect(runsOf(`${back("تلفن")} ${phone}`, PERSIAN)).toEqual([
      [`${phone} تلفن`, "fa-IR"],
    ]);
    // A minus alone goes to its other side in both.
    expect(runsOf(`۵۰۰- ${back("تلفن")}`, PERSIAN)).toEqual([
      ["تلفن -۵۰۰", "fa-IR"],
    ]);
  });

  it("in other digits has its signs alone in the line's language", () => {
    expect(runsOf(`${back("מעלות")} 5±`, HEBREW, false)).toEqual([
      ["±", "he-IL"],
      ["5", undefined],
      [" מעלות", "he-IL"],
    ]);
    // CONTROL: one that is drawn as it is read is one run in English.
    expect(runsOf(`${back("מעלות")} ±5`)).toEqual([
      ["±5", undefined],
      [" מעלות", "he-IL"],
    ]);
    // Arabic turns it by itself.
    expect(runsOf(`5± ${back("درجة")}`, ELSEWHERE)).toEqual([
      ["درجة ±5", "ar-SA"],
    ]);
  });

  it("has the shekel sign where PowerPoint draws it on the page's side", () => {
    const text = (drawn: string, byUnicode = true) =>
      runsOf(drawn, HEBREW, byUnicode)
        .map(([own]) => own)
        .join("");
    expect(text(`${back("לתשלום")} ₪1,250.00`)).toBe("1,250.00₪ לתשלום");
    expect(text(`${back("לתשלום")} 1,250.00₪`, false)).toBe("₪1,250.00 לתשלום");
    expect(text(`₪1,250.00- ${back("לתשלום")}`)).toBe("לתשלום -1,250.00₪");
    // CONTROL: a dollar stays where it was typed.
    expect(text(`${back("לתשלום")} $1,250.00`)).toBe("$1,250.00 לתשלום");
  });
});

describe("a percentage in Arabic digits on a slide", () => {
  // PowerPoint draws the sign at the left of them in every language, and
  // Chrome at the right.
  it("has its sign where PowerPoint draws it on the page's side", () => {
    const text = (drawn: string) =>
      runsOf(drawn, ELSEWHERE)
        .map(([own]) => own)
        .join("");
    expect(text(`١٢٪ ${back("خصم")}`)).toBe("خصم ٪١٢");
    // CONTROLS: at the left as Word draws it, and in Persian digits.
    expect(text(`٪١٢ ${back("خصم")}`)).toBe("خصم ١٢٪");
    expect(
      runsOf(`۱۲٪ ${back("تخفیف")}`, PERSIAN)
        .map(([own]) => own)
        .join(""),
    ).toBe("تخفیف ۱۲٪");
  });
});

describe("a hyphen at the left end of a line", () => {
  // "03-1234567" broken after its hyphen, and a minus before a number.
  const first = paint(`03- ${back("למשרד ".repeat(8).trim())}`, { x: 100 });
  const second = `${back("בין השעות")} 1234567`;
  const { ox, advance } = first.at(-1)!;
  const text = (y: number) =>
    rightToLeftLines(
      [first, paint(second, { x: ox + advance - 82.5 + 2.5, y })],
      keyOf,
      undefined,
      true,
    )!
      .lines[0]!.runs.map((r) => r.text)
      .join("");

  it("ends the line where the number goes on below", () => {
    expect(text(115)).toMatch(/ 03-$/);
    // CONTROL: the next line is another paragraph, so it is a minus.
    expect(text(160)).toMatch(/ -03$/);
  });
});

describe("a space that Word paints over a number's hyphen", () => {
  it("is none", () => {
    const number = paint("15-01", { x: 100 });
    const [last, hyphen, first] = [
      number.slice(0, 2),
      number.slice(2, 3),
      number.slice(3),
    ];
    const over = paint(" ", { x: hyphen[0]!.ox });
    const lines = (space: typeof over) => [
      [...last, ...space, ...hyphen, ...first],
      ELSEWHERE,
    ];
    const got = rightToLeftLines(
      [
        [
          ...lines(over)[0]!,
          ...paint(" ", { x: 125 }),
          ...paint(back("من"), { x: 127.5 }),
        ],
        ELSEWHERE,
      ],
      keyOf,
    )!;
    expect(got.lines[0]!.runs.map((r) => r.text).join("")).toBe("من 01-15");
  });
});
