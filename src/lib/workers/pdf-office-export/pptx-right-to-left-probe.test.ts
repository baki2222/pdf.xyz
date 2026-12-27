// @vitest-environment node
// @native-canvas
/**
 * The start-up proof of `pptxRightToLeft` (2026-12-27) and its controls: slides
 * with each line as it is drawn, which every image before the key gives, and
 * files that lost one of the things PowerPoint is told, must each be answered
 * `false` for that reason.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { provesPptxRightToLeft } from "./capability";
import { runPdfOfficeExport, type PdfOfficeExportDeps } from "./engine";
import { scanPdfPages } from "./page-scan";
import { pptxRightToLeftProblem } from "./pptx-right-to-left-probe";
import { asDrawn, docxRightToLeftProbePdf } from "./right-to-left-probe";

const TIMEOUT_MS = 30_000;
const DEPS: PdfOfficeExportDeps = {
  extract: async () => ({
    pageCount: 1,
    pages: [{ pageNumber: 1, text: "نص", characterCount: 2 }],
    text: "نص",
    characterCount: 2,
    hasText: true,
  }),
  scanPages: scanPdfPages,
};
/** The slides of an image from before the key. */
const AS_DRAWN: PdfOfficeExportDeps = {
  ...DEPS,
  scanPages: async (bytes, options) => {
    const scan = await scanPdfPages(bytes, options);
    return {
      ...scan,
      pages: scan.pages.map((page) => ({
        ...page,
        items: page.items.map((item) => {
          if (item.kind !== "text" || !item.fromRight) return item;
          const { fromRight: _side, runs, ...line } = item;
          const { language: _tag, ...style } = runs[0]!;
          const text = asDrawn(runs.map((r) => r.text).join(""));
          return { ...line, runs: [{ ...style, text }] };
        }),
      })),
    };
  },
};

async function slidesOf(deps: PdfOfficeExportDeps): Promise<Uint8Array> {
  const run = await runPdfOfficeExport(
    "pdf-to-powerpoint",
    await docxRightToLeftProbePdf(),
    deps,
  );
  if (!run.ok) throw new Error(`${run.kind}: ${run.message}`);
  return run.output;
}

describe("provesPptxRightToLeft (heartbeat pptxRightToLeft)", () => {
  it(
    "is true for this tree's engine, and its check finds nothing",
    async () => {
      expect(await pptxRightToLeftProblem(await slidesOf(DEPS))).toBeNull();
      await expect(provesPptxRightToLeft(DEPS)).resolves.toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "NEGATIVE: slides from before the key, with each line as it is drawn",
    async () => {
      expect(await pptxRightToLeftProblem(await slidesOf(AS_DRAWN))).toBe(
        "words",
      );
      await expect(provesPptxRightToLeft(AS_DRAWN)).resolves.toBe(false);
    },
    TIMEOUT_MS,
  );

  it("NEGATIVE: no page reader answers false", async () => {
    await expect(
      provesPptxRightToLeft({ ...DEPS, scanPages: undefined }),
    ).resolves.toBe(false);
  });

  it.each<[string, string, (xml: string) => string]>([
    [
      "an amount with two digits the other way round",
      "words",
      (x) => x.replace("1,250.50", "1,250.05"),
    ],
    [
      "a line that runs from the left",
      "side",
      (x) => x.replace(' rtl="1"', ""),
    ],
    [
      "a line held at the left",
      "side",
      (x) => x.replace('algn="r"', 'algn="l"'),
    ],
    [
      "a date in a run in Arabic",
      "date",
      (x) =>
        x.replace(
          /lang="en-US"([^>]*>(?:(?!<a:t>).)*<a:t>15\/01)/s,
          'lang="ar-SA"$1',
        ),
    ],
    [
      "Arabic words in a run in English",
      "date",
      (x) => x.replaceAll('lang="ar-SA"', 'lang="en-US"'),
    ],
    [
      "a sentence that ends somewhere else",
      "edge",
      (x) =>
        x.replace(
          /(<p:sp>(?:(?!<\/p:sp>).)*?<a:off x=")(\d+)("(?:(?!<\/p:sp>).)*توافق)/s,
          (_, a: string, at: string, b: string) =>
            `${a}${Number(at) + 60_000}${b}`,
        ),
    ],
  ])(
    "NEGATIVE: %s",
    async (_, why, edit) => {
      const zip = await JSZip.loadAsync(await slidesOf(DEPS));
      const at = "ppt/slides/slide1.xml";
      const xml = await zip.file(at)!.async("string");
      expect(edit(xml)).not.toBe(xml);
      zip.file(at, edit(xml));
      expect(
        await pptxRightToLeftProblem(
          await zip.generateAsync({ type: "uint8array" }),
        ),
      ).toBe(why);
    },
    TIMEOUT_MS,
  );
});
