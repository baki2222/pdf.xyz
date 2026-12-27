// @vitest-environment node
// @native-canvas
/**
 * The start-up proof `indicWords` (2026-12-27) and its controls, on the
 * answers the image's poppler gave for the same bytes. The image itself
 * answers in the daemon's start-up proof and in
 * `scripts/worker-indic-words-proof.ts`.
 */
import { describe, expect, it } from "vitest";
import {
  cutWordsPage,
  missingFrom,
  typedWords,
  wordsOf,
} from "@/tests/cut-words";
import { recordedPoppler } from "@/tests/left-to-right-table-pins";
import { withoutNames } from "@/tests/named-letters-page";
import type { PdfOfficeExportDeps } from "../pdf-office-export/engine";
import { pdfOfficeExportDeps } from "../pdf-office-export/native";
import type { GlyphReader } from "./drawn-glyphs";
import {
  linesNotWhole,
  provesIndicWords,
  wholeWordsProbePdf,
} from "./whole-words-capability";
import { WHOLE_WORDS_PROBE_LINES } from "./whole-words-probe";

const page = cutWordsPage("chrome-noto-bengali");
const deps = (readGlyphs?: GlyphReader) => {
  const { seams } = recordedPoppler({ bbox: page.xhtml, layout: page.layout });
  return pdfOfficeExportDeps(
    {},
    { ...seams, ...(readGlyphs ? { readGlyphs } : {}) },
  );
};

describe("provesIndicWords", () => {
  it("asks with the page poppler's answers were recorded for", () => {
    expect(wholeWordsProbePdf()).toEqual(page.bytes);
    expect([...WHOLE_WORDS_PROBE_LINES]).toEqual(page.typed);
    const typed = typedWords(page.typed!);
    expect(typed).toHaveLength(17);
    // The words its own docblock says an older image breaks.
    expect(
      missingFrom(
        typed,
        wordsOf(page.xhtml).map((w) => w.text),
      ),
    ).toHaveLength(4);
  });

  it("is true for this tree's readers", async () => {
    expect(await provesIndicWords(deps())).toBe(true);
  }, 30_000);

  it("is false where the words stay as poppler cuts them, in either tool", async () => {
    const asBefore: GlyphReader = async () => {};
    expect(await provesIndicWords(deps(asBefore))).toBe(false);
    const { extractSheets } = deps(asBefore);
    expect(await provesIndicWords({ ...deps(), extractSheets })).toBe(false);
    const { extractFlow } = deps(asBefore);
    expect(await provesIndicWords({ ...deps(), extractFlow })).toBe(false);
    expect(await provesIndicWords({})).toBe(false);
  }, 30_000);

  /** A slide's words come from the page reader and nowhere else. */
  const scanning = (
    scanPages: (
      scan: NonNullable<PdfOfficeExportDeps["scanPages"]>,
      ...asked: Parameters<NonNullable<PdfOfficeExportDeps["scanPages"]>>
    ) => ReturnType<NonNullable<PdfOfficeExportDeps["scanPages"]>>,
  ): PdfOfficeExportDeps => {
    const all = deps();
    const scan = all.scanPages!;
    return { ...all, scanPages: (...asked) => scanPages(scan, ...asked) };
  };

  it("is false where a slide has the letters pdf.js gives, or a space for the code 32", async () => {
    // CONTROL: the same wrapping, and nothing changed.
    const same = scanning((scan, ...asked) => scan(...asked));
    expect(await provesIndicWords(same)).toBe(true);
    // The Bengali page as it was read before: without the names it holds.
    const nameless = scanning(async (scan, bytes, options) => {
      const isProbe = bytes.length === page.bytes.length;
      const slides = options?.picturesOnly !== true;
      return scan(
        isProbe && slides ? await withoutNames(bytes) : bytes,
        options,
      );
    });
    expect(await provesIndicWords(nameless)).toBe(false);
    const wordSpace = scanning(async (scan, ...asked) => {
      const scanned = await scan(...asked);
      for (const { items } of scanned.pages)
        for (const item of items)
          if (item.kind === "text")
            for (const run of item.runs)
              if (run.text === "the dog") run.text = "thedog";
      return scanned;
    });
    expect(await provesIndicWords(wordSpace)).toBe(false);
  }, 30_000);
});

describe("linesNotWhole", () => {
  it("cannot read a file that is neither", async () => {
    await expect(
      linesNotWhole("pdf-to-excel", new Uint8Array([1])),
    ).rejects.toThrow();
  });
});
