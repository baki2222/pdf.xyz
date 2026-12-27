// @native-canvas
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { openNodePdf } from "@/lib/workers/pdf-office-export/pdfjs-node";
import { scanPdfPages } from "@/lib/workers/pdf-office-export/page-scan";
import {
  chromeFont,
  dvipsFont,
  dvipsScale,
  ownUnitPdf,
  type OwnFont,
} from "@/tests/own-unit-pdfs";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { exportEditedPdf, readExportFrames } from "../editor-export";
import { openRunStyles } from "./run-styles";
import { placeRuns, textEditFromRun, type TextRun } from "./runs";

/**
 * A changed line in a font with units of its own. A letter the page's font has
 * not got is written in a standard font: as heavy, as slanted and as large as
 * the line it takes the place of. Until 2026-12-27 a bold that Chrome had made
 * itself was replaced by a regular face, and a line of LaTeX's pixel letters
 * by one a hundredth of its size.
 */
let restoreFonts: () => void;
beforeEach(() => {
  restoreFonts = useNodeFontSource();
});
afterEach(() => restoreFonts());

async function runsOf(bytes: Uint8Array): Promise<TextRun[]> {
  const { doc, close } = await openNodePdf(bytes.slice(), {
    maxImageSize: 1e6,
  });
  try {
    const { items } = await (await doc.getPage(1)).getTextContent();
    return placeRuns(
      0,
      items.flatMap((i) => ("str" in i ? [i] : [])),
      (await readExportFrames(bytes))[0]!,
    );
  } finally {
    await close();
  }
}

/** The line that holds `match`, its last word changed for "9 Zebras". */
async function change(bytes: Uint8Array, match: string) {
  const run = (await runsOf(bytes)).find((r) => r.str.includes(match))!;
  const style = (await openRunStyles(bytes)).style(0, run);
  const out = await exportEditedPdf(bytes, [
    textEditFromRun("e", run, style, "9 Zebras"),
  ]);
  const { pages } = await scanPdfPages(out.bytes);
  const written = pages[0]!.items
    .flatMap((i) => (i.kind === "text" ? i.runs : []))
    .find((r) => r.text.includes("Zebras"))!;
  return { style, written, font: out.retext[0]!.font };
}

describe("a changed line in a font with units of its own", () => {
  it("a heading Chrome made bold is written bold, at its size", async () => {
    const { style, written, font } = await change(
      new Uint8Array(
        readFileSync(
          join(
            process.cwd(),
            "src/tests/fixtures/paragraphs/chrome-report.pdf",
          ),
        ),
      ),
      "What we found",
    );
    expect(style).toMatchObject({ bold: true, italic: false });
    expect(style.fontName).not.toBe("an unnamed font");
    expect(font).toContain("Bold");
    expect(written.bold).toBe(true);
    expect(written.size).toBeCloseTo(15, 0);
  });

  it("control: a plain line of such a font is written plain", async () => {
    const bytes = await ownUnitPdf([
      { text: "Hamburg", font: chromeFont(), size: 12, x: 60, y: 700 },
    ]);
    const { style, written } = await change(bytes, "Hamburg");
    expect(style).toMatchObject({ bold: false, italic: false });
    expect(written.bold).toBe(false);
    expect(written.size).toBeCloseTo(12, 5);
  });

  it("slanted glyphs are written in an italic", async () => {
    const bytes = await ownUnitPdf([
      {
        text: "Hamburg",
        font: chromeFont({ lean: 0.3 }),
        size: 12,
        x: 60,
        y: 700,
      },
    ]);
    const { style, written } = await change(bytes, "Hamburg");
    expect(style.italic).toBe(true);
    expect(written.italic).toBe(true);
  });

  it("a line of pixel letters is written as large as it looks", async () => {
    for (const more of [
      {},
      { noBounds: true },
      { unnamed: true },
      { unnamed: true, box: [0, 0, 9e4, 9e4] },
    ] as Partial<OwnFont>[]) {
      const bytes = await ownUnitPdf([
        {
          text: "Hamburg",
          font: { ...dvipsFont(12), bitmap: false, ...more },
          size: 1,
          matrix: dvipsScale(),
          x: 60,
          y: 700,
        },
      ]);
      const { written } = await change(bytes, "Hamburg");
      expect(Math.abs(written.size - 12), JSON.stringify(more)).toBeLessThan(
        more.box ? 3 : 0.6,
      );
    }
  });

  it("a wrong box round the letters does not make the line tiny or huge", async () => {
    for (const box of [
      [0, 0, 1, 1],
      [0, -9e4, 9e4, 9e4],
    ] as const) {
      const font = chromeFont({ box: [...box] });
      const bytes = await ownUnitPdf([
        { text: "Hamburg", font, size: 12, x: 60, y: 700 },
      ]);
      const { written } = await change(bytes, "Hamburg");
      expect(written.size).toBeCloseTo(12, 5);
    }
  });

  it("such a file opens again", async () => {
    const bytes = await ownUnitPdf([
      { text: "Hamburg", font: chromeFont(), size: 12, x: 60, y: 700 },
    ]);
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  });
});
