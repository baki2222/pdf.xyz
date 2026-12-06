import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { DEFAULT_N_UP_OPTIONS, nUpPdf, representativePageSize } from "./n-up";

/**
 * Audit n-up-pdf#6 (2026-12-06): Auto orientation was decided from the FIRST
 * page alone, so a landscape title page turned every sheet of a portrait
 * document landscape. It now follows the most common page shape. The sheet
 * size is read off the SAVED file.
 */

const PORTRAIT = [595, 842] as const;
const LANDSCAPE = [842, 595] as const;

async function sourcePdf(
  sizes: readonly (readonly [number, number])[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const size of sizes) doc.addPage([size[0], size[1]]);
  return doc.save();
}

async function readOutput(bytes: Uint8Array) {
  const page = (await PDFDocument.load(bytes)).getPage(0);
  return { width: page.getWidth(), height: page.getHeight() };
}

const options = (perSheet: 4) => ({ ...DEFAULT_N_UP_OPTIONS, perSheet });

describe("Auto orientation follows the most common page shape (audit n-up-pdf#6)", () => {
  it("representativePageSize: the most common shape, then its most common size", () => {
    const sizes = [LANDSCAPE, PORTRAIT, PORTRAIT, PORTRAIT].map(
      ([width, height]) => ({ width, height }),
    );
    expect(representativePageSize(sizes)).toEqual({ width: 595, height: 842 });
    expect(
      representativePageSize([
        { width: 600, height: 800 },
        { width: 842, height: 595 },
        { width: 595, height: 842 },
        { width: 595, height: 842 },
      ]),
    ).toEqual({ width: 595, height: 842 });
    // A tie between shapes keeps the first page's.
    expect(
      representativePageSize([
        { width: 842, height: 595 },
        { width: 595, height: 842 },
      ]),
    ).toEqual({ width: 842, height: 595 });
  });

  it("a landscape title page before five portrait pages, 4 per sheet: portrait sheets", async () => {
    const result = await nUpPdf(
      await sourcePdf([
        LANDSCAPE,
        ...Array.from({ length: 5 }, () => PORTRAIT),
      ]),
      options(4),
    );
    expect(result.orientation).toBe("portrait");
    const out = await readOutput(result.bytes);
    expect(out.width).toBeLessThan(out.height);
  });

  it("POSITIVE CONTROL: a mostly landscape deck, portrait cover first: landscape sheets", async () => {
    const result = await nUpPdf(
      await sourcePdf([
        PORTRAIT,
        ...Array.from({ length: 5 }, () => LANDSCAPE),
      ]),
      options(4),
    );
    expect(result.orientation).toBe("landscape");
    const out = await readOutput(result.bytes);
    expect(out.width).toBeGreaterThan(out.height);
  });
});
