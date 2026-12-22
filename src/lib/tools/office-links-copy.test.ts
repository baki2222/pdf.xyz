// @vitest-environment node
/**
 * What the Word and PowerPoint pages promise about links (review of audit
 * wave 2 word-to-pdf#7 and powerpoint-to-pdf#5, 2026-12-23). LibreOffice
 * loses some: a .docx link whose text has no Hyperlink style, and in a deck a
 * link to or past a hidden slide or to Next Slide. `worker:office-input-proof`
 * measures each; this holds every sentence that says links work to them.
 */
import { describe, expect, it } from "vitest";
import { guides } from "@/lib/guides/catalog";
import { getToolContent } from "@/lib/tools/content";
import { WORD_PDF_TYPES } from "@/lib/workers/office-conversion/word-export";

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object")
    return Object.values(value).flatMap(strings);
  return [];
}
const sentences = (value: unknown) =>
  strings(value).flatMap((text) => text.split(/(?<=[.?!])\s+/));

/** A sentence that says links live on in the PDF. */
const PROMISE =
  /\blinks?\b.*\b(?:stays?|works?|do(?! not)|jumps?|opens?|survives?)\b/i;
/** What it must name: which links, in a document and in a deck. */
const WORD_SCOPE = /\bmade in Word\b|\bHyperlink style\b/;
const DECK_SCOPE = /\bto web pages\b|\bunless it points to a hidden slide\b/;

const wordGuide = guides.find((g) => g.slug === "how-to-convert-word-to-pdf")!;
const surfaces: Record<string, { copy: unknown; scope: RegExp }> = {
  word: { copy: getToolContent("word-to-pdf"), scope: WORD_SCOPE },
  powerpoint: { copy: getToolContent("powerpoint-to-pdf"), scope: DECK_SCOPE },
  "PDF type hints": { copy: WORD_PDF_TYPES, scope: WORD_SCOPE },
  guide: {
    copy: wordGuide.sections.find((s) => s.id === "links-bookmarks-and-tags"),
    scope: new RegExp(`${WORD_SCOPE.source}|${DECK_SCOPE.source}`),
  },
};
// Sentences about the DOWNLOAD link, or a question.
const about = (s: string) =>
  PROMISE.test(s) && !/download|expires?|\?$/i.test(s);

describe("which links the Office pages say survive", () => {
  it("every promise names the links it is true of", () => {
    for (const [name, { copy, scope }] of Object.entries(surfaces)) {
      const promises = sentences(copy).filter(about);
      expect(promises.length, `${name} promises nothing`).toBeGreaterThan(0);
      for (const promise of promises) expect(promise, name).toMatch(scope);
    }
  });

  it("CONTROL: the sentences this replaced are caught", () => {
    for (const [old, scope] of [
      ["Headings become bookmarks, and links stay clickable.", WORD_SCOPE],
      [
        "Links to web pages and to other parts of the document stay clickable, and headings made with Word's heading styles become nested bookmarks.",
        WORD_SCOPE,
      ],
      ["Links stay clickable, and each slide gets a bookmark.", DECK_SCOPE],
      [
        "A link to a web page opens it, and a link to another slide jumps to that slide's page.",
        DECK_SCOPE,
      ],
      [
        "From a presentation, links work too, and each slide becomes a bookmark.",
        DECK_SCOPE,
      ],
    ] as const)
      expect(about(old) && !scope.test(old), old).toBe(true);
  });

  it("each page names the links that are lost", () => {
    const word = strings(surfaces.word!.copy).join(" ");
    expect(word).toMatch(/can lose its links.*Hyperlink style/);
    const deck = strings(surfaces.powerpoint!.copy).join(" ");
    expect(deck).toMatch(/do nothing in the PDF:.*Next Slide.*hidden slide/);
    expect(strings(surfaces.guide!.copy).join(" ")).toMatch(
      /can lose its links.*hidden slide/,
    );
  });
});
