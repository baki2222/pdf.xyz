import { describe, expect, it } from "vitest";
import { OCR_LANGUAGES, OCR_LANGUAGE_CODES, type OcrLanguage } from "./ocr";
import { OCR_LANGUAGE_GROUPS } from "./ocr-language-groups";
import { OCR_LANGUAGE_NAMES, matchesOcrLanguage } from "./ocr-language-names";

const found = (query: string) =>
  OCR_LANGUAGE_CODES.filter((code) => matchesOcrLanguage(code, query));

describe("the OCR language picker's groups", () => {
  it("hold every language of the catalogue exactly once", () => {
    const grouped = OCR_LANGUAGE_GROUPS.flatMap((g) => g.codes);
    // Bound: 65 on 2026-12-23. An empty catalogue would pass the line below.
    expect(OCR_LANGUAGE_CODES.length).toBeGreaterThanOrEqual(65);
    expect([...grouped].sort()).toEqual([...OCR_LANGUAGE_CODES].sort());
  });

  it("are alphabetical by the label on the chip, after Common", () => {
    const label = new Map(OCR_LANGUAGES.map((l) => [l.code, l.label]));
    for (const group of OCR_LANGUAGE_GROUPS.slice(1)) {
      const labels = group.codes.map((c) => label.get(c)!);
      expect(labels, group.label).toEqual(
        [...labels].sort((a, b) => a.localeCompare(b, "en")),
      );
    }
  });
});

describe("the search field", () => {
  it("finds every language by its label, its code and its own name", () => {
    for (const { code, label } of OCR_LANGUAGES) {
      expect(found(label), label).toContain(code);
      expect(found(code), code).toContain(code);
      const own = OCR_LANGUAGE_NAMES[code].split(" ")[0]!;
      if (own) expect(found(own), own).toContain(code);
    }
  });

  it("reads other names, accents left off, and any case", () => {
    expect(found("cestina")).toEqual(["ces"]);
    expect(found("FARSI")).toEqual(["fas"]);
    expect(found("oriya")).toEqual(["ori"]);
    expect(found("myanmar")).toEqual(["mya"]);
    expect(found("chinese (trad")).toEqual(["chi_tra"]);
    expect(found("  ")).toHaveLength(OCR_LANGUAGE_CODES.length);
  });

  // Review, 2026-12-23: each of these said "No language here matches".
  it("reads a chip's name without its brackets, and spaces as they come", () => {
    expect(found("chinese simplified")).toEqual(["chi_sim"]);
    expect(found("Chinese s")).toEqual(["chi_sim"]);
    expect(found("serbian  cyrillic")).toEqual(["srp"]);
    expect(found("kurdish kurmanji ")).toEqual(["kmr"]);
    // Every chip, so the next bracketed or hyphenated label is held too.
    for (const { code, label } of OCR_LANGUAGES)
      expect(found(label.replace(/[^\p{L}]+/gu, " ")), label).toContain(code);
  });

  it("finds a language by each name its readers use, however it is typed", () => {
    const names: Record<string, OcrLanguage> = {
      kurmancî: "kmr",
      nynorsk: "nor",
      "O‘zbek": "uzb",
      "o’zbek tili": "uzb",
      "o'zbekcha": "uzb",
      ozbek: "uzb",
      қазақша: "kaz",
      "қазақ тілі": "kaz",
      azərbaycanca: "aze",
      azerbaycanca: "aze",
      "azərbaycan dili": "aze",
      ភាសាខ្មែរ: "khm",
      ខ្មែរ: "khm",
      မြန်မာဘာသာ: "mya",
      မြန်မာ: "mya",
      ภาษาไทย: "tha",
      简体中文: "chi_sim",
      繁體中文: "chi_tra",
      язык: "rus",
      "język polski": "pol",
    };
    for (const [typed, code] of Object.entries(names))
      expect(found(typed), typed).toContain(code);
  });

  it("matches the start of a word only, and nothing for nonsense", () => {
    expect(found("man")).not.toContain("deu");
    expect(found("man")).toContain("chi_sim");
    expect(found("klingon")).toEqual([]);
  });
});
