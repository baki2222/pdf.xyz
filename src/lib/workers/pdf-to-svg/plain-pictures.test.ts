// @vitest-environment node
/**
 * Which pictures of a PDF are changed before mutool sees them, and that
 * nothing else is. What mutool then makes of them is read from its own files in
 * the image (`./image-proof`, "JPEGs keep the colours").
 */
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { readyForMutool } from "./for-mutool";
import {
  FOUR_INKS_JPEG,
  jpegPicturesPdf,
  TURNED_ROUND_JPEG,
} from "./proof-pictures";

type Dict = Record<string, unknown>;
const withPlainPictures = async (pdf: Uint8Array) =>
  (await readyForMutool(pdf)).pdf;

async function pdfWith(bytes: Uint8Array, dict: Dict, icc?: number) {
  const doc = await PDFDocument.create();
  doc.addPage([100, 100]);
  const profile =
    icc === undefined
      ? undefined
      : doc.context.register(doc.context.stream("profile", { N: icc }));
  const ref = doc.context.register(
    doc.context.stream(bytes, {
      Type: "XObject",
      Subtype: "Image",
      Width: 16,
      Height: 16,
      BitsPerComponent: 8,
      Filter: "DCTDecode",
      ...(profile ? { ColorSpace: ["ICCBased", profile] } : {}),
      ...dict,
    } as never),
  );
  doc.catalog.set(PDFName.of("Picture"), ref);
  return doc.save({ useObjectStreams: false });
}

async function picture(pdf: Uint8Array) {
  const doc = await PDFDocument.load(pdf);
  const stream = doc.catalog.lookup(PDFName.of("Picture"));
  if (!(stream instanceof PDFRawStream)) throw new Error("no picture");
  const get = (key: string) => String(stream.dict.lookup(PDFName.of(key)));
  return { get, bytes: stream.contents };
}

const changes = async (bytes: Uint8Array, dict: Dict, icc?: number) => {
  const pdf = await pdfWith(bytes, dict, icc);
  const out = await withPlainPictures(pdf);
  if (out === pdf) return "as it was";
  return (await picture(out)).get("Filter");
};
const MADE = "[ /DCTDecode /Crypt ]";

describe("the pictures of a PDF for mutool", () => {
  it("changes a JPEG whose colours only the PDF knows", async () => {
    const rgb = TURNED_ROUND_JPEG;
    const cmyk = FOUR_INKS_JPEG;
    const turned = [1, 0, 1, 0, 1, 0];
    expect(await changes(cmyk, { ColorSpace: "DeviceCMYK" })).toBe(MADE);
    expect(await changes(cmyk, {}, 4)).toBe(MADE);
    expect(
      await changes(rgb, { ColorSpace: "DeviceRGB", Decode: turned }),
    ).toBe(MADE);
    expect(
      await changes(rgb, { ColorSpace: ["Lab", { WhitePoint: [1, 1, 1] }] }),
    ).toBe(MADE);
    expect(
      await changes(rgb, { ColorSpace: "DeviceRGB", Mask: [0, 9, 0, 9, 0, 9] }),
    ).toBe(MADE);
  });

  it("leaves every other one, byte for byte", async () => {
    const rgb = TURNED_ROUND_JPEG;
    expect(await changes(rgb, { ColorSpace: "DeviceRGB" })).toBe("as it was");
    expect(await changes(rgb, {}, 3)).toBe("as it was");
    expect(
      await changes(rgb, {
        ColorSpace: "DeviceRGB",
        Decode: [0, 1, 0, 1, 0, 1],
      }),
    ).toBe("as it was");
    // One the PDF names wrongly: read as plain samples it would be a jumble.
    expect(await changes(rgb, { ColorSpace: "DeviceCMYK" })).toBe("as it was");
    expect(
      await changes(new TextEncoder().encode("no JPEG"), {
        ColorSpace: "DeviceCMYK",
      }),
    ).toBe("as it was");
    expect(
      await changes(rgb, {
        ColorSpace: "DeviceCMYK",
        Filter: "FlateDecode",
        Note: "DCTDecode",
      }),
    ).toBe("as it was");
    const none = new TextEncoder().encode("%PDF-1.4 DCTDecode, and no more");
    expect(await withPlainPictures(none)).toBe(none);
  });

  it("gives the picture its true size, and keeps its bytes and other filters", async () => {
    const wrong = await pdfWith(FOUR_INKS_JPEG, {
      ColorSpace: "DeviceCMYK",
      Width: 99,
      Height: 7,
    });
    const { get, bytes } = await picture(await withPlainPictures(wrong));
    expect([get("Width"), get("Height")]).toEqual(["16", "16"]);
    expect(Buffer.from(bytes).equals(FOUR_INKS_JPEG)).toBe(true);
    const two = await pdfWith(FOUR_INKS_JPEG, {
      ColorSpace: "DeviceCMYK",
      Filter: ["ASCII85Decode", "DCTDecode"],
      DecodeParms: [null, { ColorTransform: 0 }],
    });
    const kept = await picture(await withPlainPictures(two));
    expect(kept.get("Filter")).toBe("[ /ASCII85Decode /DCTDecode /Crypt ]");
    expect(kept.get("DecodeParms").replace(/\s+/g, " ")).toBe(
      "[ null << /ColorTransform 0 >> null ]",
    );
  });

  it("changes two of the proof page's three pictures", async () => {
    const text = Buffer.from(
      await withPlainPictures(await jpegPicturesPdf()),
    ).toString("latin1");
    expect(text.match(/\/Crypt\b/g)).toHaveLength(2);
    expect(text.match(/\/DCTDecode\b/g)).toHaveLength(3);
  });
});
