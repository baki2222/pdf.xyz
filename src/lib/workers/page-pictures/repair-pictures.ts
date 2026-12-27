/**
 * Two things in a PDF that every reader takes in its stride and for which
 * Ghostscript 10.00.0 leaves the picture out, put right for its eyes only.
 * Both are certain, and proved on its own recordings:
 *
 *  - An identity `/Crypt` in a stream's list of filters, in a file that is
 *    not encrypted. It does nothing. A tool that takes a file's lock off
 *    leaves it behind.
 *  - A bare JPEG 2000 codestream of three 8-bit parts with no `/ColorSpace`.
 *    A codestream cannot name its colours; three parts are RGB, which is how
 *    readers show it. One of four parts is not certain, and stays.
 *
 * It parses a visitor's PDF, so it runs in the isolated child.
 */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNull,
  PDFRawStream,
  type PDFObject,
} from "pdf-lib";

const CRYPT = PDFName.of("Crypt");
const JPX = PDFName.of("JPXDecode");

/** A stream's filters, or its parameters, as a list. */
function listOf(dict: PDFDict, key: string): (PDFObject | undefined)[] {
  const value = dict.lookup(PDFName.of(key));
  if (value instanceof PDFArray)
    return Array.from({ length: value.size() }, (_, i) => {
      const item = value.lookup(i);
      return item === PDFNull ? undefined : item;
    });
  return value && value !== PDFNull ? [value] : [];
}

/** Takes the identity `/Crypt` filters out; false when there is none. */
function withoutCrypt(dict: PDFDict): boolean {
  const filters = listOf(dict, "Filter");
  const parms = listOf(dict, "DecodeParms");
  const kept = filters.flatMap((filter, i) => {
    if (filter !== CRYPT) return [i];
    const parm = parms[i];
    const name =
      parm instanceof PDFDict ? parm.lookup(PDFName.of("Name")) : undefined;
    return name === undefined || name === PDFName.of("Identity") ? [] : [i];
  });
  if (kept.length === filters.length) return false;
  const { context } = dict;
  const write = (key: string, values: (PDFObject | undefined)[]) => {
    if (values.some(Boolean))
      dict.set(
        PDFName.of(key),
        context.obj(values.map((value) => value ?? null) as never),
      );
    else dict.delete(PDFName.of(key));
  };
  write(
    "Filter",
    kept.map((i) => filters[i]),
  );
  write(
    "DecodeParms",
    kept.map((i) => parms[i]),
  );
  return true;
}

/**
 * Is this a JPEG 2000 codestream, not a JP2 file, of three unsigned 8-bit
 * parts of full size? Smaller second and third parts are brightness and
 * colour differences, not RGB. (ISO 15444-1, A.5.1: SOC, then SIZ, whose
 * count is at byte 40, then a depth and two steps for each part.)
 */
function threeParts(data: Uint8Array): boolean {
  return (
    data.length > 51 &&
    data[0] === 0xff &&
    data[1] === 0x4f &&
    data[2] === 0xff &&
    data[3] === 0x51 &&
    data[40] === 0 &&
    data[41] === 3 &&
    [42, 45, 48].every(
      (at) => data[at] === 7 && data[at + 1] === 1 && data[at + 2] === 1,
    )
  );
}

/** Gives such a codestream its colours; false when it is none. */
function withColours(stream: PDFRawStream): boolean {
  const { dict } = stream;
  const filters = listOf(dict, "Filter");
  if (
    dict.lookup(PDFName.of("Subtype")) !== PDFName.of("Image") ||
    filters.length !== 1 ||
    filters[0] !== JPX ||
    dict.has(PDFName.of("ColorSpace")) ||
    dict.lookup(PDFName.of("ImageMask"))?.toString() === "true" ||
    !threeParts(stream.contents)
  )
    return false;
  dict.set(PDFName.of("ColorSpace"), PDFName.of("DeviceRGB"));
  dict.set(PDFName.of("BitsPerComponent"), dict.context.obj(8));
  return true;
}

/** The file with both put right, or null when it holds neither. */
export async function repairPictures(
  pdf: Uint8Array,
): Promise<Uint8Array | null> {
  // An encrypted file throws, and goes to Ghostscript as it is: there
  // `/Crypt` may mean something, and its pictures cannot be read here.
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  let changed = false;
  for (const [, object] of doc.context.enumerateIndirectObjects())
    if (object instanceof PDFRawStream) {
      const crypt = withoutCrypt(object.dict);
      if (withColours(object) || crypt) changed = true;
    }
  return changed
    ? doc.save({ useObjectStreams: false, updateFieldAppearances: false })
    : null;
}
