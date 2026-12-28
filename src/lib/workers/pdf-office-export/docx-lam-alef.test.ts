// @vitest-environment node
// @native-canvas
/**
 * Lam and alef in the Word file, by the shapes the page draws (2026-12-28):
 * a page with "للاتصال", whose words poppler's answer gives as recorded from
 * LibreOffice, through the engine to the document.
 */
import { describe, expect, it } from "vitest";
import { pageXhtml, readRecording } from "@/tests/flow-recordings";
import { withLamAlefs } from "./docx-lam-alef";
import { readDocxStructure } from "./docx-structure";
import { runPdfOfficeExport } from "./engine";
import { pdfOfficeExportDeps } from "./native";
import { scanPdfPages } from "./page-scan";
import { docxRightToLeftProbePdf } from "./right-to-left-probe";

/** The sentence is drawn with its first word ending at 540, 6 points a sign. */
const line = (...drawn: string[]) => {
  let xMin = 540 - drawn.reduce((w, t) => w + widthOf(t), 3 * drawn.length - 3);
  const words = drawn.map((text) => {
    const word = {
      text,
      xMin,
      xMax: xMin + widthOf(text),
      yMin: 90,
      yMax: 103,
    };
    xMin = word.xMax + 3;
    return word;
  });
  return { words, xMin: words[0]!.xMin, xMax: 540, yMin: 90, yMax: 103 };
};
/** One shape for a lam and alef in "للاتصال", two in its last letters. */
const TO_CALL = "لاصتلال";
const widthOf = (text: string) => 6 * (text === TO_CALL ? 6 : text.length);
const XHTML = (() => {
  const own = line("بتكملا", TO_CALL);
  return pageXhtml({ blocks: [{ ...own, flow: 0, lines: [own] }] });
})();
/** The same letters, the lam and the alef of the second word as `middle`. */
const pdfWith = (middle: string) =>
  docxRightToLeftProbePdf({ sentence: `ل${middle}تصال المكتب`, rows: [] });
const ONE = "\ufefb";

const wordText = async (middle: string) => {
  const run = await runPdfOfficeExport(
    "pdf-to-word",
    await pdfWith(middle),
    pdfOfficeExportDeps(process.env, {
      resolveOnPath: () => true,
      exec: async () => XHTML,
    }),
  );
  if (!run.ok) throw new Error(run.message);
  return (await readDocxStructure(run.output)).blocks
    .flatMap((b) => (b.kind === "p" ? b.runs.map((r) => r.text) : []))
    .join("");
};

/** The same word in a cell of a drawn table: `docxRightToLeftProbePdf`. */
const TABLE_XHTML = (() => {
  const cell = (text: string, xMax: number, baseline: number) => {
    const at = {
      xMin: xMax - widthOf(text),
      xMax,
      yMin: baseline - 10,
      yMax: baseline + 3,
    };
    return { ...at, flow: 0, lines: [{ ...at, words: [{ ...at, text }] }] };
  };
  return pageXhtml({
    blocks: [
      cell(TO_CALL, 540, 100),
      cell("فصولا", 532, 168),
      cell(TO_CALL, 382, 168),
      cell("يسرك", 532, 196),
      cell("980.00", 382, 196),
    ],
  });
})();

describe("a lam and its alef drawn as one shape", () => {
  it("are read in that order in the Word file", async () => {
    // CONTROL: poppler's words alone do not say it.
    const { pages } = await readRecording(XHTML);
    expect(pages[0]!.paragraphs).toEqual([["لالتصال المكتب"]]);
    expect(await wordText(ONE)).toBe("للاتصال المكتب");
  }, 30_000);

  it("are read so in a table the page draws too", async () => {
    const own = `ل${ONE}تصال`;
    const run = await runPdfOfficeExport(
      "pdf-to-word",
      await docxRightToLeftProbePdf({
        sentence: own,
        rows: [
          ["الوصف", own],
          ["كرسي", "980.00"],
        ],
      }),
      pdfOfficeExportDeps(process.env, {
        resolveOnPath: () => true,
        exec: async () => TABLE_XHTML,
      }),
    );
    if (!run.ok) throw new Error(run.message);
    const { blocks } = await readDocxStructure(run.output);
    const table = blocks.find((b) => b.kind === "tbl");
    expect(JSON.stringify(table)).toContain("للاتصال");
    expect(JSON.stringify(blocks)).not.toContain("لالتصال");
  }, 30_000);

  it("where the page has two shapes for them, nothing is changed", async () => {
    const flow = await readRecording(XHTML);
    const scan = await scanPdfPages(await pdfWith("لا"), {
      picturesOnly: true,
    });
    expect(withLamAlefs(flow, scan)).toBe(flow);
  }, 30_000);

  it("only where the shapes say the very letters of the word", async () => {
    const flow = await readRecording(XHTML);
    const scan = await scanPdfPages(await pdfWith(ONE), { picturesOnly: true });
    const read = (
      change: (text: string) => string,
      move: (text: string) => number = () => 0,
    ) => {
      const items = scan.pages[0]!.items.map((item) =>
        item.kind === "text"
          ? {
              ...item,
              shapes: item.shapes?.map(
                ([x, y, t]): [number, number, string] => [
                  x + move(t),
                  y,
                  change(t),
                ],
              ),
            }
          : item,
      );
      const pages = [{ ...scan.pages[0]!, items }];
      return withLamAlefs(flow, { ...scan, pages }).pages[0]!.paragraphs;
    };
    expect(read((t) => t)).toEqual([["للاتصال المكتب"]]);
    expect(read((t) => (t === "ص" ? "ض" : t))).toEqual([["لالتصال المكتب"]]);
    // The very letters, but in another order than poppler has them in.
    expect(
      read(
        (t) => t,
        (t) => (t === "ص" ? 7 : 0),
      ),
    ).toEqual([["لالتصال المكتب"]]);
  }, 30_000);
});
