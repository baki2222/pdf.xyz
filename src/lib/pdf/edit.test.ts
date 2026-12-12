import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { PdfEngineError } from "./engine";
import { checkEditImage, editedOutputName, sniffImageFormat } from "./edit";
import { exportEditedPdf } from "./editor-export";
import type { EditorObject } from "./editor/model";
import { swapsAxes } from "./jpeg-orientation";
import { boxOf, drawnImages } from "@/tests/drawn-images";
import { placementMismatches } from "@/tests/exif-display";
import {
  JPEG_30X20_EXIF6,
  JPEG_HEIGHT,
  JPEG_WIDTH,
  jpegWithOrientation,
} from "@/tests/jpeg-fixtures";

/** A blank PDF with the given page sizes (points). */
async function blankPdf(sizes: [number, number][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const [w, h] of sizes) doc.addPage([w, h]);
  return doc.save();
}

// Real 1×1 fixtures that pdf-lib can decode (shared with the image-to-pdf tests).
const PNG_1X1 = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
    "base64",
  ),
);
const JPG_1X1 = Uint8Array.from(
  Buffer.from(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAH/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAEFAqf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/ASP/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/ASP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAY/Ap//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/IX//2gAMAwEAAgADAAAAEP/EFBQRAQAAAAAAAAAAAAAAAAAAABD/2gAIAQMBAT8QH//EFBQRAQAAAAAAAAAAAAAAAAAAABD/2gAIAQIBAT8QH//EFBABAQAAAAAAAAAAAAAAAAAAARD/2gAIAQEAAT8Qf//Z",
    "base64",
  ),
);

/** PNG magic bytes followed by junk: sniffs as PNG but can't be decoded. */
const BROKEN_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0x03,
]);

describe("editedOutputName", () => {
  it("derives the name from the source file", () => {
    expect(editedOutputName("report.pdf")).toBe("report-edited.pdf");
    expect(editedOutputName("")).toBe("document-edited.pdf");
  });
});

describe("sniffImageFormat", () => {
  it("identifies PNG and JPG by magic bytes", () => {
    expect(sniffImageFormat(PNG_1X1)).toBe("png");
    expect(sniffImageFormat(JPG_1X1)).toBe("jpg");
  });

  it("returns null for unsupported or too-short data", () => {
    expect(sniffImageFormat(new TextEncoder().encode("GIF89a..."))).toBeNull();
    expect(sniffImageFormat(Uint8Array.from([0x00, 0x01]))).toBeNull();
    expect(sniffImageFormat(new Uint8Array())).toBeNull();
  });
});

describe("checkEditImage", () => {
  it("accepts a matching, in-budget image", () => {
    expect(checkEditImage("png", PNG_1X1)).toBeNull();
    expect(checkEditImage("jpg", JPG_1X1)).toBeNull();
  });

  it("flags missing bytes", () => {
    expect(checkEditImage("png", new Uint8Array())).toBe("image-missing");
  });

  it("flags unsupported data and a format mismatch", () => {
    expect(
      checkEditImage("png", new TextEncoder().encode("not an image")),
    ).toBe("image-type");
    // Real PNG bytes but declared as a JPG.
    expect(checkEditImage("jpg", PNG_1X1)).toBe("image-type");
  });
});

/*
 * 2026-12-12: the coordinate engine (`editPdf`, `validateEditOps`,
 * `getEditPageSizes`, `checkEditTextFit`) is deleted. No page had called it
 * since Edit PDF moved to the shared editor on 2026-10-24. Its tests went
 * with it, except what the live path did not already hold, ported below to
 * the export the editor's Apply runs. Where the rest now live:
 *  - page sizes and placement on rotated / cropped / offset pages:
 *    editor-export.test.ts and edit-placement.test.ts (readExportFrames);
 *  - an empty list, an object off its page: editor-export.test.ts;
 *  - text no shipped face draws is refused, not exported as question
 *    marks; a file that isn't a PDF: annotate.test.ts (the same export);
 *  - Japanese and the other scripts drawn: unicode-font.test.ts;
 *  - text clipped at a page edge: edit-placement.test.ts, as an OPEN
 *    `it.fails` (the deleted engine refused it; the export does not).
 */

/** One picture object, in the editor's frame (viewer points, y down). */
const picture = (
  bytes: Uint8Array,
  format: "png" | "jpg",
  box: { x: number; y: number; width: number; height: number },
  opacity = 1,
): EditorObject => ({
  id: "img",
  kind: "image",
  page: 0,
  ...box,
  format,
  bytes,
  opacity,
});

describe("Edit PDF's export: pictures", () => {
  it("embeds a PNG and a JPG, keeping the page", async () => {
    const base = await blankPdf([[300, 300]]);
    for (const [bytes, format] of [
      [PNG_1X1, "png"],
      [JPG_1X1, "jpg"],
    ] as const) {
      const out = await exportEditedPdf(base, [
        picture(bytes, format, { x: 10, y: 10, width: 50, height: 50 }),
      ]);
      expect(out.counts.image).toBe(1);
      expect(out.pageCount).toBe(1);
      expect(await drawnImages(out.bytes)).toHaveLength(1);
    }
  });

  it("refuses a picture that passes the sniff but can't be decoded", async () => {
    // Health: the fixture really sniffs as the format it claims.
    expect(sniffImageFormat(BROKEN_PNG)).toBe("png");
    const base = await blankPdf([[300, 300]]);
    const refusal = await exportEditedPdf(base, [
      picture(BROKEN_PNG, "png", { x: 10, y: 10, width: 50, height: 50 }),
    ]).then(
      () => null,
      (e: unknown) => e,
    );
    expect(refusal).toBeInstanceOf(PdfEngineError);
    expect((refusal as Error).message).toBe(
      "An image on page 1 couldn't be decoded as a PNG.",
    );
  });
});

/**
 * An inserted phone photo fills its box upright.
 *
 * The editor sizes the box from `naturalWidth`/`naturalHeight`, which browsers
 * report AFTER applying EXIF Orientation — so a portrait phone photo gets a
 * portrait box. The engine then drew the raw landscape pixels into it:
 * sideways and squeezed. Read back from the saved file, against what the
 * browser shows (`exif-display.ts`). RETARGETED 2026-12-12 from the deleted
 * engine to the editor's export, which draws through the same
 * `drawRasterImage`.
 */
describe("Edit PDF's export: EXIF Orientation of an inserted JPG", () => {
  const PAGE = 300;
  const place = async (bytes: Uint8Array, box: [number, number]) => {
    const base = await blankPdf([[PAGE, PAGE]]);
    // Bottom-left at (40, 50) in the page's content space; the editor
    // stores the box's top-left, y down.
    const result = await exportEditedPdf(base, [
      picture(
        bytes,
        "jpg",
        { x: 40, y: PAGE - 50 - box[1], width: box[0], height: box[1] },
        0.5,
      ),
    ]);
    const drawn = await drawnImages(result.bytes);
    expect(drawn).toHaveLength(1);
    return drawn[0]!;
  };

  it("draws every orientation upright into the box the user placed", async () => {
    for (const o of [1, 2, 3, 4, 5, 6, 7, 8] as const) {
      // The box the editor makes: the DISPLAYED shape, at 4 pt per pixel.
      const shown = swapsAxes(o)
        ? [JPEG_HEIGHT, JPEG_WIDTH]
        : [JPEG_WIDTH, JPEG_HEIGHT];
      const drawn = await place(jpegWithOrientation(o), [
        shown[0]! * 4,
        shown[1]! * 4,
      ]);
      expect(placementMismatches(drawn, o)).toEqual([]);
      const box = boxOf(drawn.ctm);
      expect(box.x0).toBeCloseTo(40, 6);
      expect(box.y0).toBeCloseTo(50, 6);
      expect(box.x1).toBeCloseTo(40 + shown[0]! * 4, 6);
      expect(box.y1).toBeCloseTo(50 + shown[1]! * 4, 6);
      // The opacity the user chose survives the turned path too.
      expect(drawn.fillOpacity).toBe(0.5);
    }
  });

  it("a real writer's Orientation 6 fills a portrait box upright", async () => {
    const drawn = await place(JPEG_30X20_EXIF6, [80, 120]);
    expect(placementMismatches(drawn, 6)).toEqual([]);
  });
});
