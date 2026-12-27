/**
 * Colours made for print, turned into screen colours before mutool draws
 * (2026-12-27). The image's mutool has no colour profiles and adds four inks up
 * by plain sums: a printer's cyan comes out as 00ffff, a navy almost black.
 * Ghostscript has the profiles.
 *
 * ONLY A PDF THAT PAINTS WITH THEM on a page that will be drawn is taken
 * through it, because Ghostscript writes the whole file anew: it loses shapes
 * far outside the page and moves some text a little. So this file reads first
 * what those pages can paint with. It goes by what their resources declare (a
 * colour space that is named and never used counts), and by the operators in
 * their content.
 *
 * WHEN THE READING HAS TO STOP, the PDF is drawn as it came and the result says
 * so. A colour that is too bright can be seen and is named; a shape Ghostscript
 * lost from a file that never needed it would be neither.
 */
import type { PDFDocument, PDFObject, PDFPage, PDFRawStream } from "pdf-lib";
import type { PrintColours } from "@/lib/jobs/pdf-to-svg-results";
import { withDecodeBudget } from "@/lib/pdf/decode-budget";
import { isName, parseContent } from "@/lib/pdf/editor/content-stream";
import { rethrowIfAttemptAbort } from "../attempt-abort";
import type { PagesWithoutPictures } from "../page-pictures/after-ghostscript";

type Lib = typeof import("pdf-lib");

/** The PDF with every colour a screen's, and what became of its pictures. */
export interface ScreenColours extends PagesWithoutPictures {
  pdf: Uint8Array;
}
/** `pages` will be drawn. Rejects when the PDF could not be made. */
export type ToScreenColours = (
  pdf: Uint8Array,
  pages: readonly number[],
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<ScreenColours>;

const MB = 1024 * 1024;
export const READING_BOUNDS = {
  /** Content of all the pages together, unpacked. */
  bytes: 64 * MB,
  /** Dictionaries and streams looked at. */
  objects: 200_000,
  ms: 10_000,
  now: () => performance.now(),
};
/** Content past this is not parsed: four numbers and a `k` are a yes. */
const PARSED_BYTES = 8 * MB;

class StoppedReading extends Error {}
class Found extends Error {}

const FOUR_INKS = new Set(["DeviceCMYK", "CMYK", "CalCMYK"]);
const NUMBERS_BEFORE = /(?:^|[\0\s\])>])(?:[-+.\d]+[\0\s]+){4}$/;
const isWhite = (byte: number | undefined) =>
  byte === undefined || byte === 0 || (byte >= 9 && byte <= 13) || byte === 32;

/**
 * Could a `k` in here be the operator? It may as well stand in words or in a
 * picture's bytes. `strict`: with its four numbers right before it. Otherwise a
 * number or a comment before it will do, because the parser has the last word.
 */
function mayPaint(content: Buffer, late: () => void, strict: boolean): boolean {
  if (content.includes("CMYK")) return true;
  for (const letter of [0x6b, 0x4b]) {
    let looked = 0;
    for (
      let at = content.indexOf(letter);
      at !== -1;
      at = content.indexOf(letter, at + 1)
    ) {
      if (++looked % 4096 === 0) late();
      const next = content[at + 1];
      if (!isWhite(content[at - 1])) continue;
      if (!isWhite(next) && !"/[(<%".includes(String.fromCharCode(next!)))
        continue;
      const near = content.subarray(Math.max(0, at - 160), at);
      if (strict) {
        if (NUMBERS_BEFORE.test(near.toString("latin1"))) return true;
        continue;
      }
      let last = at - 1;
      while (last >= 0 && isWhite(content[last])) last--;
      if (/[\d.]/.test(String.fromCharCode(content[last] ?? 0))) return true;
      if (near.includes("%")) return true;
    }
  }
  return false;
}

/**
 * A program may write `EI` right after a picture's bytes, and the parser then
 * takes all up to the next one that stands alone for the picture.
 */
function paintsAfterPicture(bytes: Buffer, late: () => void): boolean {
  let end = bytes.indexOf("EI");
  while (end !== -1 && !isWhite(bytes[end + 2]))
    end = bytes.indexOf("EI", end + 1);
  return end !== -1 && mayPaint(bytes.subarray(end + 2), late, true);
}

/** Does this content paint with inks by its own operators? */
export function paintsWithInks(
  content: Buffer,
  late: () => void = () => {},
): boolean {
  const parsed = content.length <= PARSED_BYTES;
  if (!mayPaint(content, late, !parsed)) return false;
  if (!parsed) return true;
  late();
  let ops;
  try {
    ops = parseContent(content);
  } catch {
    // Nested past what the parser can follow.
    return true;
  }
  return ops.some(({ op, args, inline, data }) => {
    if (op === "k" || op === "K") return true;
    if (
      data &&
      paintsAfterPicture(content.subarray(data.start, data.end), late)
    )
      return true;
    const space =
      op === "cs" || op === "CS"
        ? args[0]
        : (inline?.get("CS") ?? inline?.get("ColorSpace"));
    return [space].flat().some((one) => isName(one) && FOUR_INKS.has(one.v));
  });
}

/** The colours a JPEG 2000 names itself: four inks by number, or a profile's. */
function jpxInks(bytes: Uint8Array): boolean {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = head.subarray(0, 64 * 1024).indexOf("colr") + 4;
  if (at < 4 || head.length < at + 7) return false;
  return head[at] === 1
    ? head.readUInt32BE(at + 3) === 12
    : head.toString("latin1", at + 3 + 16, at + 3 + 20) === "CMYK";
}

/**
 * Does this content draw letters as a line (`Tr` 1, 2, 5 or 6)? It may as well
 * stand in words: a yes costs one more drawing, a wrong no the outline.
 */
export function outlinesLetters(
  content: Buffer,
  late: () => void = () => {},
): boolean {
  let looked = 0;
  for (let at = content.indexOf("Tr"); at !== -1;) {
    if (++looked % 4096 === 0) late();
    const before = content.subarray(Math.max(0, at - 40), at);
    const mode = /([-+.\d]{1,9})[\0\s]{1,30}$/.exec(
      before.toString("latin1"),
    )?.[1];
    if (mode && [1, 2, 5, 6].includes(Math.trunc(Number(mode)))) return true;
    at = content.indexOf("Tr", at + 2);
  }
  return false;
}

/** Reads what the pages can paint with; throws {@link Found} at the first ink. */
function readPages(
  lib: Lib,
  doc: PDFDocument,
  pages: readonly number[],
  bounds: typeof READING_BOUNDS,
): { outlines: boolean } {
  const { PDFName, PDFArray, PDFDict, PDFNumber, PDFRawStream, PDFStream } =
    lib;
  const { context } = doc;
  const end = bounds.now() + bounds.ms;
  const late = () => {
    if (bounds.now() > end) throw new StoppedReading();
  };
  const seen = new Set<PDFObject>();
  /** Read last: a colour that is declared is found without unpacking any. */
  const contents: PDFRawStream[][] = [];
  const read = new Set<PDFObject>();

  const real = (value: PDFObject | undefined) => context.lookup(value);
  const dictOf = (value: PDFObject | undefined) => {
    const one = real(value);
    return one instanceof PDFDict
      ? one
      : one instanceof PDFStream
        ? one.dict
        : undefined;
  };
  const at = (value: PDFObject | undefined, key: string) =>
    real(dictOf(value)?.get(PDFName.of(key)));
  const valuesOf = (value: PDFObject | undefined) =>
    (dictOf(value)?.values() ?? []).map(real);
  const nameOf = (value: PDFObject | undefined) => {
    const one = real(value);
    return one instanceof PDFName ? one.decodeText() : "";
  };
  /** True the first time. */
  const enter = (value: PDFObject | undefined): value is PDFObject => {
    if (!value || seen.has(value)) return false;
    seen.add(value);
    if (seen.size > bounds.objects) throw new StoppedReading();
    if (seen.size % 1024 === 0) late();
    return true;
  };

  const space = (value: PDFObject | undefined, depth = 0): void => {
    const one = real(value);
    if (FOUR_INKS.has(nameOf(one))) throw new Found();
    if (!(one instanceof PDFArray) || depth > 8) return;
    const part = (n: number) => (n < one.size() ? one.get(n) : undefined);
    switch (nameOf(part(0))) {
      case "ICCBased": {
        const parts = at(part(1), "N");
        if (parts instanceof PDFNumber && parts.asNumber() === 4)
          throw new Found();
        return;
      }
      case "CalCMYK":
      case "DeviceCMYK":
        throw new Found();
      case "Indexed":
      case "Pattern":
        return space(part(1), depth + 1);
      case "Separation":
      case "DeviceN":
        return space(part(2), depth + 1);
    }
  };

  const content = (value: PDFObject | undefined) => {
    const one = real(value);
    // Pages can share their content; it is read, and counted, once.
    if (!one || read.has(one)) return;
    read.add(one);
    const parts = one instanceof PDFArray ? one.asArray().map(real) : [one];
    const streams = parts.filter((part) => part instanceof PDFRawStream);
    if (streams.length > 0) contents.push(streams);
  };

  // A list, not calls: forms can stand in each other very deeply.
  const waiting: (() => void)[] = [];
  /** A stream of operators, with the resources it brings. */
  const drawing = (value: PDFObject | undefined) => {
    if (!enter(value)) return;
    content(value);
    waiting.push(() => resources(at(value, "Resources")));
  };
  const picture = (value: PDFObject | undefined) => {
    if (!enter(value) || !(value instanceof PDFRawStream)) return;
    const own = at(value, "ColorSpace");
    space(own);
    const filter = at(value, "Filter");
    const filters = filter instanceof PDFArray ? filter.asArray() : [filter];
    if (!own && filters.length === 1 && nameOf(filters[0]) === "JPXDecode")
      if (jpxInks(value.contents)) throw new Found();
  };
  const resources = (value: PDFObject | undefined) => {
    if (!enter(value)) return;
    for (const one of valuesOf(at(value, "ColorSpace"))) space(one);
    for (const one of valuesOf(at(value, "Shading")))
      space(at(one, "ColorSpace"));
    for (const one of valuesOf(at(value, "XObject")))
      (nameOf(at(one, "Subtype")) === "Image" ? picture : drawing)(one);
    for (const one of valuesOf(at(value, "Pattern")))
      if (one instanceof PDFStream) drawing(one);
      else space(at(at(one, "Shading"), "ColorSpace"));
    for (const one of valuesOf(at(value, "Font"))) font(one);
    for (const one of valuesOf(at(value, "ExtGState"))) {
      drawing(at(at(one, "SMask"), "G"));
      const own = at(one, "Font");
      if (own instanceof PDFArray && own.size() > 0) font(real(own.get(0)));
    }
  };
  const font = (value: PDFObject | undefined) => {
    if (nameOf(at(value, "Subtype")) !== "Type3" || !enter(value)) return;
    for (const one of valuesOf(at(value, "CharProcs"))) drawing(one);
    waiting.push(() => resources(at(value, "Resources")));
  };
  const note = (value: PDFObject | undefined) => {
    if (!enter(value)) return;
    const look = at(at(value, "AP"), "N");
    if (look instanceof PDFStream) return drawing(look);
    if (look) return valuesOf(look).forEach(drawing);
    // No look of its own: the reader draws one from these.
    const marks = at(value, "MK");
    for (const list of [
      at(value, "C"),
      at(value, "IC"),
      at(marks, "BG"),
      at(marks, "BC"),
    ])
      if (list instanceof PDFArray && list.size() === 4) throw new Found();
    const words = at(value, "DA");
    if (
      (words instanceof lib.PDFString || words instanceof lib.PDFHexString) &&
      paintsWithInks(Buffer.from(words.asBytes()), late)
    )
      throw new Found();
  };

  for (const number of pages) {
    const { node } = doc.getPage(number - 1);
    waiting.push(() => {
      late();
      content(node.get(PDFName.of("Contents")));
      resources(real(node.getInheritableAttribute(PDFName.of("Resources"))));
      const notes = at(node, "Annots");
      if (notes instanceof PDFArray)
        for (const one of notes.asArray()) note(real(one));
    });
  }
  for (let next = waiting.pop(); next; next = waiting.pop()) next();

  let outlines = false;
  let left = bounds.bytes;
  for (const streams of contents) {
    const parts: Uint8Array[] = [];
    for (const stream of streams) {
      late();
      const bytes = withDecodeBudget(2 * bounds.bytes, () =>
        stream.dict.has(PDFName.of("Filter"))
          ? lib.decodePDFRawStream(stream).getBytes(left + 1)
          : stream.contents,
      );
      left -= bytes.length;
      if (left < 0) throw new StoppedReading();
      parts.push(new Uint8Array(bytes), Uint8Array.of(10));
    }
    const whole = Buffer.concat(parts);
    if (paintsWithInks(whole, late)) throw new Found();
    outlines ||= outlinesLetters(whole, late);
  }
  return { outlines };
}

interface Paints {
  inks: "yes" | "no" | "unknown";
  /** May a letter be drawn as a line? Yes, too, when not all was read. */
  outlines: boolean;
}

async function paintsOf(
  pdf: Uint8Array,
  pages: readonly number[],
  bounds: Partial<typeof READING_BOUNDS> = {},
): Promise<Paints> {
  try {
    const lib = await import("pdf-lib");
    const doc = await opened(lib, pdf);
    return {
      inks: "no",
      ...readPages(lib, doc, pages, { ...READING_BOUNDS, ...bounds }),
    };
  } catch (error) {
    // Past a bound, or something in the file that cannot be read.
    return { inks: error instanceof Found ? "yes" : "unknown", outlines: true };
  }
}

/** Do these pages (1-based) paint with colours made for print? */
export const printColoursIn = async (
  ...asked: Parameters<typeof paintsOf>
): Promise<Paints["inks"]> => (await paintsOf(...asked)).inks;

async function opened(lib: Lib, pdf: Uint8Array): Promise<PDFDocument> {
  const { settlePageTree } = await import("@/lib/pdf/page-tree");
  const doc = await lib.PDFDocument.load(pdf, {
    updateMetadata: false,
    // No pause after every hundred objects: nothing else runs in this process.
    parseSpeed: lib.ParseSpeeds.Fastest,
  });
  settlePageTree(lib, doc);
  return doc;
}

/** Width and height as the page is shown, in points. */
function shownSize(lib: Lib, page: PDFPage): [number, number] {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const side = (at: "x" | "y", by: "width" | "height") => {
    // A box may be written from any of its corners.
    const ends = [media, crop].map((box) =>
      [box[at], box[at] + box[by]].sort((a, b) => a - b),
    );
    return (
      Math.min(ends[0]![1]!, ends[1]![1]!) -
      Math.max(ends[0]![0]!, ends[1]![0]!)
    );
  };
  const unit = page.node.lookup(lib.PDFName.of("UserUnit"));
  const scale = unit instanceof lib.PDFNumber ? unit.asNumber() : 1;
  const size = [side("x", "width") * scale, side("y", "height") * scale];
  if (page.getRotation().angle % 180 !== 0) size.reverse();
  return [size[0]!, size[1]!];
}

/** As many pages, and those that will be drawn as large as they were. */
async function samePages(
  before: Uint8Array,
  after: Uint8Array,
  pages: readonly number[],
): Promise<boolean> {
  const lib = await import("pdf-lib");
  const was = await opened(lib, before);
  const is = await opened(lib, after);
  return (
    was.getPageCount() === is.getPageCount() &&
    pages.every((number) => {
      const old = shownSize(lib, was.getPage(number - 1));
      return shownSize(lib, is.getPage(number - 1)).every(
        (side, n) => Math.abs(side - old[n]!) <= 0.5,
      );
    })
  );
}

/**
 * The PDF for mutool, its print colours turned into screen colours if these
 * pages have any. `printColours` is what the visitor has to be told, if
 * anything.
 */
export async function inScreenColours(
  pdf: Uint8Array,
  pages: readonly number[],
  timeoutMs: number,
  convert: ToScreenColours | undefined,
  signal?: AbortSignal,
): Promise<{
  pdf: Uint8Array;
  printColours?: PrintColours;
  /** May a letter on these pages be drawn as a line? */
  outlines: boolean;
  /** Pages of `pdf` that are without a picture of theirs, or may be. */
  pictures?: PagesWithoutPictures;
}> {
  const { inks, outlines } = await paintsOf(pdf, pages);
  if (inks === "no") return { pdf, outlines };
  if (inks === "unknown") return { pdf, printColours: "unchecked", outlines };
  try {
    if (convert && timeoutMs > 0) {
      const {
        pdf: changed,
        lost,
        unsure,
      } = await convert(pdf, pages, timeoutMs, signal);
      if (await samePages(pdf, changed, pages)) {
        // Asked again: Ghostscript ends well too when some colour stayed.
        const now = await paintsOf(changed, pages);
        return {
          pdf: changed,
          ...(now.inks === "yes" ? { printColours: "kept" as const } : {}),
          outlines: now.outlines,
          ...(lost.length + unsure.length > 0
            ? { pictures: { lost, unsure } }
            : {}),
        };
      }
    }
  } catch (error) {
    rethrowIfAttemptAbort(error);
  }
  return { pdf, printColours: "kept", outlines };
}
