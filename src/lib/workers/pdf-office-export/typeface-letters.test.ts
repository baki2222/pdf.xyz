/**
 * `./typeface-letters` (2026-12-27): no family is said to have a letter that
 * its own font files lack, and every family is said to have the alphabets it
 * has. Both ways, against what was read from the files
 * (`src/tests/fixtures/typeface-letters.json`).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { docxTypefaceOf, OFFICE_FAMILIES } from "./typeface";
import {
  FAMILY_LETTERS,
  hasLetters,
  hasOwnLetters,
  inOtherScript,
  isEastAsian,
  OTHER_SCRIPT_FAMILIES,
  otherScriptFamily,
} from "./typeface-letters";

const { families: READ } = JSON.parse(
  readFileSync(
    path.resolve("src/tests/fixtures/typeface-letters.json"),
    "utf8",
  ),
) as { families: Record<string, { upright: string; italic?: string }> };

const pointsOf = (ranges: string) =>
  ranges
    .split(" ")
    .filter(Boolean)
    .flatMap((range) => {
      const [from, to = from] = range.split("-").map((h) => parseInt(h, 16));
      return Array.from({ length: to! - from! + 1 }, (_, k) => from! + k);
    });
const LETTER = /[\p{L}\p{M}]/u;
const letters = (ranges: string) =>
  pointsOf(ranges)
    .map((p) => String.fromCodePoint(p))
    .filter((ch) => LETTER.test(ch));

const ALPHABETS = {
  russian: "абвгдеёжзийклмнопрстуфхцчшщъыьэюя",
  ukrainian: "абвгґдеєжзиіїйклмнопрстуфхцчшщьюя",
  serbian: "абвгдђежзијклљмнњопрстћуфхцчџш",
  kazakh: "әғқңөұүһі",
  greek: "αβγδεζηθικλμνξοπρσςτυφχψωάέήίόύώϊϋΐΰ",
  oldGreek: "ἀἁἄἅἆᾳῆῶῥ",
  hebrew: "אבגדהוזחטיךכלםמןנסעףפץצקרשתְִֵֶַָֹּׁ",
  arabic: "ءآأؤإئابةتثجحخدذرزسشصضطظعغفقكلمنهوىيًٌٍَُِّْ",
  persian: "پچژکگی",
  urdu: "ٹڈڑںےہھۓ",
} as const;
const has = (family: string, name: keyof typeof ALPHABETS, italic = false) =>
  [...ALPHABETS[name]].every((ch) =>
    // A mark is asked about on a letter, as it stands in a word.
    hasLetters(family, `${ALPHABETS[name][0]}${ch}`, italic),
  );

describe("FAMILY_LETTERS against the font files", () => {
  it("covers every Office family that has letters outside Latin, and no other", () => {
    expect(Object.keys(READ).length).toBeGreaterThan(25);
    const more = Object.keys(READ).filter((f) =>
      /\p{Script=Greek}|\p{Script=Cyrillic}/u.test(
        // Pi, the micro sign and the ohm sign are in Latin fonts too.
        letters(READ[f]!.upright)
          .join("")
          .replace(/[πµ\u2126]/g, ""),
      ),
    );
    expect(Object.keys(FAMILY_LETTERS).sort()).toEqual(more.sort());
    const office = new Set<string>(OFFICE_FAMILIES);
    expect(more.filter((f) => !office.has(f))).toEqual([]);
  });

  it.each(Object.keys(FAMILY_LETTERS))(
    "%s: names no letter its files lack",
    (family) => {
      const read = new Set(letters(READ[family]!.upright));
      const named = letters(FAMILY_LETTERS[family]!);
      expect(named.length).toBeGreaterThan(100);
      expect(named.filter((ch) => !read.has(ch))).toEqual([]);
    },
  );

  it("an italic cut that lacks a letter is refused, but for Arabic that Word slants itself in the same family", () => {
    const lacking = Object.entries(READ).filter(([, r]) => r.italic);
    expect(lacking.length).toBeGreaterThan(3);
    for (const [family, { italic }] of lacking) {
      const read = new Set(letters(italic!));
      const missing = letters(FAMILY_LETTERS[family]!).filter(
        (ch) => !read.has(ch) && hasLetters(family, ch, true),
      );
      expect(
        missing.filter((ch) => !/[\p{Script=Arabic}\p{M}\u0640]/u.test(ch)),
        family,
      ).toEqual([]);
    }
    expect(hasLetters("Segoe UI", "שלום")).toBe(true);
    expect(hasLetters("Segoe UI", "שלום", true)).toBe(false);
    expect(hasLetters("Segoe UI", "مرحبا", true)).toBe(false);
    expect(hasLetters("Arial", "مرحبا", true)).toBe(true);
    expect(hasLetters("Segoe UI", "Привет", true)).toBe(true);
  });

  it("the alphabets each kind of family is said to have", () => {
    for (const f of ["Arial", "Times New Roman", "Courier New", "Calibri"])
      for (const name of Object.keys(ALPHABETS) as (keyof typeof ALPHABETS)[])
        expect(has(f, name), `${f}: ${name}`).toBe(true);
    for (const f of ["Georgia", "Verdana", "Garamond", "Cambria"])
      for (const name of ["russian", "ukrainian", "serbian", "greek"] as const)
        expect(has(f, name), `${f}: ${name}`).toBe(true);
    expect(has("Georgia", "kazakh")).toBe(false);
    expect(has("Georgia", "oldGreek")).toBe(false);
    expect(has("Georgia", "hebrew")).toBe(false);
    expect(has("Cambria", "arabic")).toBe(false);
    expect(has("Gill Sans MT", "russian")).toBe(false);
  });
});

/*
 * Until 2026-12-27 this was `WORD_SCRIPT_SAFE` in `./typeface`: a word took a
 * typeface only when all its letters were Latin. Greek, Cyrillic, Arabic and
 * Hebrew were among the words it refused; they pass now, in a family that has
 * them. The others are refused as they were.
 */
describe("hasLetters: which words may name Arial", () => {
  it.each([
    ["Latin", "Hello"],
    ["accented Latin", "café naïve Ærø Łódź"],
    ["digits and punctuation", "(42), 3.14 — “quoted” €5"],
    ["a word with its leading space", " printf"],
    ["empty", ""],
    ["Greek", "αβγ"],
    ["Cyrillic", "Привет"],
    ["Arabic", "مرحبا"],
    ["Hebrew", "שלום"],
    ["Hebrew with points", "בְּרֵאשִׁית"],
    ["Russian and Latin in one word", "PDF-файл"],
    ["a Greek mu written as the micro sign", "Σύ\u00b5βαση"],
  ])("%s passes", (_, text) => {
    expect(hasLetters("Arial", text)).toBe(true);
  });

  it.each([
    ["Bengali", "মোট"],
    ["Chinese", "中文"],
    ["Devanagari", "हिन्दी"],
    ["Tamil", "தமிழ்"],
    ["one Bengali letter among Latin", "Totalম"],
    ["one Chinese letter among Russian", "Привет中"],
  ])("%s fails", (_, text) => {
    expect(hasLetters("Arial", text)).toBe(false);
  });

  it("a family the table does not know has Latin alone", () => {
    expect(hasLetters("Gill Sans MT", "Hello")).toBe(true);
    expect(hasLetters("Gill Sans MT", "Привет")).toBe(false);
  });
});

describe("the families of other scripts, kept by their own name", () => {
  it("are found however the page reader took the name apart", () => {
    expect(otherScriptFamily("Sim Sun")).toBe("SimSun");
    expect(otherScriptFamily("Microsoft Ya Hei")).toBe("Microsoft YaHei");
    expect(otherScriptFamily("MS Mincho")).toBe("MS Mincho");
    expect(otherScriptFamily("Arial")).toBeNull();
    expect(otherScriptFamily("Noto Sans SC")).toBeNull();
    // None is one of the families a Latin word may name.
    const office = new Set<string>(OFFICE_FAMILIES);
    expect(OTHER_SCRIPT_FAMILIES.filter((f) => office.has(f))).toEqual([]);
  });

  it("have the letters of their own script, and not those of the next", () => {
    expect(hasOwnLetters("SimSun", "服务合同")).toBe(true);
    expect(hasOwnLetters("SimSun", "服務合約")).toBe(true);
    expect(hasOwnLetters("MS Mincho", "契約書の")).toBe(true);
    expect(hasOwnLetters("Batang", "계약서")).toBe(true);
    expect(hasOwnLetters("Vrinda", "চুক্তি")).toBe(true);
    // Letters of today's China that no Japanese or Korean code page has.
    expect(hasOwnLetters("MS Mincho", "们")).toBe(false);
    expect(hasOwnLetters("Batang", "们")).toBe(false);
    expect(hasOwnLetters("SimSun", "계약서")).toBe(false);
    expect(hasOwnLetters("Vrinda", "हिन्दी")).toBe(false);
    // Latin and digits beside them are in every one.
    expect(hasOwnLetters("SimSun", "2026年")).toBe(true);
  });

  it("only a word in such a script asks for one", () => {
    for (const text of ["中", "カ", "ー", "한", "ㄅ"]) {
      expect(inOtherScript(text), text).toBe(true);
      expect(isEastAsian(text), text).toBe(true);
    }
    expect(inOtherScript("ম")).toBe(true);
    expect(isEastAsian("ম")).toBe(false);
    for (const text of ["Hello", "Привет", "שלום", "2026"])
      expect(inOtherScript(text), text).toBe(false);
  });
});

describe("docxTypefaceOf, on a page that reads from the right", () => {
  const run = (family: string) =>
    ({ family, fontClass: "sans", text: "Abc", invisible: false }) as const;

  it("Urdu in Nastaliq names none: no Office face writes that hand", () => {
    for (const f of [
      "Noto Nastaliq Urdu",
      "Jameel Noori Nastaleeq",
      "Urdu Typesetting",
      "Nafees Nastaleeq",
    ])
      // Marked serif in the PDF, as they may be: that would say Times.
      for (const fontClass of ["sans", "serif"] as const)
        expect(docxTypefaceOf({ ...run(f), fontClass }, true), f).toBeNull();
    // A name that only looks like it.
    expect(docxTypefaceOf(run("Noto Sans"), true)).toBe("Arial");
  });

  it("a Hebrew or Arabic family's kind is known there, and only there", () => {
    expect(docxTypefaceOf(run("Heebo"), true)).toBe("Arial");
    expect(docxTypefaceOf(run("Cairo"), true)).toBe("Arial");
    expect(docxTypefaceOf(run("Frank Ruhl Libre"), true)).toBe(
      "Times New Roman",
    );
    expect(docxTypefaceOf(run("Traditional Arabic"), true)).toBe(
      "Times New Roman",
    );
    for (const f of ["Heebo", "Cairo", "Frank Ruhl Libre", "Rubik"])
      expect(docxTypefaceOf(run(f)), f).toBeNull();
    expect(docxTypefaceOf(run("Roboto"), true)).toBeNull();
  });
});
