import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  decodePDFRawStream,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mergePdfs } from "./engine";
import { RESIZE_SIZES } from "./resize";
import { MERGE_PAGE_SIZES, makePagesSameSize } from "./merge-same-size";

/**
 * Audit merge-pdf#7 (2026-12-06): Merge PDF's opt-in "Make every page the
 * same size". Merging an A4 file and a US Letter file gives a PDF with two
 * page sizes; with the box ticked every page of the merged file is the size
 * chosen, content scaled to fit. Read from the SAVED bytes: each page's
 * MediaBox, decoded, not the size pdf-lib reports for a page it just made.
 */

const A4 = [595.28, 841.89] as const;
const LETTER = [612, 792] as const;

async function onePage(size: readonly [number, number]) {
  const doc = await PDFDocument.create();
  doc.addPage([size[0], size[1]]);
  return doc.save();
}

/** Every page's MediaBox [x0, y0, x1, y1], read off the saved file. */
async function mediaBoxes(bytes: Uint8Array): Promise<number[][]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((page) => {
    const box = page.node.lookup(PDFName.of("MediaBox"), PDFArray);
    return box
      .asArray()
      .map((v) => Math.round((v as PDFNumber).asNumber() * 100) / 100);
  });
}

const sizeOf = (box: number[]) => [box[2]! - box[0]!, box[3]! - box[1]!];

describe("Merge PDF: make every page the same size (audit merge-pdf#7)", () => {
  it("POSITIVE CONTROL: without the option an A4 and a Letter file keep both sizes", async () => {
    const merged = await mergePdfs([await onePage(A4), await onePage(LETTER)]);
    expect((await mediaBoxes(merged)).map(sizeOf)).toEqual([
      [595.28, 841.89],
      [612, 792],
    ]);
  });

  it("every size the picker offers is Resize PDF's table, in its order (derived)", () => {
    // Health: the table is not empty, so the loop below is not vacuous.
    expect(RESIZE_SIZES.length).toBeGreaterThan(1);
    expect(MERGE_PAGE_SIZES.map((s) => s.id)).toEqual(
      RESIZE_SIZES.map((s) => s.id),
    );
  });

  for (const target of RESIZE_SIZES) {
    it(`${target.label}: every page of an A4 + Letter merge is ${target.label}`, async () => {
      const merged = await mergePdfs([
        await onePage(A4),
        await onePage(LETTER),
      ]);
      const out = await makePagesSameSize(merged, target.id);
      const sizes = (await mediaBoxes(out)).map(sizeOf);
      expect(sizes).toHaveLength(2);
      for (const size of sizes) {
        expect(size[0]).toBeCloseTo(target.size.width, 1);
        expect(size[1]).toBeCloseTo(target.size.height, 1);
      }
    });
  }

  it("a landscape page becomes the chosen portrait size too, its content scaled to fit", async () => {
    const merged = await mergePdfs([
      await onePage(A4),
      await onePage([842, 595]),
    ]);
    const out = await makePagesSameSize(merged, "a4");
    const sizes = (await mediaBoxes(out)).map(sizeOf);
    expect(sizes).toEqual([
      [595.28, 841.89],
      [595.28, 841.89],
    ]);
    // The landscape page's drawing was SCALED (wrapped in one matrix), not
    // cropped to the new box: a 842-wide page on a 595.28-wide sheet draws
    // at 595.28 / 842 of its size.
    const doc = await PDFDocument.load(out);
    const contents = doc.getPage(1).node.Contents();
    const streams =
      contents instanceof PDFArray
        ? contents.asArray().map((ref) => doc.context.lookup(ref))
        : [contents];
    const text = streams
      .map((s) =>
        s instanceof PDFRawStream
          ? Buffer.from(decodePDFRawStream(s).decode()).toString("latin1")
          : "",
      )
      .join("\n");
    const cm = /([\d.]+) 0 0 ([\d.]+) [-\d.]+ [-\d.]+ cm/.exec(text);
    expect(cm, text.slice(0, 200)).not.toBeNull();
    expect(Number(cm![1])).toBeCloseTo(595.28 / 842, 3);
  });

  it("an id that is not offered is refused, not guessed", async () => {
    // 2026-12-12: this typed "tabloid", which was not offered until audit
    // wave 5 (lane w5b) added it to Resize PDF's table, and so to Merge's.
    // The test went red on the merged main, as it should; the example now
    // proves it is not offered instead of assuming so.
    const unknown = "not-a-page-size";
    expect(MERGE_PAGE_SIZES.map((s) => s.id)).not.toContain(unknown);
    const merged = await mergePdfs([await onePage(A4), await onePage(LETTER)]);
    await expect(makePagesSameSize(merged, unknown as never)).rejects.toThrow(
      "Choose one of the page sizes offered.",
    );
  });
});
