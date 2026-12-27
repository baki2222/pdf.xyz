// @vitest-environment node
/**
 * What is changed in a PDF before mutool draws it, and that a viewer still
 * shows the same page: pdf.js draws both. The pictures have a file of their own
 * (`./plain-pictures.test.ts`); what mutool makes of all this is read in the
 * image (`./image-proof`).
 */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFString,
  decodePDFRawStream,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { oddLayerPdf } from "./image-proof";
import { readyForMutool } from "./for-mutool";
import { PROOF_TILES, tilesPdf } from "./proof-tiles";

const name = PDFName.of;
const patternsOf = async (pdf: Uint8Array) => {
  const doc = await PDFDocument.load(pdf);
  const all = doc.getPage(0).node.Resources()!.lookup(name("Pattern"), PDFDict);
  return all.values().map((ref) => {
    const stream = doc.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) throw new Error("no stream");
    return stream;
  });
};
const words = (stream: PDFRawStream) =>
  Buffer.from(
    stream.dict.has(name("Filter"))
      ? decodePDFRawStream(stream).decode()
      : stream.contents,
  ).toString("latin1");
const numbers = (dict: PDFDict, key: string) =>
  dict
    .lookup(name(key), PDFArray)
    .asArray()
    .map((n) => Number(String(n)));

describe("a repeating pattern's tile", () => {
  it("is drawn by a form with the tile's own box, so that it is cut", async () => {
    const before = await patternsOf(await tilesPdf());
    const { pdf, tilesCut } = await readyForMutool(await tilesPdf());
    expect(tilesCut).toBe(true);
    const after = await patternsOf(pdf);
    expect(after).toHaveLength(PROOF_TILES.length);
    after.forEach((pattern, n) => {
      const { box, matrix, step } = PROOF_TILES[n]!;
      expect(words(pattern)).toBe("/T Do");
      const form = pattern.dict
        .lookup(name("Resources"), PDFDict)
        .lookup(name("XObject"), PDFDict)
        .lookup(name("T")) as PDFRawStream;
      expect(form.dict.get(name("Subtype"))).toBe(name("Form"));
      expect(form.dict.has(name("Resources"))).toBe(true);
      // The pattern's own place stays with the pattern.
      expect(form.dict.has(name("Matrix"))).toBe(false);
      expect(numbers(form.dict, "BBox")).toEqual([...box]);
      expect(numbers(pattern.dict, "BBox")).toEqual([...box]);
      expect(numbers(pattern.dict, "Matrix")).toEqual([...matrix]);
      expect(words(form)).toBe(words(before[n]!));
      expect(words(form)).toContain(" re f");
      // The proof page has a step of -20: an SVG knows no such step.
      expect(String(pattern.dict.get(name("YStep")))).toBe(String(step));
    });
  });

  it("without a box is left, and that is said", async () => {
    for (const box of [null, [0, 0, 9], ["a", 0, 9, 9]]) {
      const doc = await PDFDocument.load(await tilesPdf());
      for (const [, one] of doc.context.enumerateIndirectObjects())
        if (one instanceof PDFRawStream && one.dict.has(name("PatternType")))
          if (box) one.dict.set(name("BBox"), doc.context.obj(box));
          else one.dict.delete(name("BBox"));
      const pdf = await doc.save({ useObjectStreams: false });
      expect(await readyForMutool(pdf)).toEqual({ pdf, tilesCut: false });
    }
  });

  it("in a file that cannot be read is said to be as it was", async () => {
    const bytes = (text: string) => new TextEncoder().encode(text);
    const tile = bytes("no PDF /PatternType 1");
    expect(await readyForMutool(tile)).toEqual({ pdf: tile, tilesCut: false });
    const picture = bytes("no PDF /DCTDecode");
    expect(await readyForMutool(picture)).toEqual({
      pdf: picture,
      tilesCut: true,
    });
  });
});

describe("a layer's name", () => {
  const namesIn = async (pdf: Uint8Array) =>
    (await PDFDocument.load(pdf)).context
      .enumerateIndirectObjects()
      .flatMap(([, one]) =>
        one instanceof PDFDict && one.get(name("Type")) === name("OCG")
          ? [(one.lookup(name("Name")) as PDFString).decodeText()]
          : [],
      );

  it("with a quote in it is another one, also in packed objects", async () => {
    for (const odd of ['12" pipe', 'x">\n<path d="M0 0"/><g data-name="y']) {
      const pdf = await oddLayerPdf(odd);
      expect(Buffer.from(pdf).includes("/OCG")).toBe(false);
      expect(await namesIn(pdf)).toEqual([odd]);
      expect(await namesIn((await readyForMutool(pdf)).pdf)).toEqual(["Layer"]);
    }
  });

  it("is read whatever its length", async () => {
    const pdf = await oddLayerPdf(`${"n".repeat(900_000)}">\n`);
    expect(await namesIn((await readyForMutool(pdf)).pdf)).toEqual(["Layer"]);
  });

  it("without one stays, and so does the file", async () => {
    const pdf = await oddLayerPdf("Walls & <doors>");
    expect((await readyForMutool(pdf)).pdf).toBe(pdf);
  });
});
