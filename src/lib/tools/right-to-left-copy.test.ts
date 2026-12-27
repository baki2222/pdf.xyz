// @vitest-environment node
/**
 * What the pages of PDF to Text, Markdown, HTML and EPUB say about Arabic,
 * Hebrew, Persian and Urdu, held to pages that real programs made (2026-12-27).
 *
 * HTML and EPUB said "In Arabic and Hebrew the words of a line often come out
 * in the wrong order", which was so until `src/lib/pdf/right-to-left.ts`. A
 * language is named only while a recorded page in it reads as it was typed,
 * and the warning stands while a recorded page shows what it warns of.
 */
import { describe, expect, it } from "vitest";
import { guides } from "@/lib/guides/catalog";
import { lettersNote } from "@/lib/pdf/reflow-options";
import { languageShown } from "@/lib/pdf/reflow-direction";
import { readingItems } from "@/lib/pdf/right-to-left";
import { textItemsToPlainText } from "@/lib/pdf/text";
import { getToolBySlug, tools } from "@/lib/tools";
import { flat, recordedPages } from "@/tests/right-to-left-items";
import { getToolContent } from "./content";
import { pageFaq } from "./page-copy";

const answers = (slug: string) =>
  [
    JSON.stringify(getToolContent(slug) ?? ""),
    ...pageFaq(getToolBySlug(slug)!).map((f) => f.answer),
  ].join("\n");
const guideText = (slug: string) =>
  JSON.stringify(guides.find((g) => g.slug === slug));
const PAGES = {
  ...Object.fromEntries(
    ["pdf-to-text", "pdf-to-markdown", "pdf-to-html", "pdf-to-epub"].map(
      (slug) => [slug, answers(slug)],
    ),
  ),
  "the guide of PDF to Text": guideText("how-to-convert-pdf-to-text"),
};
const CODES = { Arabic: "ar", Hebrew: "he", Persian: "fa", Urdu: "ur" };

type Page = ReturnType<typeof recordedPages>[number];
const readAs = ({ items, named }: Page) =>
  flat(textItemsToPlainText(readingItems(items, named)));
const isAsTyped = (page: Page) =>
  page.typed.every((line) => readAs(page).includes(line));

describe("the four languages that the pages name", () => {
  it.each(Object.entries(PAGES))("%s names them", (_, text) => {
    const named =
      /([A-Z]\w+, \w+, \w+ and \w+) (?:come out in|are written in|are read from)\b/.exec(
        text,
      )?.[1];
    expect(named?.split(/, | and /)).toEqual(Object.keys(CODES));
  });

  it.each(Object.entries(CODES))(
    "%s: a page of it reads as it was typed",
    (_, code) => {
      const pages = recordedPages().filter(
        ({ typed }) => languageShown(typed.join("\n")) === code,
      );
      expect(pages.length).toBeGreaterThan(0);
      for (const page of pages) expect(isAsTyped(page), page.file).toBe(true);
    },
  );
});

describe("what they are warned of", () => {
  const limit = (file: string) =>
    recordedPages("limits").find((page) => page.file === file)!;

  it.each(Object.entries(PAGES))("%s says it", (_, text) => {
    const told =
      /[^."]*as Calibri does in Arabic,[^."]*\.(?: Vowel signs[^."]*\.)?/.exec(
        text,
      )?.[0];
    expect(told).toMatch(/\bcan still change places\b/);
    expect(told).toMatch(/\b(?:a space can be missing|lose the space)\b/);
    expect(told).toMatch(/\bvowel signs can end up beside their letter\b/i);
  });

  it("is still so in Calibri: if not, take the warning out", () => {
    const page = limit("word-arabic-calibri.jsonl");
    const text = readAs(page);
    expect(isAsTyped(page)).toBe(false);
    // Two letters of the word for "total" the other way round.
    expect(page.typed.join(" ")).toContain("الإجمالي");
    expect(text).toContain("الإجمايل");
    // And two words without the space between them.
    expect(page.typed.join(" ")).toContain("فاتورة ضريبية");
    expect(text).not.toMatch(/فاتورة /);
  });

  it("is still so of vowel signs: if not, take the warning out", () => {
    const page = limit("writer-hebrew-vowels.jsonl");
    expect(isAsTyped(page)).toBe(false);
    const letters = (s: string) =>
      s.replace(/[\u0591-\u05c7\s]/g, "").normalize("NFD");
    // Every letter is in its place: the signs are not.
    expect(letters(readAs(page).normalize("NFD"))).toContain(
      letters(page.typed[0]!.normalize("NFD")),
    );
  });
});

/** What was on these pages and is not so any more, with its sentence. */
const BANNED: { pattern: RegExp; shipped: string[] }[] = [
  {
    pattern:
      /\b(?:Arabic|Hebrew)\b[^.]{0,40}\bthe words of a line\b[^.]*\bwrong order\b/i,
    shipped: [
      "In Arabic and Hebrew the words of a line often come out in the wrong order, most of all beside a number or a word in Latin letters.",
    ],
  },
  {
    pattern:
      /\bArabic, Hebrew\b[^.]{0,80}\bletters or words in another order\b/i,
    shipped: [
      "In scripts such as Arabic, Hebrew, Bengali and Hindi, a PDF can store the letters or words in another order than you read them, and they can come out in the wrong order here.",
    ],
  },
];

describe("sentences that are not so any more", () => {
  it("each pattern catches its own", () => {
    for (const { pattern, shipped } of BANNED)
      for (const s of shipped) expect(s).toMatch(pattern);
  });

  it("are on no page, in no guide and not in the note", () => {
    const texts = [
      ...tools.map((tool) => answers(tool.slug)),
      ...guides.map((g) => JSON.stringify(g)),
      lettersNote({ unreadLetters: 0, orderInDoubt: true, formAnswers: 0 })!,
    ];
    expect(texts.length).toBeGreaterThan(80);
    for (const { pattern } of BANNED)
      expect(texts.filter((text) => pattern.test(text))).toEqual([]);
  });
});
