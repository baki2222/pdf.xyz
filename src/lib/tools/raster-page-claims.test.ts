/**
 * Two claims the PDF to JPG and PDF to PNG pages made about the lane that
 * added Black & white and Custom DPI (audit pdf-to-jpg#4, #7, pdf-to-png#3),
 * read off the pages AS SERVED (`renderToolPages`: rendered markup, its
 * visible text and FAQ/HowTo JSON-LD), not off the files that build them.
 *
 * 1. Black & white on PDF to JPG makes no size claim.
 *    HISTORY: the page shipped "...and the file is not smaller than
 *    Grayscale; PDF to PNG makes true 1-bit images, which are far smaller."
 *    right after "Black & white is for text and scans:". It was measured on
 *    one clean text page, where the black-and-white JPEG is larger; on a
 *    scanned page it is about half the size (`raster-bilevel.test.ts`, the
 *    inverted size test). The size goes both ways, so the page claims
 *    neither. The subjects are DISCOVERED: every sentence that names black
 *    and white, and the sentences after it in the same block.
 *
 * 2. The Custom DPI's top end says which pages reach it.
 *    HISTORY: the pages offered "600 for fine print" and Custom "for
 *    anything in between, or above" (PNG: "in between or beyond"), while an
 *    A4 page asked for at 600 DPI came out at 427. Both pages now carry
 *    `CUSTOM_DPI_CEILING_SENTENCE`, whose figures the renderer computes.
 *
 * 3. The FAQ that asks for black and white points to the Black & white
 *    chip. HISTORY: both pages answered "Yes. Choose Grayscale ..." beside
 *    the new chip, sending a reader who asks for black and white to the
 *    wrong choice; no guard read that answer.
 *
 * Each ban pattern is exercised by a sentence that shipped (house rule 1).
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  BLACK_WHITE_HINT,
  RASTER_COLORS,
  RASTER_JPEG_QUALITIES,
  rasterFormatForSlug,
} from "@/lib/pdf/pdf-to-image";
import { RASTER_CUSTOM_DPI } from "@/lib/pdf/raster-custom-dpi";
import {
  renderToolPages,
  type RenderedToolPage,
} from "@/tests/rendered-tool-pages";
import { CUSTOM_DPI_CEILING_SENTENCE, dpiOnPaper } from "./raster-custom-copy";

const SLUGS = ["pdf-to-jpg", "pdf-to-png"] as const;

let pages: Map<string, RenderedToolPage>;
beforeAll(() => {
  pages = renderToolPages();
}, 180_000);

/** A page's readable blocks: each line of its text, each FAQ and step. */
function blocks(slug: string): string[] {
  const page = pages.get(slug);
  if (!page) throw new Error(`${slug}: not rendered`);
  return [
    ...page.blockText.split("\n"),
    ...page.faq.flatMap((f) => [f.question, f.answer]),
    ...page.howTo,
  ]
    .map((b) => b.trim())
    .filter(Boolean);
}

/** Sentences, split where a reader pauses: . ! ? ; : before a space. */
const sentences = (text: string) =>
  text
    .split(/(?<=[.!?;:])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

/* ------------------------------------------------------------------ *
 *  1. Black & white makes no size claim on PDF to JPG
 * ------------------------------------------------------------------ */

const NAMES_BLACK_WHITE = /black\s*(?:&|and)\s*white/i;

const SIZE_CLAIMS: { pattern: RegExp; shipped: string }[] = [
  {
    pattern: /\bsmaller\b/i,
    // The JPEG hint as shipped in 1f4b5dc8.
    shipped:
      "A JPEG cannot store true 1-bit pixels, so a few grey pixels can remain beside edges, and the file is not smaller than Grayscale",
  },
  {
    pattern: /\b(?:larger|bigger)\b/i,
    // The resolution FAQ on the same page, which is true of DPI.
    shipped: "Higher DPI gives sharper, larger files.",
  },
];

/**
 * The Quality chips' own labels ("Smaller file") name a control, not a
 * claim; they are read out first, from the list the runner renders.
 */
const withoutChipLabels = (sentence: string) =>
  RASTER_JPEG_QUALITIES.reduce(
    (text, q) => text.split(q.label).join("(chip)"),
    sentence,
  );

const claimsSize = (sentence: string) =>
  SIZE_CLAIMS.some(({ pattern }) => pattern.test(withoutChipLabels(sentence)));

/** Each block's sentences from the first that names black and white on. */
function blackWhiteTails(text: string): string[] {
  const parts = sentences(text);
  const at = parts.findIndex((s) => NAMES_BLACK_WHITE.test(s));
  return at < 0 ? [] : parts.slice(at);
}

describe("PDF to JPG, as served: Black & white makes no size claim", () => {
  it("finds the blocks that name black and white (health: not an empty set)", () => {
    // The intro, the colour step (text and HowTo), the facts box and the
    // FAQ each name it.
    const named = blocks("pdf-to-jpg").filter((b) => NAMES_BLACK_WHITE.test(b));
    expect(named.length).toBeGreaterThanOrEqual(4);
  });

  it("each size pattern catches the shipped sentence it was written for (positive control)", () => {
    for (const { pattern, shipped } of SIZE_CLAIMS)
      expect(pattern.test(shipped), String(pattern)).toBe(true);
    // The shipped paragraph, whole, through this file's own detector.
    const old =
      "Black & white is for text and scans: Each page becomes black and white. A JPEG cannot store true 1-bit pixels, so a few grey pixels can remain beside edges, and the file is not smaller than Grayscale; PDF to PNG makes true 1-bit images, which are far smaller.";
    expect(blackWhiteTails(old).filter(claimsSize)).toHaveLength(2);
  });

  it("no sentence about black and white, nor one after it in its block, compares a size", () => {
    const offending = blocks("pdf-to-jpg")
      .flatMap(blackWhiteTails)
      .filter(claimsSize);
    expect(offending).toEqual([]);
  });
});

/* ------------------------------------------------------------------ *
 *  2. The Custom DPI's top end says which pages reach it
 * ------------------------------------------------------------------ */

const CUSTOM_OVERCLAIMS: { pattern: RegExp; shipped: string }[] = [
  {
    pattern: /\bor above\b/i,
    shipped:
      "For anything in between, or above, press Custom and type a DPI from 50 to 600.",
  },
  {
    pattern: /\bor beyond\b/i,
    shipped:
      "Custom takes any whole number from 50 to 600 in between or beyond.",
  },
  {
    pattern: /\b600 for fine print\b/i,
    shipped:
      "Or press Custom and type any whole number of DPI from 50 to 600, such as 72 for small pictures on a web page or 600 for fine print; a page too large for it is rendered lower, and the result says so.",
  },
];

describe("PDF to JPG and PNG, as served: Custom's top end", () => {
  it("the ceiling's figures are the renderer's, and match an independent count", () => {
    // Independent of rasterPageScale: the long side in inches, floored.
    const cap = 5000;
    expect(dpiOnPaper("a4", RASTER_CUSTOM_DPI.max)).toBe(
      Math.floor(cap / (297 / 25.4)),
    );
    expect(dpiOnPaper("letter", RASTER_CUSTOM_DPI.max)).toBe(
      Math.floor(cap / 11),
    );
    // Seen on the served page in review: A4 at Custom 600 gave a 3535 x 5000
    // JPEG and the note "it was rendered at 427 DPI".
    expect(dpiOnPaper("a4", RASTER_CUSTOM_DPI.max)).toBe(427);
    expect(CUSTOM_DPI_CEILING_SENTENCE).toContain("427 DPI");
    // Health: the top end really is capped on ordinary paper.
    expect(dpiOnPaper("letter", RASTER_CUSTOM_DPI.max)).toBeLessThan(
      RASTER_CUSTOM_DPI.max,
    );
  });

  it("each over-claim pattern catches the sentence that shipped (positive control)", () => {
    for (const { pattern, shipped } of CUSTOM_OVERCLAIMS)
      expect(pattern.test(shipped), String(pattern)).toBe(true);
  });

  it.each(SLUGS)(
    "%s says which pages reach the top DPI, and over-claims none",
    (slug) => {
      const all = blocks(slug);
      // Health: the page offers Custom at all.
      expect(all.some((b) => /\bCustom\b/.test(b))).toBe(true);
      expect(all.join("\n")).toContain(CUSTOM_DPI_CEILING_SENTENCE);
      const offending = all
        .flatMap(sentences)
        .filter((s) =>
          CUSTOM_OVERCLAIMS.some(({ pattern }) => pattern.test(s)),
        );
      expect(offending).toEqual([]);
    },
  );
});

/* ------------------------------------------------------------------ *
 *  3. "Can I save ... in black and white?" names the chip
 * ------------------------------------------------------------------ */

describe("PDF to JPG and PNG, as served: the black-and-white FAQ", () => {
  const bw = RASTER_COLORS.find((c) => c.id === "bw")!.label;

  it.each(SLUGS)(
    "%s answers it with the Black & white chip and its hint",
    (slug) => {
      const entry = pages
        .get(slug)!
        .faq.find((f) => /black and white\?$/i.test(f.question));
      // Health: the question is on the page.
      expect(entry, `${slug}: the black-and-white question`).toBeDefined();
      expect(entry!.answer).toContain(`Choose ${bw}`);
      expect(entry!.answer).toContain(
        BLACK_WHITE_HINT[rasterFormatForSlug(slug)],
      );
      // It does not open by sending the reader to Grayscale.
      expect(entry!.answer).not.toMatch(/^Yes\. Choose Grayscale and/);
    },
  );
});
