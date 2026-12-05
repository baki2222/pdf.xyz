// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import { imageToMergePdf } from "./merge-images";
import { MAX_IMAGE_BYTES, MAX_IMAGE_MB } from "@/lib/tools/limits";
import {
  MERGE_ACCEPT,
  MERGE_FORMAT_LIST,
  partitionMergeFiles,
} from "./merge-inputs";

/**
 * Merge PDF takes JPG and PNG photos beside PDFs (audit merge-pdf#4): each
 * image becomes a one-page PDF in the browser through Image to PDF's engine,
 * and then joins the list like any other file.
 */

/** A 3 x 2 RGB PNG (red), built by hand so the size is known. */
const PNG_3X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP4z8AAQQxwFgBB0gX7h/C5SAAAAABJRU5ErkJggg==",
  "base64",
);

/** A 1 x 1 baseline JPEG. */
const JPEG_1X1 = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAH/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAEFAqf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAEDAQE/ASP/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oACAECAQE/ASP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAY/Ap//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/IX//2gAMAwEAAgADAAAAEP/EFBQRAQAAAAAAAAAAAAAAAAAAABD/2gAIAQMBAT8QH//EFBQRAQAAAAAAAAAAAAAAAAAAABD/2gAIAQIBAT8QH//EFBABAQAAAAAAAAAAAAAAAAAAARD/2gAIAQEAAT8Qf//Z",
  "base64",
);

async function images(pdf: Uint8Array) {
  const doc = await PDFDocument.load(pdf);
  const out: { w: number; h: number; filter: string }[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    if (obj.dict.get(PDFName.of("Subtype"))?.toString() !== "/Image") continue;
    const n = (k: string) =>
      (obj.dict.get(PDFName.of(k)) as PDFNumber).asNumber();
    out.push({
      w: n("Width"),
      h: n("Height"),
      filter: String(obj.dict.get(PDFName.of("Filter"))),
    });
  }
  return { pages: doc.getPageCount(), images: out };
}

describe("imageToMergePdf", () => {
  it("makes a PNG one page holding one image at the PNG's pixel size", async () => {
    const pdf = await imageToMergePdf({
      name: "photo.png",
      type: "image/png",
      bytes: new Uint8Array(PNG_3X2),
    });
    const read = await images(pdf);
    expect(read.pages).toBe(1);
    expect(read.images.map(({ w, h }) => [w, h])).toEqual([[3, 2]]);
  });

  it("makes a JPEG one page, the JPEG embedded as it is", async () => {
    const pdf = await imageToMergePdf({
      name: "scan.jpg",
      type: "image/jpeg",
      bytes: new Uint8Array(JPEG_1X1),
    });
    const read = await images(pdf);
    expect(read.pages).toBe(1);
    expect(read.images).toEqual([{ w: 1, h: 1, filter: "/DCTDecode" }]);
  });

  it("reads the format from the bytes: a PNG named .jpg still works", async () => {
    const pdf = await imageToMergePdf({
      name: "misnamed.jpg",
      type: "image/jpeg",
      bytes: new Uint8Array(PNG_3X2),
    });
    expect((await images(pdf)).images.map(({ w }) => w)).toEqual([3]);
  });

  it("refuses a photo over Image to PDF's per-image limit, by name, giving the limit", async () => {
    // The merge page states one figure (the file ceiling) and says the
    // refusal gives a photo's lower limit: this holds the message to that.
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1);
    big.set(PNG_3X2.subarray(0, 8));
    await expect(
      imageToMergePdf({ name: "huge.png", type: "image/png", bytes: big }),
    ).rejects.toThrow(`(max ${MAX_IMAGE_MB} MB per image)`);
    await expect(
      imageToMergePdf({ name: "huge.png", type: "image/png", bytes: big }),
    ).rejects.toThrow(/huge\.png.*too large/);
  });

  it("refuses bytes that are not a JPG or PNG, by name", async () => {
    await expect(
      imageToMergePdf({
        name: "fake.png",
        type: "image/png",
        bytes: new TextEncoder().encode("not an image"),
      }),
    ).rejects.toThrow(/fake\.png/);
  });
});

describe("partitionMergeFiles", () => {
  const f = (name: string, type: string, size = 10) => ({ name, type, size });

  it("takes PDFs, JPGs and PNGs, and refuses anything else by name", () => {
    const { accepted, rejected } = partitionMergeFiles([
      f("a.pdf", "application/pdf"),
      f("b.jpg", "image/jpeg"),
      f("c.PNG", ""),
      f("d.docx", ""),
      f("e.webp", "image/webp"),
    ]);
    expect(accepted.map((a) => [a.file.name, a.kind])).toEqual([
      ["a.pdf", "pdf"],
      ["b.jpg", "image"],
      ["c.PNG", "image"],
    ]);
    expect(rejected.map((r) => r.file.name)).toEqual(["d.docx", "e.webp"]);
    for (const r of rejected) expect(r.reason).toContain(MERGE_FORMAT_LIST);
  });

  it("refuses an empty file", () => {
    expect(
      partitionMergeFiles([f("z.png", "image/png", 0)]).rejected,
    ).toHaveLength(1);
  });

  it("offers in the picker exactly the formats the gate takes", () => {
    for (const entry of MERGE_ACCEPT.split(","))
      expect(
        partitionMergeFiles([
          entry.startsWith(".") ? f(`x${entry}`, "") : f("x", entry),
        ]).accepted,
        entry,
      ).toHaveLength(1);
    expect(MERGE_ACCEPT).toContain("application/pdf");
    expect(MERGE_ACCEPT).toContain("image/png");
    expect(MERGE_ACCEPT).toContain("image/jpeg");
  });
});
