// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, PDFName, PDFRawStream, type PDFDict } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { repairPictures } from "./repair-pictures";

const pdf = (name: string) =>
  new Uint8Array(
    readFileSync(
      path.join(
        process.cwd(),
        "src/tests/fixtures/lost-pictures",
        `${name}.pdf`,
      ),
    ),
  );

/** One page's picture, with these bytes and entries of its dictionary. */
async function withPicture(
  entries: Record<string, unknown>,
  data: Uint8Array = new Uint8Array(60).fill(65),
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([100, 100]);
  doc.context.register(
    doc.context.stream(data, {
      Type: "XObject",
      Subtype: "Image",
      Width: 4,
      Height: 5,
      BitsPerComponent: 8,
      ...entries,
    } as never),
  );
  return doc.save({ useObjectStreams: false });
}
async function pictures(bytes: Uint8Array): Promise<PDFRawStream[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.context
    .enumerateIndirectObjects()
    .map(([, object]) => object)
    .filter(
      (object): object is PDFRawStream =>
        object instanceof PDFRawStream &&
        object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"),
    );
}
const entry = (dict: PDFDict, key: string) =>
  dict.lookup(PDFName.of(key))?.toString().replace(/\s+/g, " ");

describe("a filter that does nothing", () => {
  it.each([
    [["Crypt", "DCTDecode"], undefined],
    [
      ["Crypt", "DCTDecode"],
      [{ Name: "Identity" }, null],
    ],
    [
      ["Crypt", "DCTDecode"],
      [{ Type: "CryptFilterDecodeParms", Name: "Identity" }, null],
    ],
    [
      ["DCTDecode", "Crypt"],
      [null, null],
    ],
  ])("%j with %j goes, with its parameters", async (Filter, DecodeParms) => {
    const input = await withPicture({
      Filter,
      ...(DecodeParms ? { DecodeParms } : {}),
    });
    const [before] = await pictures(input);
    const [after] = await pictures((await repairPictures(input))!);
    expect(entry(after!.dict, "Filter")).toBe("[ /DCTDecode ]");
    expect(entry(after!.dict, "DecodeParms")).toBeUndefined();
    expect(after!.contents).toEqual(before!.contents);
  });

  it("the parameters of the filter that stays, stay with it", async () => {
    const input = await withPicture({
      Filter: ["Crypt", "FlateDecode"],
      DecodeParms: [{ Name: "Identity" }, { Predictor: 15 }],
    });
    const [after] = await pictures((await repairPictures(input))!);
    expect(entry(after!.dict, "DecodeParms")).toBe("[ << /Predictor 15 >> ]");
  });

  it("one that names another way to read the bytes stays", async () => {
    expect(
      await repairPictures(
        await withPicture({
          Filter: ["Crypt", "DCTDecode"],
          DecodeParms: [{ Name: "StdCF" }, null],
        }),
      ),
    ).toBeNull();
  });
});

describe("a codestream that does not say its colours", () => {
  it("three parts of eight bits are RGB; nothing else in the file changes", async () => {
    const input = pdf("jpx-rgb");
    const [before] = await pictures(input);
    const [after] = await pictures((await repairPictures(input))!);
    expect(entry(before!.dict, "ColorSpace")).toBeUndefined();
    expect(entry(after!.dict, "ColorSpace")).toBe("/DeviceRGB");
    expect(entry(after!.dict, "BitsPerComponent")).toBe("8");
    expect(after!.contents).toEqual(before!.contents);
  });

  it("four parts are not certain, and stay for the check after Ghostscript", async () => {
    expect(await repairPictures(pdf("jpx-cmyk"))).toBeNull();
  });

  it("one that says them, is a mask or has another depth is left alone", async () => {
    const [stream] = await pictures(pdf("jpx-rgb"));
    const data = stream!.contents;
    // Control: these bytes, as they are, are given their colours.
    const Filter = "JPXDecode";
    expect(await repairPictures(await withPicture({ Filter }, data))).not.toBe(
      null,
    );
    for (const entries of [
      { Filter, ColorSpace: "DeviceRGB" },
      { Filter, ImageMask: true },
      { Filter, Subtype: "Form" },
    ])
      expect(
        await repairPictures(await withPicture(entries, data)),
        JSON.stringify(entries),
      ).toBeNull();
    for (const at of [42, 45, 48]) {
      const deeper = data.slice();
      deeper[at] = 15;
      expect(
        await repairPictures(await withPicture({ Filter }, deeper)),
        String(at),
      ).toBeNull();
    }
  });
});

it("a file with neither is not written anew, and one that is no PDF is an error", async () => {
  expect(await repairPictures(pdf("flate-ok"))).toBeNull();
  expect(await repairPictures(pdf("pred"))).toBeNull();
  await expect(repairPictures(new Uint8Array(9))).rejects.toThrow();
});
