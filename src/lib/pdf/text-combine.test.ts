/**
 * Audit wave 2, text-to-pdf#4: several text files into ONE PDF, each file
 * starting on a new page, in the order given.
 *
 * Read off the saved bytes (`drawnRuns`): the page each file starts on, its
 * heading, and the page count, which must be the sum of each file's own
 * conversion — the combined document lays every file out exactly as one
 * file alone would be, so nothing reflows when files are joined.
 */
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { drawnRuns } from "@/tests/pdf-drawn-runs";
import { textToPdf, textsToPdf } from "./text-to-pdf";
import { MAX_TEXT_PAGES, TOO_MANY_TEXT_PAGES } from "./text-page-ceiling";

const pages = async (bytes: Uint8Array) =>
  (await PDFDocument.load(bytes)).getPageCount();

const LONG = Array.from({ length: 130 }, (_, i) => `alpha line ${i + 1}`).join(
  "\n",
);
const SHORT = "beta first line\nbeta second line";

describe("textsToPdf: one PDF, each file on a fresh page", () => {
  it("page count is the sum of each file's own, and the second file starts on a fresh page", async () => {
    const alone = [
      await pages(await textToPdf(LONG, { title: "alpha" })),
      await pages(await textToPdf(SHORT, { title: "beta" })),
    ];
    // Health: the first file really spans pages, or "fresh page" is vacuous.
    expect(alone[0]).toBeGreaterThan(1);
    const bytes = await textsToPdf([
      { title: "alpha", text: LONG },
      { title: "beta", text: SHORT },
    ]);
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(alone[0]! + alone[1]!);
    const start = drawnRuns(doc, alone[0]!);
    // [heading, footer, ...body]
    expect(start[0]!.text).toBe("beta");
    expect(start[2]!.text).toBe("beta first line");
    const before = drawnRuns(doc, alone[0]! - 1);
    expect(before[0]!.text).toBe("alpha");
    expect(before.map((r) => r.text)).not.toContain("beta first line");
    // The footer counts the whole document.
    const total = alone[0]! + alone[1]!;
    expect(start[1]!.text).toBe(`${alone[0]! + 1} / ${total}`);
  });

  it("keeps the order given", async () => {
    const doc = await PDFDocument.load(
      await textsToPdf([
        { title: "beta", text: SHORT },
        { title: "alpha", text: "alpha only" },
      ]),
    );
    expect(doc.getPageCount()).toBe(2);
    expect(drawnRuns(doc, 0)[0]!.text).toBe("beta");
    expect(drawnRuns(doc, 1)[0]!.text).toBe("alpha");
  });

  it(
    "review of lane w4: the page ceiling holds for the WHOLE document, not each file",
    { timeout: 60_000 },
    async () => {
      // Each file alone is under the ceiling; together they pass it. A
      // per-file check (the mutant the review ran) makes this PDF.
      const perFile = Math.floor(MAX_TEXT_PAGES / 2) + 100;
      expect(perFile).toBeLessThan(MAX_TEXT_PAGES); // health
      expect(perFile * 2).toBeGreaterThan(MAX_TEXT_PAGES); // health
      // "x" then a form feed, once a page; a last form feed adds no page.
      const text = `x${String.fromCharCode(12)}`.repeat(perFile);
      await expect(
        textsToPdf([
          { title: "a", text },
          { title: "b", text },
        ]),
      ).rejects.toThrow(TOO_MANY_TEXT_PAGES);
    },
  );

  it("refuses an empty file instead of making a PDF without it", async () => {
    await expect(
      textsToPdf([
        { title: "alpha", text: "alpha" },
        { title: "empty", text: "  \n" },
      ]),
    ).rejects.toThrow(/Add some text/);
  });
});
