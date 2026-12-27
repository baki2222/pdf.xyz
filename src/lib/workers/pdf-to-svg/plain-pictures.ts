/**
 * Pictures mutool would hand on wrongly, changed in the PDF first (2026-12-27).
 *
 * It writes a JPEG of the PDF into the SVG as it is. What the PDF says about
 * its colours is then lost: four inks, a spot colour, colours turned round by
 * `/Decode`, a colour that is see-through. A picture stored in any other way is
 * decoded with all of that and written as a PNG. So such a JPEG gets one more
 * filter in the PDF, `/Crypt`, which in a file with no lock does nothing: it is
 * a JPEG no longer, and it comes as a PNG in the page's colours.
 *
 * `./for-mutool` writes the PDF anew. If that fails, mutool gets the file as it
 * was, and the cleaner leaves out a page with a picture in four
 * inks (`./jpeg`). `worker:svg-proof` reads the colours on the image's mutool.
 */
import type { PDFDict, PDFObject } from "pdf-lib";
import { readJpegHead } from "./jpeg";

type Lib = typeof import("pdf-lib");

/** Parts of a colour, and may a browser show them as they are? */
function coloursOf(
  { PDFName, PDFArray, PDFNumber, PDFStream }: Lib,
  space: PDFObject | undefined,
): { parts: number | null; plain: boolean } {
  const list = space instanceof PDFArray ? space : null;
  const name = list ? list.lookup(0) : space;
  const kind = name instanceof PDFName ? name.decodeText() : "";
  switch (kind) {
    case "DeviceGray":
    case "CalGray":
      return { parts: 1, plain: true };
    case "DeviceRGB":
    case "CalRGB":
      return { parts: 3, plain: true };
    case "ICCBased": {
      const profile = list?.lookup(1);
      const n =
        profile instanceof PDFStream
          ? profile.dict.lookup(PDFName.of("N"))
          : undefined;
      const parts = n instanceof PDFNumber ? n.asNumber() : null;
      return { parts, plain: parts === null || parts === 1 || parts === 3 };
    }
    case "DeviceCMYK":
      return { parts: 4, plain: false };
    case "Lab":
      return { parts: 3, plain: false };
    case "Indexed":
    case "Separation":
      return { parts: 1, plain: false };
    case "DeviceN": {
      const inks = list?.lookup(1);
      return {
        parts: inks instanceof PDFArray ? inks.size() : null,
        plain: false,
      };
    }
    default:
      // No colours named, or none this file knows: mutool decides.
      return { parts: null, plain: true };
  }
}

/** Gives this picture the filter that does nothing, if it needs one. */
export function plainPicture(
  lib: Lib,
  dict: PDFDict,
  bytes: Uint8Array,
): boolean {
  const { PDFName, PDFArray, PDFNumber, PDFNull } = lib;
  const get = (key: string) => dict.lookup(PDFName.of(key));
  if (get("Subtype") !== PDFName.of("Image")) return false;
  const filter = get("Filter");
  const filters =
    filter instanceof PDFArray ? filter.asArray() : filter ? [filter] : [];
  const last = filters.at(-1);
  if (!last || dict.context.lookup(last) !== PDFName.of("DCTDecode"))
    return false;

  const { parts, plain } = coloursOf(lib, get("ColorSpace"));
  const decode = get("Decode");
  const turned =
    decode instanceof PDFArray &&
    decode.asArray().some((n, i) => {
      const value = dict.context.lookup(n);
      return value instanceof PDFNumber && value.asNumber() !== i % 2;
    });
  if (plain && !turned && !(get("Mask") instanceof PDFArray)) return false;

  if (filters.length === 1) {
    // Without its JPEG a picture has the size the PDF gives it, so that has to
    // be the true one.
    const head = readJpegHead(bytes);
    if (!head || (parts !== null && parts !== head.components)) return false;
    dict.set(PDFName.of("Width"), PDFNumber.of(head.width));
    dict.set(PDFName.of("Height"), PDFNumber.of(head.height));
  }
  const parms = get("DecodeParms");
  const own =
    parms instanceof PDFArray
      ? parms.asArray()
      : filters.map(() => parms ?? PDFNull);
  dict.set(PDFName.of("BitsPerComponent"), PDFNumber.of(8));
  dict.set(
    PDFName.of("Filter"),
    dict.context.obj([...filters, PDFName.of("Crypt")]),
  );
  dict.set(PDFName.of("DecodeParms"), dict.context.obj([...own, PDFNull]));
  return true;
}
