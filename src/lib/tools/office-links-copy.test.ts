// @vitest-environment node
/**
 * What the Word and PowerPoint pages promise about links (review of audit
 * wave 2 word-to-pdf#7 and powerpoint-to-pdf#5, 2026-12-23). LibreOffice
 * loses some: a .docx link whose text has no Hyperlink style, a link on a
 * drawn shape, a link to Word's "Top of the Document", and in a deck a link to or past a hidden slide or, on words, to
 * a slide-show action. The first version of this file asked for Next Slide
 * alone and took "made in Word" as a scope; First, Last and Previous Slide
 * were as dead, and so were two kinds of link Word itself makes. `worker:office-input-proof`
 * measures each; this holds every sentence that says links work to them.
 */
import { describe, expect, it } from "vitest";
import { guides } from "@/lib/guides/catalog";
import { getToolContent } from "@/lib/tools/content";
import { WORD_PDF_TYPES } from "@/lib/workers/office-conversion/word-export";
import { SHOW_ACTIONS } from "@/tests/office-structure-fixtures";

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
const WORD_SCOPE =
  /\bon text\b.*\bHyperlink style\b.*\bexcept\b.*\btop of the document\b/;
const DECK_SCOPE =
  /\bto web pages\b|\bby name\b.*\bunless it points to a hidden slide\b/;
/** The four PowerPoint offers for words under Place in This Document. */
const NAMED_ACTIONS = SHOW_ACTIONS.slice(0, 4).map(({ name }) => name);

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
      [
        "Headings become bookmarks, and links made in Word stay clickable.",
        WORD_SCOPE,
      ],
      [
        "Headings become bookmarks, and links on text in Word's Hyperlink style stay clickable.",
        WORD_SCOPE,
      ],
      [
        "Links on text, to web pages and to other parts of the document, stay clickable when the text uses Word's Hyperlink style, which Word applies when you make a link, and headings made with Word's heading styles become nested bookmarks.",
        WORD_SCOPE,
      ],
      ["Links stay clickable, and each slide gets a bookmark.", DECK_SCOPE],
      [
        "A link to another slide works too, unless it points to a hidden slide or past one.",
        DECK_SCOPE,
      ],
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
    const deck = strings(surfaces.powerpoint!.copy).join(" ");
    const guide = strings(surfaces.guide!.copy).join(" ");
    for (const copy of [word, guide]) {
      expect(copy).toMatch(/can lose its links.*formatting.* was cleared/);
      expect(copy).toMatch(/link on a drawn shape[^.]* is lost/);
    }
    expect(NAMED_ACTIONS).toHaveLength(4);
    for (const copy of [deck, guide]) {
      expect(copy).toMatch(/hidden slide/);
      const dead =
        sentences(copy).find((s) => /^Words linked to .* do nothing/.test(s)) ??
        "";
      for (const name of NAMED_ACTIONS) expect(dead, name).toContain(name);
    }
  });
});
