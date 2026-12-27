// @vitest-environment node
// @native-canvas
/**
 * The start-up proof of `docxRightToLeft` (2026-12-27), and its controls: a
 * worker that reads the page as it is drawn, and files that lost one of the
 * things Word is told, must each be answered `false` for that reason.
 *
 * Poppler is not here, and the stand-in for it (`poppler-flow-standin.ts`)
 * takes pdf.js's text, which pdf.js has put in its own order. So the words are
 * made from the signs as the page draws them, which is what poppler gives. The
 * image's poppler answers in the daemon's start-up probe and in
 * `scripts/worker-docx-tables-proof.ts`.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import type { FlowLine, PdfFlowLayout } from "../pdf-text/parse";
import { flowInReadingOrder } from "../pdf-text/reading-flow";
import { flowWithTables } from "../pdf-text/ruled-flow";
import { provesDocxRightToLeft } from "./capability";
import {
  PDF_TO_WORD_TOOL,
  runPdfOfficeExport,
  type PdfOfficeExportDeps,
} from "./engine";
import { type ScannedTextLine, scanPdfPages } from "./page-scan";
import {
  asDrawn,
  DOCX_RIGHT_TO_LEFT_PROBE,
  docxRightToLeftProbePdf,
  docxRightToLeftProblem,
} from "./right-to-left-probe";

const TIMEOUT_MS = 30_000;
/** The page's own font: a sign is 6 points wide at its size, a space 3. */
const wide = (sign: string) => (sign === " " ? 3 : 6);

/** The words of each line as the page draws them, from left to right. */
async function drawnLayout(pdf: Uint8Array): Promise<PdfFlowLayout> {
  const scan = await scanPdfPages(pdf);
  return {
    pageCount: scan.pageCount,
    pages: scan.pages.map(({ pageNumber, items }) => ({
      pageNumber,
      blocks: items
        .filter((i): i is ScannedTextLine => i.kind === "text")
        .map((line) => {
          const [yMin, yMax] = [line.y, line.y + line.height];
          let x = line.x;
          const words = line.runs
            .map((r) => r.text)
            .join("")
            .split(/( )/)
            .flatMap((text) => {
              const xMin = x;
              for (const sign of text) x += wide(sign);
              return text === " " || text === ""
                ? []
                : [{ text, xMin, xMax: x, yMin, yMax }];
            });
          const xMax = x;
          return {
            lines: [{ xMin: line.x, xMax, yMin, yMax, words } as FlowLine],
          };
        }),
    })),
  } as PdfFlowLayout;
}

const DEPS: PdfOfficeExportDeps = {
  extractFlow: async (pdf) => flowInReadingOrder(await drawnLayout(pdf)),
  scanPages: scanPdfPages,
};
const AS_DRAWN: PdfOfficeExportDeps = {
  ...DEPS,
  extractFlow: async (pdf) => flowWithTables(await drawnLayout(pdf)),
};

async function wordOf(deps: PdfOfficeExportDeps): Promise<Uint8Array> {
  const run = await runPdfOfficeExport(
    PDF_TO_WORD_TOOL,
    await docxRightToLeftProbePdf(),
    deps,
  );
  if (!run.ok) throw new Error(`${run.kind}: ${run.message}`);
  return run.output;
}

describe("the probe's page", () => {
  it("draws its first word at the right, and a number from the left", () => {
    expect(asDrawn("\u0627\u0628 12/05 \u062a INV-204.")).toBe(
      ".INV-204 \u062a 12/05 \u0628\u0627",
    );
  });

  it("holds no font but its own, so no image's font can change it", async () => {
    const pdf = await docxRightToLeftProbePdf();
    expect(pdf.length).toBeLessThan(6_000);
    const { pages } = await drawnLayout(pdf);
    const drawn = pages[0]!.blocks.map((b) =>
      b.lines[0]!.words.map((w) => w.text).join(" "),
    );
    const { sentence, rows } = DOCX_RIGHT_TO_LEFT_PROBE;
    expect(drawn).toEqual([sentence, ...rows.flat()].map(asDrawn));
  });
});

describe("provesDocxRightToLeft", () => {
  it(
    "is true for this tree's engine, and its check finds nothing",
    async () => {
      expect(await docxRightToLeftProblem(await wordOf(DEPS))).toBeNull();
      await expect(provesDocxRightToLeft(DEPS)).resolves.toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "NEGATIVE: a reader from before the key, which gives the page as drawn",
    async () => {
      expect(await docxRightToLeftProblem(await wordOf(AS_DRAWN))).toBe(
        "table",
      );
      await expect(provesDocxRightToLeft(AS_DRAWN)).resolves.toBe(false);
    },
    TIMEOUT_MS,
  );

  it.each<[string, string, (xml: string) => string]>([
    [
      "a table that starts at the left",
      "table",
      (x) => x.replace("<w:bidiVisual/>", ""),
    ],
    [
      "a cell with another word",
      "columns",
      (x) => x.replace("1,250.50", "1,250.05"),
    ],
    [
      "a sentence with two words the other way round",
      "text",
      (x) =>
        x.replace(
          "\u062a\u0648\u0627\u0641\u0642 \u0627\u0644\u0634\u0631\u0643\u0629",
          "\u0627\u0644\u0634\u0631\u0643\u0629 \u062a\u0648\u0627\u0641\u0642",
        ),
    ],
    [
      "paragraphs that start at the left",
      "side",
      (x) => x.replaceAll("<w:bidi/>", ""),
    ],
    ["letters in plain runs", "side", (x) => x.replaceAll("<w:rtl/>", "")],
    [
      "a date in a run from the right",
      "date",
      (x) =>
        x.replace(
          /<w:rPr>((?:(?!<w:rPr>).)*)<\/w:rPr>(<w:t[^>]*>15\/01)/,
          "<w:rPr>$1<w:rtl/></w:rPr>$2",
        ),
    ],
  ])(
    "NEGATIVE: %s",
    async (_, why, edit) => {
      const zip = await JSZip.loadAsync(await wordOf(DEPS));
      const xml = await zip.file("word/document.xml")!.async("string");
      expect(edit(xml)).not.toBe(xml);
      zip.file("word/document.xml", edit(xml));
      expect(
        await docxRightToLeftProblem(
          await zip.generateAsync({ type: "uint8array" }),
        ),
      ).toBe(why);
    },
    TIMEOUT_MS,
  );
});
