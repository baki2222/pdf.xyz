/**
 * What is changed in a PDF before mutool 1.21.1 draws it, because its SVG could
 * not be put right afterwards. The page a viewer shows stays the same.
 *
 *  - Pictures whose colours only the PDF knows: `./plain-pictures`.
 *  - The tile of a repeating pattern. A PDF cuts it to its own box (`BBox`).
 *    mutool neither cuts it nor says where that box was, and an SVG shows only
 *    what lies between the tile's corner and one step from it. So a tile whose
 *    box starts left of its corner lost that part, and one larger than its step
 *    was laid in wrong places. Here the drawing goes into a form with the same
 *    box: a form is always cut, so the box stands in the SVG as a clip, and
 *    `./page-svg` lays the tile again from it.
 *  - A layer's name with a quote in it. mutool puts it in an attribute as it
 *    stands, and a name can then look like the rest of the page (`./scan`).
 */
import type { PDFDocument, PDFObject, PDFRawStream, PDFRef } from "pdf-lib";
import { plainPicture } from "./plain-pictures";

type Lib = typeof import("pdf-lib");

/** Names a PDF must hold for any of it; layers can stand in packed objects. */
const REASONS = ["DCTDecode", "PatternType", "OCG", "ObjStm"].map((name) =>
  Buffer.from(name),
);
const TILE = REASONS[1]!;
const QUOTE = 0x22;

/** What belongs to the pattern and not to its drawing. */
const OF_THE_PATTERN = new Set([
  "Type",
  "Subtype",
  "PatternType",
  "PaintType",
  "TilingType",
  "BBox",
  "XStep",
  "YStep",
  "Matrix",
  "Group",
  "Resources",
]);

/** A tiling pattern's drawing in a form of its own; false when it has no box. */
function cutTile(
  lib: Lib,
  { context }: PDFDocument,
  ref: PDFRef,
  tile: PDFRawStream,
): boolean {
  const { PDFName, PDFNumber, PDFArray, PDFRawStream } = lib;
  const { dict } = tile;
  const box = dict.lookup(PDFName.of("BBox"));
  if (
    !(box instanceof PDFArray) ||
    box.size() !== 4 ||
    !box.asArray().every((n) => context.lookup(n) instanceof PDFNumber)
  )
    return false;
  const form = context.obj({ Type: "XObject", Subtype: "Form", BBox: box });
  const own = dict.get(PDFName.of("Resources"));
  if (own) form.set(PDFName.of("Resources"), own);
  const pattern = context.obj({});
  for (const [key, value] of dict.entries())
    (OF_THE_PATTERN.has(key.decodeText()) ? pattern : form).set(key, value);
  // Steps to the left or down lay the same tiles; an SVG has no such step.
  for (const name of ["XStep", "YStep"].map((key) => PDFName.of(key))) {
    const step = dict.lookup(name);
    if (step instanceof PDFNumber)
      pattern.set(name, PDFNumber.of(Math.abs(step.asNumber())));
  }
  const drawing = context.register(PDFRawStream.of(form, tile.contents));
  pattern.set(
    PDFName.of("Resources"),
    context.obj({ XObject: { T: drawing } }),
  );
  context.assign(
    ref,
    PDFRawStream.of(pattern, new TextEncoder().encode("/T Do")),
  );
  return true;
}

/** A layer whose name has a quote in it gets one that has not. */
function plainName(lib: Lib, object: PDFObject): boolean {
  const { PDFName, PDFDict, PDFString, PDFHexString } = lib;
  if (!(object instanceof PDFDict)) return false;
  if (object.lookup(PDFName.of("Type")) !== PDFName.of("OCG")) return false;
  const name = object.lookup(PDFName.of("Name"));
  if (!(name instanceof PDFString || name instanceof PDFHexString))
    return false;
  // Its bytes, in either way to write one: a long name cannot be decoded, and
  // one that has the byte in another letter only loses a name nobody gets.
  if (!name.asBytes().includes(QUOTE)) return false;
  object.set(PDFName.of("Name"), PDFString.of("Layer"));
  return true;
}

export interface ForMutool {
  /** The same bytes when there was nothing to change. */
  pdf: Uint8Array;
  /** Every repeating pattern's tile is cut to its box. */
  tilesCut: boolean;
}

export async function readyForMutool(pdf: Uint8Array): Promise<ForMutool> {
  const bytes = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength);
  if (!REASONS.some((name) => bytes.includes(name)))
    return { pdf, tilesCut: true };
  try {
    const lib = await import("pdf-lib");
    const { PDFName, PDFNumber, PDFRawStream } = lib;
    const doc = await lib.PDFDocument.load(pdf, {
      updateMetadata: false,
      parseSpeed: lib.ParseSpeeds.Fastest,
    });
    let any = false;
    let tilesCut = true;
    for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
      if (!(object instanceof PDFRawStream)) {
        any = plainName(lib, object) || any;
        continue;
      }
      const kind = object.dict.lookup(PDFName.of("PatternType"));
      if (kind instanceof PDFNumber && kind.asNumber() === 1) {
        const cut = cutTile(lib, doc, ref, object);
        tilesCut &&= cut;
        any ||= cut;
      } else any = plainPicture(lib, object.dict, object.contents) || any;
    }
    return {
      pdf: any
        ? await doc.save({
            useObjectStreams: false,
            addDefaultPage: false,
            updateFieldAppearances: false,
          })
        : pdf,
      tilesCut,
    };
  } catch {
    // A file pdf-lib cannot write anew is drawn as it came.
    return { pdf, tilesCut: !bytes.includes(TILE) };
  }
}
