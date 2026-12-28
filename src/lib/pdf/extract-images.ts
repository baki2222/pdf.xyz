/**
 * True embedded-image extraction from a PDF — this is NOT page rasterization.
 *
 * We walk each page's `/Resources /XObject` dictionary (recursing through Form
 * XObjects) and pull the *original* image streams out at their own embedded,
 * native resolution:
 *
 *  - `DCTDecode` → the stream bytes already ARE a JPEG file, so they're written
 *    verbatim as `.jpg` (byte-for-byte the embedded image — nothing re-encoded).
 *  - `FlateDecode` / `LZWDecode` (± `ASCII85`/`ASCIIHex`/`RunLength`) over
 *    DeviceRGB / DeviceGray / CalRGB / CalGray / ICCBased(N=1|3) at any depth
 *    the format has (1, 2, 4, 8 or 16 bits), or an `Indexed` palette over one
 *    of those → the raw samples are inflated, any Flate predictor is reversed,
 *    palette indices are looked up, and the pixels are re-wrapped losslessly
 *    as a PNG at the image's native size (a 16-bit image as a 16-bit PNG).
 *  - `JPXDecode` (JPEG 2000), `JBIG2Decode`, `CCITTFaxDecode` and CMYK
 *    samples → decoded by the pdf.js already bundled, one image at a time
 *    (`./extract-images-decode`, loaded when the first one is met), and
 *    written as a PNG. What that changes (CMYK becomes RGB, more than 8 bits
 *    becomes 8) is in the image's `note`. Until 2026-12-23 these were
 *    skipped, so many scans gave nothing.
 *    A codec image in a spot colour, Lab or a palette over CMYK is converted
 *    to RGB too, with a note; plain samples in those spaces are skipped.
 *    pdf.js also runs one in CalRGB or CalGray through its calibration, and
 *    that is noted too; plain samples in those two keep their exact values.
 *  - Transparency travels with the pixels: an `/SMask`, a colour-key `/Mask`
 *    array or an explicit stencil `/Mask` becomes the PNG's alpha channel.
 *    Where it cannot be applied (a JPEG keeps its original bytes, or the mask
 *    is pre-blended, a different size, or in a form we don't read), the image
 *    is still extracted, opaque, and carries a `note` saying so.
 *
 * Anything we can't reconstruct faithfully — Separation/DeviceN/Lab samples,
 * palettes over those or over CMYK, custom `/Decode` arrays on RGB, gray and
 * palette samples, stencil image masks, and inline images
 * (`BI … ID … EI` in a content stream) — is reported as *skipped* with a
 * concrete reason instead of being guessed at, rasterized, or silently dropped.
 * No page of the PDF is ever rendered, which is exactly why extracted images
 * keep their real embedded pixels and resolution.
 *
 * DOM-free, so the browser runner and Node unit tests exercise the identical
 * code path.
 */

import * as PdfLib from "pdf-lib";
import {
  PDFArray,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  decodePDFRawStream,
  type PDFObject,
} from "pdf-lib";
import { withDecodeBudget } from "./decode-budget";
import { pdfLoadError } from "./engine";
import type {
  DecodedPicture,
  ImageCodec,
  PdfjsAssets,
  StoredPicture,
} from "./extract-images-decode";
import { nameText } from "./pdf-names";
import { MAX_DECODED_PIXELS } from "./pixel-ceiling";
import { loadPageTree } from "./load-page-tree";

/** Image container we can emit — an original JPEG or a losslessly-wrapped PNG. */
export type ExtractedImageFormat = "jpg" | "png";

export interface ExtractedImage {
  /** Deterministic download name, e.g. `page-001-image-002.png`. */
  name: string;
  /** The image file bytes (a real JPEG or PNG). */
  bytes: Uint8Array;
  format: ExtractedImageFormat;
  /** Native embedded width in pixels (from the image's own `/Width`). */
  width: number;
  /** Native embedded height in pixels (from the image's own `/Height`). */
  height: number;
  /** 1-based page the image was first found on. */
  page: number;
  /** Human colour-space label, e.g. `DeviceRGB`, `ICCBased(3)`, `CMYK (JPEG)`. */
  colorSpace: string;
  /**
   * Set when the file differs from what the PDF stores or shows: transparency
   * that could not be carried over, a JPEG the page draws inverted, CMYK
   * turned into RGB, a depth cut to 8 bits. This is NOT a skip: the image was
   * extracted, so it is never also counted in `skipped`.
   */
  note?: string;
}

export interface SkippedImage {
  /** 1-based page the image was found on. */
  page: number;
  /** Concrete, honest reason we didn't extract it. */
  reason: string;
  /** The stream's filter chain, e.g. `JPXDecode` or `FlateDecode`. */
  filter: string;
}

export interface ExtractImagesResult {
  /** Every image we could faithfully recover, in page + resource order. */
  images: ExtractedImage[];
  /** Images we found but deliberately did not extract, each with a reason. */
  skipped: SkippedImage[];
  /** Number of pages scanned. */
  pageCount: number;
}

/** Decode filters that produce pixel samples (i.e. are not an image codec). */
const PIXEL_FILTERS = new Set([
  "FlateDecode",
  "LZWDecode",
  "ASCII85Decode",
  "ASCIIHexDecode",
  "RunLengthDecode",
]);

/**
 * Guard against pathological dimensions blowing up memory (100 megapixels) —
 * the one figure every in-browser decoder of a stranger's pixels shares.
 */
const MAX_PIXELS = MAX_DECODED_PIXELS;

/** Deepest Form-XObject nesting we'll follow (cycle / runaway guard). */
const MAX_XOBJECT_DEPTH = 24;

/**
 * How much of one content stream the inline-image scan decodes (CO-07: a 2 KB
 * stream inflated to 1 GiB here, to look for `BI` operators). Inline images
 * are small by rule (the spec advises under 4 KB) and only REPORTED, never
 * extracted; 64 MiB is a page of vector content far denser than any real
 * one. Past it the page is reported as not fully checked.
 */
const INLINE_SCAN_BYTES = 64 * 1024 * 1024;

/**
 * How much content the inline-image scan decodes for one extraction, in all.
 * The per-stream cap alone let N distinct streams of 60 MiB each (568 bytes
 * apiece, chained Flate) cost N x 60 MiB of inflate: a time bomb. Four
 * streams at the per-stream cap; past it the remaining streams are reported
 * as not checked, never refused. The legit corpus's largest stream is 1 MB.
 */
const INLINE_SCAN_TOTAL_BYTES = 4 * INLINE_SCAN_BYTES;
/** The total as the copy states it: MB of 1e6, never more than is true. */
const INLINE_SCAN_TOTAL_MB = INLINE_SCAN_TOTAL_BYTES / (1024 * 1024);

/**
 * A decode asked for N bytes stops after the block that crosses N, and that
 * block may overshoot. zlib's blocks hold at most 16,384 symbols of up to 258
 * bytes (about 4 MiB); 16 MiB, or an eighth of the request when larger,
 * leaves room for encoders with bigger blocks. Only the budget grows by it,
 * never what is kept.
 */
const decodeSlack = (bytes: number) =>
  Math.max(16 * 1024 * 1024, Math.ceil(bytes / 8));

/**
 * The first `max` decoded bytes of `stream`, and whether there is more. A
 * stream that only ends past the budget reads as `null` (not decodable here).
 */
function decodePrefix(
  stream: PDFRawStream,
  max: number,
): { data: Uint8Array; more: boolean } | null {
  try {
    return withDecodeBudget(max + decodeSlack(max), () => {
      const decoded = decodePDFRawStream(stream);
      // Clamped only when asked for (`forceClamped`); a plain view here.
      const data = decoded.getBytes(max) as Uint8Array;
      if (data.length < max) return { data, more: false };
      let more: boolean;
      try {
        more = decoded.getByte() !== -1;
      } catch {
        more = true;
      }
      return { data, more };
    });
  } catch {
    return null;
  }
}

/**
 * Extract every embedded raster image we can faithfully recover from a PDF,
 * reporting the rest as skipped-with-reason. Purely structural: it reads image
 * XObject streams and never renders a page. `assets` is for Node tests, where
 * pdf.js's decoders are not at the app's own URL.
 */
export async function extractPdfImages(
  pdfBytes: Uint8Array,
  { assets }: { assets?: PdfjsAssets } = {},
): Promise<ExtractImagesResult> {
  // `./page-tree`, requested WITH the parse, not after it: chained awaits made each lazy chunk a round trip of its own (pre-hydration-upload e2e, 2026-11-08).
  const tree = loadPageTree();
  tree.catch(() => {});
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdfBytes, { throwOnInvalidObject: false });
  } catch (err) {
    throw await pdfLoadError(err, pdfBytes);
  }
  // The same page-tree check as `loadPdf` (`./page-tree`).
  await (await tree).assertPageTree(doc, PdfLib);
  const pages = doc.getPages();
  const pageCount = pages.length;

  const images: ExtractedImage[] = [];
  const skipped: SkippedImage[] = [];
  // Dedupe by indirect-object tag so an image (or form) reused across pages is
  // handled exactly once, attributed to the first page it appears on.
  const seen = new Set<string>();
  const decoder = pictureDecoder(assets);
  // Per-page running image counter, so names are contiguous within a page.
  const perPage = new Map<number, number>();
  let maxSeq = 0;

  // Collected as raw records first; download names need totals for zero-pad
  // width, which we only know once every page has been scanned.
  interface RawRecord {
    page: number;
    seq: number;
    bytes: Uint8Array;
    format: ExtractedImageFormat;
    width: number;
    height: number;
    colorSpace: string;
    note?: string;
  }
  const records: RawRecord[] = [];

  const emit: EmitFn = (
    page,
    bytes,
    format,
    width,
    height,
    colorSpace,
    note,
  ) => {
    const seq = (perPage.get(page) ?? 0) + 1;
    perPage.set(page, seq);
    if (seq > maxSeq) maxSeq = seq;
    records.push({
      page,
      seq,
      bytes,
      format,
      width,
      height,
      colorSpace,
      ...(note ? { note } : {}),
    });
  };

  const skip = (page: number, filter: string, reason: string) => {
    skipped.push({ page, reason, filter });
  };

  // Inline images live in content streams, not in /XObject resources, so the
  // resource walk alone cannot see them. Each one found is reported as skipped:
  // a page (or form) whose only images are inline would otherwise read as
  // "this PDF has no images".
  let scanLeft = INLINE_SCAN_TOTAL_BYTES;
  const scanContent = (streams: PDFObject | undefined, page: number) => {
    for (const stream of contentStreams(streams, doc.context, seen)) {
      if (scanLeft <= 0) {
        skip(
          page,
          normalizeFilters(stream.dict).join(", ") || "(none)",
          "Too much page content in this PDF to check this page for inline images",
        );
        continue;
      }
      const max = Math.min(INLINE_SCAN_BYTES, scanLeft);
      const prefix = decodePrefix(stream, max);
      // A stream that could not be decoded still cost up to `max` to try.
      scanLeft -= prefix ? prefix.data.length : max;
      if (!prefix) continue;
      const { data, more } = prefix;
      if (more) {
        // Say which cap bit: a stream under the per-stream cap that met the
        // end of the file's total is not "too large" (l01#11).
        skip(
          page,
          normalizeFilters(stream.dict).join(", ") || "(none)",
          max < INLINE_SCAN_BYTES
            ? `Partly checked for inline images: earlier pages used this file's ${INLINE_SCAN_TOTAL_MB} MB check allowance`
            : "Page content too large to check for inline images",
        );
      }
      for (const inline of findInlineImages(data)) {
        skip(
          page,
          inline.filter,
          inline.stencil
            ? "Stencil image mask (not a standalone image)"
            : "Inline image (not yet supported)",
        );
      }
    }
  };

  const walk = async (
    resources: PDFDict | undefined,
    page: number,
    depth: number,
  ): Promise<void> => {
    if (!resources || depth > MAX_XOBJECT_DEPTH) return;
    const xobjects = resources.lookupMaybe(PDFName.of("XObject"), PDFDict);
    if (!xobjects) return;
    for (const [key] of xobjects.entries()) {
      const rawValue = xobjects.get(key);
      const dedupeKey =
        rawValue instanceof PDFRef ? rawValue.tag : `${page}:${key.asString()}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const obj = xobjects.lookup(key);
      if (!(obj instanceof PDFRawStream)) continue;
      const subtype = obj.dict.lookup(PDFName.of("Subtype"));
      if (subtype === PDFName.of("Image")) {
        // One at a time: a decoded scan page can be hundreds of MB.
        await handleImage(obj, page, emit, skip, decoder);
      } else if (subtype === PDFName.of("Form")) {
        scanContent(obj, page);
        const formResources = obj.dict.lookupMaybe(
          PDFName.of("Resources"),
          PDFDict,
        );
        await walk(formResources, page, depth + 1);
      }
    }
  };

  for (const [i, page] of pages.entries()) {
    await walk(page.node.Resources(), i + 1, 0);
    scanContent(page.node.get(PDFName.of("Contents")), i + 1);
  }

  const pageWidth = Math.max(3, String(pageCount).length);
  const imageWidth = Math.max(3, String(maxSeq).length);
  for (const r of records) {
    images.push({
      name: `page-${pad(r.page, pageWidth)}-image-${pad(r.seq, imageWidth)}.${r.format}`,
      bytes: r.bytes,
      format: r.format,
      width: r.width,
      height: r.height,
      page: r.page,
      colorSpace: r.colorSpace,
      ...(r.note ? { note: r.note } : {}),
    });
  }

  return { images, skipped, pageCount };
}

type EmitFn = (
  page: number,
  bytes: Uint8Array,
  format: ExtractedImageFormat,
  width: number,
  height: number,
  colorSpace: string,
  note?: string,
) => void;
type SkipFn = (page: number, filter: string, reason: string) => void;

/** Decide what to do with one image XObject: extract it, or skip with a reason. */
async function handleImage(
  stream: PDFRawStream,
  page: number,
  emit: EmitFn,
  skip: SkipFn,
  decoder: PictureDecoder,
): Promise<void> {
  const dict = stream.dict;
  const filters = normalizeFilters(dict);
  const filterLabel = filters.length ? filters.join(", ") : "(none)";

  // Stencil masks are 1-bit paint masks, not standalone images.
  const imageMask = dict.lookup(PDFName.of("ImageMask"));
  if (imageMask && imageMask.toString() === "true") {
    skip(page, filterLabel, "Stencil image mask (not a standalone image)");
    return;
  }

  const width = numberOf(dict, "Width");
  const height = numberOf(dict, "Height");
  if (width < 1 || height < 1) {
    skip(page, filterLabel, "Missing or invalid dimensions");
    return;
  }

  const codec = filters.length ? filters[filters.length - 1] : undefined;

  // ── JPEG: the stream already holds a complete JPEG file. ──
  if (codec === "DCTDecode") {
    const jpeg = codecBytesFromChain(stream, filters);
    if (!jpeg) {
      skip(page, filterLabel, "JPEG behind an unsupported filter chain");
      return;
    }
    const label = jpegColorLabel(dict);
    // The JPEG is kept byte-for-byte, and a JPEG has no alpha channel, so a
    // mask beside it cannot travel with it. Say so, rather than hand over an
    // opaque image as if it were the whole picture.
    const masked =
      dict.lookup(PDFName.of("SMask")) instanceof PDFRawStream ||
      dict.lookup(PDFName.of("Mask")) !== undefined;
    // The same bytes, so the same caveat when the page draws them remapped:
    // a /Decode applies to a DCT image too, and an inverting one makes the
    // saved file a negative of what the page shows (audit #44). Checked HERE,
    // because the pixel images' /Decode check below is never reached by a
    // JPEG.
    const notes = [
      masked
        ? noTransparency(
            "a JPEG is saved exactly as embedded and cannot carry the PDF's separate mask",
          )
        : undefined,
      jpegDecodeNote(dict, jpeg),
    ].filter((note) => note !== undefined);
    emit(
      page,
      jpeg,
      "jpg",
      width,
      height,
      label,
      notes.length ? notes.join("; ") : undefined,
    );
    return;
  }

  // The ceiling guards DECODING, so it sits below the JPEG branch, which
  // copies bytes and decodes nothing: a 12000×9000 scan JPEG used to be
  // skipped as "too large" for memory it never needed (audit #44).
  if (width * height > MAX_PIXELS) {
    skip(page, filterLabel, `Image too large to process (${width}×${height})`);
    return;
  }

  // ── The other image codecs, decoded by pdf.js. ──
  if (
    codec === "JPXDecode" ||
    codec === "CCITTFaxDecode" ||
    codec === "JBIG2Decode"
  ) {
    const decoded = await decodeCodecImage(
      stream,
      filters,
      codec,
      width,
      height,
      decoder,
    );
    if (typeof decoded === "string") {
      skip(page, filterLabel, decoded);
      return;
    }
    const { picture, label, notes } = decoded;
    const png = finishPng(
      picture,
      codecTransparency(dict, picture, CODEC_NAME[codec]),
    );
    if (png.note) notes.push(png.note);
    emit(
      page,
      png.bytes,
      "png",
      picture.width,
      picture.height,
      label,
      notes.length ? notes.join("; ") : undefined,
    );
    return;
  }
  if (codec && !PIXEL_FILTERS.has(codec)) {
    skip(page, filterLabel, `Unsupported filter: ${codec}`);
    return;
  }

  // ── Pixel image (Flate/LZW/RunLength/ASCII or uncompressed). ──
  const color = classifyColorSpace(dict);
  if (color.kind === "unsupported") {
    skip(
      page,
      filterLabel,
      color.reason ?? `Unsupported colour space: ${color.label}`,
    );
    return;
  }

  const bpc = numberOf(dict, "BitsPerComponent");
  const depthOk =
    bpc === 1 ||
    bpc === 2 ||
    bpc === 4 ||
    bpc === 8 ||
    (bpc === 16 && color.kind !== "indexed");
  if (!depthOk) {
    skip(page, filterLabel, `Unsupported ${bpc}-bit ${color.label} image`);
    return;
  }

  const decodeArray = dict.lookup(PDFName.of("Decode"));
  if (
    decodeArray instanceof PDFArray &&
    // pdf.js applies a CMYK image's own array as it converts it, below.
    color.kind !== "cmyk" &&
    !isDefaultDecode(decodeArray, color, bpc)
  ) {
    // A custom /Decode remaps sample values (e.g. inverts); honouring it is out
    // of scope, so skip rather than emit wrong colours. The DEFAULT array is
    // the identity and is accepted: some writers spell it out.
    skip(page, filterLabel, "Custom /Decode array is not supported");
    return;
  }

  const packed = decodeSamples(stream, width, height, color.channels, bpc);
  if (typeof packed === "string") {
    skip(page, filterLabel, packed);
    return;
  }

  // Raw component values, one byte each: what a colour-key /Mask compares
  // against (for a palette image that is the INDEX, not the looked-up colour).
  const raw = () =>
    bpc === 8
      ? packed
      : unpackSamples(packed, width, height, color.channels, bpc);

  const notes: string[] = [];
  let kind: OpaqueKind;
  let pixels: Uint8Array;
  if (color.kind === "indexed") {
    pixels = expandPalette(raw(), color.palette);
    kind = color.palette.baseChannels === 3 ? "rgb8" : "gray8";
  } else if (color.kind === "cmyk") {
    // The samples go in inflated and measured, never as the PDF's own stream:
    // pdf.js inflates without a limit.
    const picture = await decoder("pdfjs", (decode, assets) =>
      decode.decodePicture(
        {
          context: dict.context,
          width,
          height,
          data: packed,
          bitsPerComponent: bpc,
          colorSpace: dict.lookup(PDFName.of("ColorSpace")),
          ...(decodeArray ? { decode: decodeArray } : {}),
        },
        assets,
      ),
    );
    if (picture === "not-loaded") {
      skip(page, filterLabel, DECODER_NOT_LOADED);
      return;
    }
    if (!picture || picture.kind === "rgba8") {
      skip(page, filterLabel, "CMYK image could not be converted to RGB");
      return;
    }
    ({ kind, pixels } = picture);
    notes.push(CMYK_NOTE);
    if (bpc > 8) notes.push(depthNote(bpc));
  } else if (bpc === 8 || bpc === 16) {
    pixels = packed;
    kind = `${color.kind}${bpc}`;
  } else if (bpc === 1 && color.kind === "gray") {
    pixels = packed;
    kind = "gray1";
  } else {
    // 1, 2 and 4 bits all divide 255 exactly, so widening to 8 is lossless.
    const step = 255 / ((1 << bpc) - 1);
    pixels = Uint8Array.from(raw(), (v) => v * step);
    kind = `${color.kind}8`;
  }

  const png = finishPng(
    { width, height, kind, pixels },
    readTransparency(dict, width, height, color, bpc, raw),
  );
  if (png.note) notes.push(png.note);
  emit(
    page,
    png.bytes,
    "png",
    width,
    height,
    color.label,
    notes.length ? notes.join("; ") : undefined,
  );
}

/** Encode pixels as a PNG, with the alpha channel the PDF gives them. */
function finishPng(
  picture: Pick<DecodedPicture, "width" | "height" | "pixels"> & {
    kind: OpaqueKind | "rgba8";
  },
  transparency: Transparency,
): { bytes: Uint8Array; note?: string } {
  const { width, height } = picture;
  let { pixels } = picture;
  let kind: PngKind = picture.kind;
  if (transparency.alpha && kind !== "rgba8") {
    if (kind === "gray1") {
      // PNG has no 1-bit gray+alpha, so widen the bitmap to 8-bit first.
      pixels = Uint8Array.from(
        unpackSamples(pixels, width, height, 1, 1),
        (v) => (v ? 255 : 0),
      );
      kind = "gray8";
    }
    const wide = kind === "rgb16" || kind === "gray16";
    pixels = interleaveAlpha(
      pixels,
      (kind === "rgb8" || kind === "rgb16" ? 3 : 1) * (wide ? 2 : 1),
      transparency.alpha,
      // 8-bit alpha v is v * 257 at 16 bits: the same byte, twice.
      wide ? 2 : 1,
    );
    kind = ALPHA_KIND[kind];
  }
  return {
    bytes: encodePng(width, height, kind, pixels),
    ...(transparency.note ? { note: transparency.note } : {}),
  };
}

// ─────────────────────── Images pdf.js decodes for us ────────────────────────

/** Each codec as the page names it, in a skip reason and in a note. */
const CODEC_NAME: Record<ImageCodec, string> = {
  JPXDecode: "JPEG 2000",
  JBIG2Decode: "JBIG2",
  CCITTFaxDecode: "CCITT fax",
};

/**
 * The one reason that is about the reader's connection and not the picture:
 * trying again can bring the image back, so it says so. Another scan of the
 * same file is enough: until 2026-12-23 it asked for a reload, because pdf.js
 * kept a failed worker or decoder for as long as the page lived, and both are
 * asked for anew now (`./pdfjs-worker`, `./pdfjs-parts`; held by the e2e).
 */
export const DECODER_NOT_LOADED =
  "The decoder this image needs did not load: check your connection and try again";

type DecodeModule = typeof import("./extract-images-decode");
/** What an image needs fetched: pdf.js alone, or a codec's own file as well. */
type DecoderFile = "pdfjs" | "openjpeg" | "jbig2";
type PictureDecoder = <T>(
  needs: DecoderFile,
  read: (decode: DecodeModule, assets?: PdfjsAssets) => Promise<T>,
) => Promise<T | "not-loaded">;

/**
 * One run's way to the decode chunk and pdf.js, both fetched mid-run. When
 * either does not arrive, only the images that need it are lost: until
 * 2026-12-23 the failure escaped, and a dropped connection cost the PDF's
 * JPEGs too. A file that failed once is not asked for again in the same run,
 * so a long scan does not wait out a dead connection once per page.
 */
function pictureDecoder(assets: PdfjsAssets | undefined): PictureDecoder {
  const down = new Set<DecoderFile>();
  return async (needs, read) => {
    if (down.has("pdfjs") || down.has(needs)) return "not-loaded";
    try {
      const got = await read(await import("./extract-images-decode"), assets);
      if (got === "not-loaded") down.add(needs);
      return got;
    } catch {
      down.add("pdfjs");
      return "not-loaded";
    }
  };
}

const CMYK_NOTE =
  "Converted from CMYK to RGB for the PNG, so its colours can differ from print and from other viewers";

/** Lab, Separation, DeviceN, CalRGB, and palettes over them or over CMYK. */
const spaceNote = (label: string) =>
  `Converted from ${label} to RGB for the PNG, so its colours can differ from print and from other viewers`;

/** CalGray, or a CalRGB palette of grays: the PNG is gray and not RGB. */
const grayNote = (label: string) =>
  `Converted from ${label} to plain gray for the PNG, so its shades can differ from print and from other viewers`;

/** The CIE spaces pdf.js converts by formula, and their channel counts. */
const CIE_CHANNELS: Record<string, number> = { CalGray: 1, CalRGB: 3, Lab: 3 };

/**
 * The channels of the CIE space pdf.js converts `cs` through, or 0 when it
 * uses none: `cs` itself, a palette's base, or a profile's /Alternate, which
 * pdf.js reads in place of the profile when the channel counts agree. Ask only
 * about a space pdf.js has parsed: one that refers to itself would never end.
 */
function cieChannels(cs: PDFObject | undefined): number {
  if (!(cs instanceof PDFArray)) return 0;
  const head = cs.lookup(0);
  const family = head instanceof PDFName ? nameStr(head) : "";
  if (family === "Indexed" || family === "I") return cieChannels(cs.lookup(1));
  if (family !== "ICCBased") return CIE_CHANNELS[family] ?? 0;
  const profile = cs.lookup(1);
  if (!(profile instanceof PDFRawStream)) return 0;
  const channels = cieChannels(profile.dict.lookup(PDFName.of("Alternate")));
  return channels === numberOf(profile.dict, "N") ? channels : 0;
}

const depthNote = (bits: number) =>
  `Saved at 8 bits per channel; the PDF stores ${bits}`;

/** A fax decoder fills what it cannot read with white, and reports nothing. */
const FLAT_NOTE =
  "Every pixel came out the same colour: the picture may really be blank, or its data may be damaged";

/**
 * Group 4 fax data ends with a marker unless the PDF says it has none
 * (ISO 32000-1, 7.4.6, /EndOfBlock), so data without it was probably cut
 * short, and what is missing comes out as a solid area. Damage in the MIDDLE
 * leaves no sign at all, which is why the page does not promise to catch it.
 */
const CUT_NOTE =
  "Its fax data has no end marker and may be cut off: check that the bottom of the picture is not missing";

/** Whether Group 4 data that should end with its marker, EOFB, does not. */
function looksCutOff(data: Uint8Array, parms: PDFDict | undefined): boolean {
  const k = parms?.lookup(PDFName.of("K"));
  if (!(k instanceof PDFNumber) || k.asNumber() >= 0) return false;
  if (parms?.lookup(PDFName.of("EndOfBlock"))?.toString() === "false")
    return false;
  // 24 bits at any bit offset, with room for the padding some writers add.
  let window = 0;
  for (const byte of data.subarray(-32))
    for (let bit = 7; bit >= 0; bit--) {
      window = ((window << 1) | ((byte >> bit) & 1)) & 0xffffff;
      if (window === 0x001001) return false;
    }
  return true;
}

/** Decode a JPEG 2000, JBIG2 or CCITT image, or say why it was skipped. */
async function decodeCodecImage(
  stream: PDFRawStream,
  filters: string[],
  codec: ImageCodec,
  width: number,
  height: number,
  decoder: PictureDecoder,
): Promise<
  { picture: DecodedPicture; label: string; notes: string[] } | string
> {
  const dict = stream.dict;
  const name = CODEC_NAME[codec];
  const data = codecBytesFromChain(stream, filters);
  if (!data) return `${name} image behind an unsupported filter chain`;

  const declared = dict.lookup(PDFName.of("ColorSpace"));
  const color = classifyColorSpace(dict);
  const notes: string[] = [];
  let cmyk = color.kind === "cmyk";
  let stored: StoredPicture = {
    context: dict.context,
    width,
    height,
    data,
    codec,
    bitsPerComponent: 1,
    colorSpace: declared ?? PDFName.of("DeviceGray"),
    decode: dict.lookup(PDFName.of("Decode")),
    parms: codecParms(dict, filters.length - 1),
  };

  const needs = codec === "JPXDecode" ? "openjpeg" : "jbig2";
  const chunk = await decoder(needs, async (decode) => decode);
  if (chunk === "not-loaded") return DECODER_NOT_LOADED;
  const { MAX_JPX_SAMPLES, readJpxHeader } = chunk;
  if (codec === "JPXDecode") {
    // A JPEG 2000 image is sized by its own header, not by /Width and
    // /Height, so that is what the ceiling is held to.
    const header = readJpxHeader(data);
    if (!header) return `${name} image could not be decoded`;
    ({ width, height } = header);
    if (
      width * height > MAX_PIXELS ||
      width * height * header.components > MAX_JPX_SAMPLES
    )
      return `Image too large to process (${width}×${height})`;
    const smaskInData = dict.lookup(PDFName.of("SMaskInData"));
    if (!declared && header.components === 4 && !isSmaskInData(smaskInData)) {
      // Four channels are CMYK or RGB with alpha, and pdf.js always takes
      // the second: CMYK red would come out cyan. The file has to say.
      cmyk = header.colour === JP2_CMYK;
      if (!cmyk && header.colour !== JP2_SRGB)
        return `${name} image with four channels and no colour space`;
    }
    stored = {
      ...stored,
      width,
      height,
      bitsPerComponent: 8,
      colorSpace: declared ?? (cmyk ? PDFName.of("DeviceCMYK") : undefined),
      // The format says a reader ignores /Decode here (ISO 32000-1, 7.4.9).
      decode: undefined,
      smaskInData,
    };
    if (header.bits > 8) notes.push(depthNote(header.bits));
  }

  const picture = await decoder(
    needs,
    async (decode, assets) =>
      (await decode.decodePicture(stored, assets)) ??
      ((await decode.decoderLoads(codec, dict.context, assets))
        ? null
        : "not-loaded"),
  );
  if (picture === "not-loaded") return DECODER_NOT_LOADED;
  if (!picture) return `${name} image could not be decoded`;
  if (cmyk) notes.unshift(CMYK_NOTE);
  else if (declared && color.kind === "unsupported")
    notes.unshift(spaceNote(color.label));
  // With /SMaskInData pdf.js never reads the declared space, not even to find
  // that it is broken, and the stored colours come out as they are.
  else if (!isSmaskInData(stored.smaskInData) && cieChannels(declared)) {
    // Black and white, all that fax or such a palette holds, do not change.
    const bilevel =
      color.kind === "indexed"
        ? color.palette.table.every((v) => v === 0 || v === 255)
        : codec !== "JPXDecode";
    if (!picture.kind.startsWith("gray")) notes.unshift(spaceNote(color.label));
    else if (!bilevel || picture.kind !== "gray1")
      notes.unshift(grayNote(color.label));
  }
  if (picture.width !== width || picture.height !== height)
    // pdf.js halves a JPEG 2000 image past what this browser's canvas holds.
    notes.push(
      `Saved at ${picture.width}×${picture.height}, not its full ${width}×${height}: this browser cannot decode a ${name} image that large`,
    );
  if (picture.flat) notes.push(FLAT_NOTE);
  else if (codec === "CCITTFaxDecode" && looksCutOff(data, stored.parms))
    notes.push(CUT_NOTE);
  return {
    picture,
    label: declared ? `${color.label} (${name})` : name,
    notes,
  };
}

/** JP2's enumerated colour spaces for a four-channel image. */
const JP2_CMYK = 12;
const JP2_SRGB = 16;

const isSmaskInData = (value: PDFObject | undefined) =>
  value instanceof PDFNumber && value.asNumber() >= 1;

/** The `/DecodeParms` of the filter at `index`, which is the codec's. */
function codecParms(dict: PDFDict, index: number): PDFDict | undefined {
  const parms = dict.lookup(PDFName.of("DecodeParms"));
  const own = parms instanceof PDFArray ? parms.lookup(index) : parms;
  return own instanceof PDFDict ? own : undefined;
}

/** A codec image's transparency, from the masks beside it. */
function codecTransparency(
  dict: PDFDict,
  { width, height, kind }: DecodedPicture,
  name: string,
): Transparency {
  if (kind === "rgba8") return {}; // Its own alpha channel (/SMaskInData).
  const smask = dict.lookup(PDFName.of("SMask"));
  if (smask instanceof PDFRawStream) return softMaskAlpha(smask, width, height);
  const mask = dict.lookup(PDFName.of("Mask"));
  if (mask instanceof PDFRawStream)
    return stencilMaskAlpha(mask, width, height);
  // The key is over stored samples, and only converted colours are left.
  if (mask instanceof PDFArray)
    return {
      note: noTransparency(
        `its colour-key mask isn't applied to a ${name} image`,
      ),
    };
  return {};
}

/**
 * Inflate an image's samples, reverse any predictor, and check there are
 * enough of them. Returns the packed rows, or a skip reason.
 */
function decodeSamples(
  stream: PDFRawStream,
  width: number,
  height: number,
  channels: number,
  bpc: number,
): Uint8Array | string {
  const dict = stream.dict;
  const filterLabel = normalizeFilters(dict).join(", ") || "(none)";
  const geom = readPredictorGeometry(dict, width, channels, bpc);
  const needed = Math.ceil((width * channels * bpc) / 8) * height;

  // Decode only what the declared size needs (CO-07: the whole stream used to
  // be inflated, however far past it), with the budget derived from that size:
  // a 100 MP RGB image legitimately needs 300 MB, far past the default budget.
  // PNG predictors carry one tag byte per row of /Columns samples.
  const predictedRow = Math.max(
    1,
    Math.ceil((geom.columns * geom.colors * geom.bitsPerComponent) / 8),
  );
  const encoded =
    geom.predictor >= 10
      ? Math.ceil(needed / predictedRow) * (predictedRow + 1)
      : needed;
  if (!Number.isFinite(encoded) || encoded <= 0) {
    return `Could not decode stream (${filterLabel})`;
  }
  const prefix = decodePrefix(stream, encoded);
  if (!prefix) return `Could not decode stream (${filterLabel})`;
  let samples = prefix.data;

  if (geom.predictor > 1) {
    const reconstructed = reversePredictor(samples, geom);
    if (!reconstructed) {
      return `Predictor ${geom.predictor} is not supported at ${geom.bitsPerComponent}-bit`;
    }
    samples = reconstructed;
  }

  if (samples.length < needed) {
    return `Truncated image data (${samples.length}/${needed} bytes)`;
  }
  return samples.subarray(0, needed);
}

/**
 * Split byte-aligned rows of `bpc`-bit samples (MSB first) into one value per
 * sample. Row padding below 8 bits is dropped.
 */
function unpackSamples(
  packed: Uint8Array,
  width: number,
  height: number,
  channels: number,
  bpc: number,
): Uint8Array | Uint16Array {
  const perRow = width * channels;
  const rowBytes = Math.ceil((perRow * bpc) / 8);
  if (bpc === 16) {
    const wide = new Uint16Array(perRow * height);
    for (let i = 0; i < wide.length; i++)
      wide[i] = (packed[i * 2]! << 8) | packed[i * 2 + 1]!;
    return wide;
  }
  const out = new Uint8Array(perRow * height);
  const mask = (1 << bpc) - 1;
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowBytes;
    for (let i = 0; i < perRow; i++) {
      const bit = i * bpc;
      const byte = packed[rowOff + (bit >> 3)] ?? 0;
      out[y * perRow + i] = (byte >> (8 - bpc - (bit & 7))) & mask;
    }
  }
  return out;
}

/** Look every index up in the palette, clamping to `hival` as readers do. */
function expandPalette(
  indices: ArrayLike<number>,
  palette: Palette,
): Uint8Array {
  const n = palette.baseChannels;
  const out = new Uint8Array(indices.length * n);
  for (let i = 0; i < indices.length; i++) {
    const entry = Math.min(indices[i] ?? 0, palette.hival) * n;
    for (let c = 0; c < n; c++) out[i * n + c] = palette.table[entry + c] ?? 0;
  }
  return out;
}

/** Write each alpha byte, `repeat` times, after its pixel's colour bytes. */
function interleaveAlpha(
  pixels: Uint8Array,
  channels: number,
  alpha: Uint8Array,
  repeat: number,
): Uint8Array {
  const count = alpha.length;
  const stride = channels + repeat;
  const out = new Uint8Array(count * stride);
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < channels; c++)
      out[i * stride + c] = pixels[i * channels + c] ?? 0;
    for (let c = 0; c < repeat; c++)
      out[i * stride + channels + c] = alpha[i] ?? 255;
  }
  return out;
}

// ─────────────────────────────── Transparency ────────────────────────────────

interface Transparency {
  /** One alpha byte per pixel (0 = transparent), when it could be applied. */
  alpha?: Uint8Array;
  /** Why the image was saved without the transparency the PDF gives it. */
  note?: string;
}

function noTransparency(why: string): string {
  return `Saved without its transparency: ${why}`;
}

/**
 * Turn whatever transparency the PDF attaches to an image into an alpha
 * channel. `/SMask` wins over `/Mask`, as it does when a reader paints it.
 * Anything we cannot apply faithfully comes back as a `note`, never as a
 * reason to drop the image: an opaque copy is still worth having.
 */
function readTransparency(
  dict: PDFDict,
  width: number,
  height: number,
  color: ColorSpaceInfo,
  bpc: number,
  raw: () => ArrayLike<number>,
): Transparency {
  const smask = dict.lookup(PDFName.of("SMask"));
  if (smask instanceof PDFRawStream) {
    return softMaskAlpha(smask, width, height);
  }

  const mask = dict.lookup(PDFName.of("Mask"));
  if (mask instanceof PDFArray) {
    return colourKeyAlpha(mask, raw(), color.channels, bpc);
  }
  if (mask instanceof PDFRawStream) {
    return stencilMaskAlpha(mask, width, height);
  }
  return {};
}

/** The checks both kinds of mask stream share: size, and a filter we read. */
function maskStreamProblem(
  mask: PDFRawStream,
  width: number,
  height: number,
): string | null {
  const mw = numberOf(mask.dict, "Width");
  const mh = numberOf(mask.dict, "Height");
  if (mw !== width || mh !== height) {
    return `the mask is ${mw}×${mh} but the image is ${width}×${height}`;
  }
  const codec = normalizeFilters(mask.dict).find((f) => !PIXEL_FILTERS.has(f));
  if (codec) return `the mask is stored as ${codec}, which isn't read`;
  return null;
}

/** Read a mask stream's `/Decode`: identity, inverted, or something else. */
function maskDecode(mask: PDFRawStream): "identity" | "inverted" | "other" {
  const decode = mask.dict.lookup(PDFName.of("Decode"));
  if (decode === undefined) return "identity";
  if (!(decode instanceof PDFArray) || decode.size() !== 2) return "other";
  const lo = decode.lookup(0);
  const hi = decode.lookup(1);
  if (!(lo instanceof PDFNumber) || !(hi instanceof PDFNumber)) return "other";
  if (lo.asNumber() === 0 && hi.asNumber() === 1) return "identity";
  if (lo.asNumber() === 1 && hi.asNumber() === 0) return "inverted";
  return "other";
}

/** `/SMask`: a grayscale image whose samples ARE the alpha. */
function softMaskAlpha(
  mask: PDFRawStream,
  width: number,
  height: number,
): Transparency {
  if (mask.dict.lookup(PDFName.of("Matte")) !== undefined) {
    return {
      note: noTransparency(
        "its mask is pre-blended (/Matte), which isn't supported",
      ),
    };
  }
  const problem = maskStreamProblem(mask, width, height);
  if (problem) return { note: noTransparency(problem) };

  const declared = mask.dict.lookup(PDFName.of("ColorSpace")) !== undefined;
  if (declared && classifyColorSpace(mask.dict).kind !== "gray") {
    return { note: noTransparency("its mask is not grayscale") };
  }
  const bpc = numberOf(mask.dict, "BitsPerComponent");
  if (bpc !== 1 && bpc !== 2 && bpc !== 4 && bpc !== 8) {
    return { note: noTransparency(`its ${bpc}-bit mask isn't supported`) };
  }
  const decode = maskDecode(mask);
  if (decode === "other") {
    return { note: noTransparency("its mask has a custom /Decode array") };
  }

  const packed = decodeSamples(mask, width, height, 1, bpc);
  if (typeof packed === "string") {
    return { note: noTransparency("its mask could not be decoded") };
  }
  const max = (1 << bpc) - 1;
  const values =
    bpc === 8 ? packed : unpackSamples(packed, width, height, 1, bpc);
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) {
    const v = Math.round(((values[i] ?? 0) * 255) / max);
    alpha[i] = decode === "inverted" ? 255 - v : v;
  }
  return { alpha };
}

/**
 * Explicit `/Mask` stream: a 1-bit stencil where, under the default `/Decode`,
 * a sample of 1 masks the image OUT (transparent) and 0 lets it paint.
 */
function stencilMaskAlpha(
  mask: PDFRawStream,
  width: number,
  height: number,
): Transparency {
  const problem = maskStreamProblem(mask, width, height);
  if (problem) return { note: noTransparency(problem) };
  const bpc = numberOr(mask.dict, "BitsPerComponent", 1);
  if (bpc !== 1) {
    return { note: noTransparency(`its ${bpc}-bit stencil mask isn't read`) };
  }
  const decode = maskDecode(mask);
  if (decode === "other") {
    return { note: noTransparency("its mask has a custom /Decode array") };
  }
  const packed = decodeSamples(mask, width, height, 1, 1);
  if (typeof packed === "string") {
    return { note: noTransparency("its mask could not be decoded") };
  }
  const bits = unpackSamples(packed, width, height, 1, 1);
  const maskedOut = decode === "inverted" ? 0 : 1;
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) {
    alpha[i] = bits[i] === maskedOut ? 0 : 255;
  }
  return { alpha };
}

/**
 * Colour-key `/Mask [min₁ max₁ …]`: a pixel is transparent when EVERY raw
 * component falls inside its range. Compared on the raw samples, so for a
 * palette image the range is over the index.
 */
function colourKeyAlpha(
  ranges: PDFArray,
  raw: ArrayLike<number>,
  channels: number,
  bpc: number,
): Transparency {
  const bounds: number[] = [];
  for (let i = 0; i < ranges.size(); i++) {
    const n = ranges.lookup(i);
    if (!(n instanceof PDFNumber)) break;
    bounds.push(n.asNumber());
  }
  if (bounds.length !== channels * 2) {
    return {
      note: noTransparency(
        `its colour-key mask has ${bounds.length} bounds, not ${channels * 2}`,
      ),
    };
  }
  const max = (1 << bpc) - 1;
  const lo = bounds.filter((_, i) => i % 2 === 0);
  const hi = bounds.filter((_, i) => i % 2 === 1).map((v) => Math.min(max, v));
  const pixelCount = raw.length / channels;
  const alpha = new Uint8Array(pixelCount);
  for (let p = 0; p < pixelCount; p++) {
    let keyed = true;
    for (let c = 0; c < channels && keyed; c++) {
      const v = raw[p * channels + c] ?? 0;
      if (v < (lo[c] ?? 0) || v > (hi[c] ?? max)) keyed = false;
    }
    alpha[p] = keyed ? 0 : 255;
  }
  return { alpha };
}

// ─────────────────────────────── Inline images ───────────────────────────────

/** PDF whitespace: NUL, TAB, LF, FF, CR, SPACE. */
function isWhite(c: number | undefined): boolean {
  return (
    c === 0x20 ||
    c === 0x0a ||
    c === 0x0d ||
    c === 0x09 ||
    c === 0x0c ||
    c === 0
  );
}

/** PDF delimiters: ( ) < > [ ] { } / % */
function isDelim(c: number | undefined): boolean {
  return (
    c === 0x28 ||
    c === 0x29 ||
    c === 0x3c ||
    c === 0x3e ||
    c === 0x5b ||
    c === 0x5d ||
    c === 0x7b ||
    c === 0x7d ||
    c === 0x2f ||
    c === 0x25
  );
}

/**
 * Every content stream that can draw for a page or form: `/Contents` may be a
 * single stream, a reference to one, or an array of them. A stream reached by
 * reference is yielded once per document, like an image shared by pages.
 */
function contentStreams(
  value: PDFObject | undefined,
  context: PDFContext,
  seen: Set<string>,
): PDFRawStream[] {
  const out: PDFRawStream[] = [];
  const add = (entry: PDFObject | undefined, nested: boolean) => {
    if (entry instanceof PDFRef) {
      const key = `content:${entry.tag}`;
      if (seen.has(key)) return;
      seen.add(key);
    }
    const obj = entry instanceof PDFRef ? context.lookup(entry) : entry;
    if (obj instanceof PDFRawStream) {
      out.push(obj);
    } else if (obj instanceof PDFArray && !nested) {
      for (let i = 0; i < obj.size(); i++) add(obj.get(i), true);
    }
  };
  add(value, false);
  return out;
}

interface InlineImage {
  /** The inline dictionary's `/F` (`/Filter`) chain, or `inline`. */
  filter: string;
  /** `/IM true`: a stencil mask, reported the way an XObject stencil is. */
  stencil: boolean;
}

/**
 * Find the inline images (`BI <dict> ID <data> EI`) in a decoded content
 * stream, by tokenizing rather than substring-matching: `BI` inside a string
 * `( … )`, a hex string, a comment or a name (`/BI`) is not an operator, and
 * once `ID` is reached the image's binary data is skipped to its closing `EI`,
 * so sample bytes can never be mistaken for another image.
 */
function findInlineImages(data: Uint8Array): InlineImage[] {
  const found: InlineImage[] = [];
  const n = data.length;
  let i = 0;

  /** Read the next token, or null at end of data. Advances `i`. */
  const next = (): string | null => {
    while (i < n) {
      const c = data[i];
      if (isWhite(c)) {
        i++;
      } else if (c === 0x25) {
        // % comment, to end of line
        while (i < n && data[i] !== 0x0a && data[i] !== 0x0d) i++;
      } else {
        break;
      }
    }
    if (i >= n) return null;
    const c = data[i]!;
    if (c === 0x28) {
      // ( literal string ), balanced parentheses, backslash escapes
      let depth = 0;
      while (i < n) {
        const d = data[i];
        if (d === 0x5c) {
          i += 2;
          continue;
        }
        if (d === 0x28) depth++;
        else if (d === 0x29 && --depth === 0) {
          i++;
          break;
        }
        i++;
      }
      return "(string)";
    }
    if (c === 0x3c) {
      if (data[i + 1] === 0x3c) {
        i += 2;
        return "<<";
      }
      while (i < n && data[i] !== 0x3e) i++; // <hex string>
      i++;
      return "(hex)";
    }
    if (c === 0x3e) {
      i += data[i + 1] === 0x3e ? 2 : 1;
      return ">>";
    }
    if (c === 0x2f) {
      // /Name — its own token, so `/BI` or `/ID` is never an operator.
      const start = i++;
      while (i < n && !isWhite(data[i]) && !isDelim(data[i])) i++;
      return nameText(latin1(data, start, i));
    }
    if (isDelim(c)) {
      i++;
      return String.fromCharCode(c);
    }
    const start = i;
    while (i < n && !isWhite(data[i]) && !isDelim(data[i])) i++;
    return latin1(data, start, i);
  };

  for (let token = next(); token !== null; token = next()) {
    if (token !== "BI") continue;

    // The inline dictionary, up to the ID operator.
    const dict: string[] = [];
    let reachedId = false;
    for (let t = next(); t !== null; t = next()) {
      if (t === "ID") {
        reachedId = true;
        break;
      }
      dict.push(t);
    }
    if (!reachedId) break;

    found.push({
      filter: inlineFilter(dict),
      stencil: inlineFlag(dict, "/IM") || inlineFlag(dict, "/ImageMask"),
    });

    // ID is followed by exactly one whitespace byte, then binary data. The
    // image ends at the first `EI` that stands alone: whitespace before it,
    // whitespace, a delimiter or end of data after it.
    i++;
    let end = -1;
    for (let j = i; j + 1 < n; j++) {
      if (
        data[j] === 0x45 &&
        data[j + 1] === 0x49 &&
        isWhite(data[j - 1]) &&
        (j + 2 >= n || isWhite(data[j + 2]) || isDelim(data[j + 2]))
      ) {
        end = j;
        break;
      }
    }
    if (end < 0) break;
    i = end + 2;
  }
  return found;
}

/** The value after `/F` or `/Filter` in an inline dictionary's tokens. */
function inlineFilter(tokens: string[]): string {
  const at = tokens.findIndex((t) => t === "/F" || t === "/Filter");
  if (at < 0) return "inline";
  const value = tokens[at + 1];
  if (value === "[") {
    const names: string[] = [];
    for (let k = at + 2; k < tokens.length && tokens[k] !== "]"; k++)
      names.push(tokens[k]!.replace(/^\//, ""));
    return names.length ? `inline, ${names.join(", ")}` : "inline";
  }
  return value?.startsWith("/") ? `inline, ${value.slice(1)}` : "inline";
}

/** Whether a boolean key (e.g. `/IM`) is `true` in an inline dictionary. */
function inlineFlag(tokens: string[], key: string): boolean {
  const at = tokens.indexOf(key);
  return at >= 0 && tokens[at + 1] === "true";
}

function latin1(data: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let k = start; k < end; k++) out += String.fromCharCode(data[k]!);
  return out;
}

// ─────────────────────────────── Stream helpers ──────────────────────────────

/** Normalize `/Filter` (a name or an array of names) to plain strings. */
function normalizeFilters(dict: PDFDict): string[] {
  const filter = dict.lookup(PDFName.of("Filter"));
  if (filter instanceof PDFName) return [nameStr(filter)];
  if (filter instanceof PDFArray) {
    const out: string[] = [];
    for (let i = 0; i < filter.size(); i++) {
      const name = filter.lookupMaybe(i, PDFName);
      if (name) out.push(nameStr(name));
    }
    return out;
  }
  return [];
}

/**
 * Recover the bytes an image codec was given: the JPEG of a `DCTDecode` image,
 * the codestream of a `JPXDecode` one. When the codec is the only filter the
 * raw stream contents *are* those bytes; when it sits behind decodable stream
 * filters (e.g. `[/ASCII85Decode /DCTDecode]`) we run those first. Returns null
 * if a preceding filter isn't one we can decode.
 */
function codecBytesFromChain(
  stream: PDFRawStream,
  filters: string[],
): Uint8Array | null {
  if (filters.length <= 1) return stream.contents;
  const preceding = filters.slice(0, -1);
  if (!preceding.every((f) => PIXEL_FILTERS.has(f))) return null;

  const ctx = stream.dict.context;
  const synthetic = PDFDict.withContext(ctx);
  const filterArray = PDFArray.withContext(ctx);
  for (const f of preceding) filterArray.push(PDFName.of(f));
  synthetic.set(PDFName.of("Filter"), filterArray);

  // Carry the matching DecodeParms slice when present as a parallel array.
  const parms = stream.dict.lookup(PDFName.of("DecodeParms"));
  if (parms instanceof PDFArray) {
    const slice = PDFArray.withContext(ctx);
    for (let i = 0; i < preceding.length; i++) {
      slice.push(i < parms.size() ? parms.get(i) : ctx.obj(null));
    }
    synthetic.set(PDFName.of("DecodeParms"), slice);
  }

  try {
    return decodePDFRawStream(
      PDFRawStream.of(synthetic, stream.contents),
    ).decode();
  } catch {
    return null;
  }
}

/** A palette's lookup table, resolved to raw bytes and checked for length. */
interface Palette {
  /** Bytes per entry: 3 for an RGB base, 1 for a gray one. */
  baseChannels: number;
  /** Highest valid index; larger indices are clamped to it. */
  hival: number;
  /** `(hival + 1) * baseChannels` bytes at least. */
  table: Uint8Array;
}

type ColorSpaceInfo =
  | {
      kind: "rgb" | "gray" | "cmyk";
      /** Channel count (3, 1, 4). */
      channels: number;
      /** Human label for reporting. */
      label: string;
    }
  | {
      kind: "indexed";
      /** ONE sample (the index) per pixel, whatever the base colour space. */
      channels: 1;
      label: string;
      palette: Palette;
    }
  | {
      kind: "unsupported";
      channels: 0;
      label: string;
      /** A specific skip reason, when the generic one would say too little. */
      reason?: string;
    };

/** Classify an image's `/ColorSpace` into what we can (or can't) render. */
function classifyColorSpace(dict: PDFDict): ColorSpaceInfo {
  return classifyColorSpaceObject(dict.lookup(PDFName.of("ColorSpace")), true);
}

function classifyColorSpaceObject(
  cs: PDFObject | undefined,
  allowIndexed: boolean,
): ColorSpaceInfo {
  if (cs instanceof PDFName) {
    const n = nameStr(cs);
    if (n === "DeviceRGB" || n === "CalRGB" || n === "RGB")
      return { kind: "rgb", channels: 3, label: n };
    if (n === "DeviceGray" || n === "CalGray" || n === "G")
      return { kind: "gray", channels: 1, label: n };
    if (n === "DeviceCMYK" || n === "CMYK")
      return { kind: "cmyk", channels: 4, label: n };
    return { kind: "unsupported", channels: 0, label: n };
  }

  if (cs instanceof PDFArray && cs.size() > 0) {
    const head = cs.lookupMaybe(0, PDFName);
    const family = head ? nameStr(head) : "array";
    // A space with no parameters may be an array holding only its name
    // (ISO 32000-1, 8.6.3): `[/DeviceRGB]` is `/DeviceRGB`.
    if (head && /^(?:Device(?:RGB|Gray|CMYK)|RGB|G|CMYK)$/.test(family))
      return classifyColorSpaceObject(head, false);
    if (family === "ICCBased") {
      const profile = cs.lookup(1);
      const n =
        profile instanceof PDFRawStream ? numberOf(profile.dict, "N") : 0;
      if (n === 1) return { kind: "gray", channels: 1, label: "ICCBased(1)" };
      if (n === 3) return { kind: "rgb", channels: 3, label: "ICCBased(3)" };
      if (n === 4) return { kind: "cmyk", channels: 4, label: "ICCBased(4)" };
      return {
        kind: "unsupported",
        channels: 0,
        label: `ICCBased(${n || "?"})`,
      };
    }
    if (family === "CalRGB")
      return { kind: "rgb", channels: 3, label: "CalRGB" };
    if (family === "CalGray")
      return { kind: "gray", channels: 1, label: "CalGray" };
    if (family === "Indexed" || family === "I") {
      if (!allowIndexed)
        return { kind: "unsupported", channels: 0, label: "Indexed" };
      return classifyIndexed(cs);
    }
    return { kind: "unsupported", channels: 0, label: family };
  }

  return { kind: "unsupported", channels: 0, label: "unknown" };
}

/**
 * `[/Indexed base hival lookup]`. Expanding a palette is an exact table
 * lookup, so it is lossless whenever the base is one we already write (RGB or
 * gray); a palette over CMYK, Lab, Separation or DeviceN stays skipped.
 */
function classifyIndexed(cs: PDFArray): ColorSpaceInfo {
  const base = classifyColorSpaceObject(cs.lookup(1), false);
  const label = `Indexed (${base.label})`;
  const unsupported = (reason: string): ColorSpaceInfo => ({
    kind: "unsupported",
    channels: 0,
    label,
    reason,
  });
  if (base.kind !== "rgb" && base.kind !== "gray") {
    return unsupported(
      `Indexed (palette) image over ${base.label} is not supported`,
    );
  }
  const hivalObj = cs.lookup(2);
  const hival =
    hivalObj instanceof PDFNumber ? Math.floor(hivalObj.asNumber()) : -1;
  if (hival < 0 || hival > 255) {
    return unsupported("Indexed (palette) image with an invalid palette size");
  }
  const table = paletteBytes(cs.lookup(3));
  if (!table) {
    return unsupported("Indexed (palette) image whose palette can't be read");
  }
  if (table.length < (hival + 1) * base.channels) {
    return unsupported(
      "Indexed (palette) image whose palette is shorter than it declares",
    );
  }
  return {
    kind: "indexed",
    channels: 1,
    label,
    palette: { baseChannels: base.channels, hival, table },
  };
}

/**
 * A palette table's raw bytes. Strings are read with `asBytes`, never as
 * text: a palette entry is a byte, and text decoding would rewrite the high
 * ones.
 */
function paletteBytes(obj: PDFObject | undefined): Uint8Array | null {
  if (obj instanceof PDFString || obj instanceof PDFHexString) {
    return obj.asBytes();
  }
  if (obj instanceof PDFRawStream) {
    try {
      return decodePDFRawStream(obj).decode();
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Whether an image's `/Decode` is the default one, i.e. the identity: `[0 1]`
 * per component, or `[0 2^bpc−1]` for a palette index.
 */
function isDefaultDecode(
  decode: PDFArray,
  color: ColorSpaceInfo,
  bpc: number,
): boolean {
  const expected =
    color.kind === "indexed"
      ? [0, (1 << bpc) - 1]
      : Array.from({ length: color.channels }, () => [0, 1]).flat();
  if (decode.size() !== expected.length) return false;
  return expected.every((value, i) => {
    const n = decode.lookup(i);
    return n instanceof PDFNumber && n.asNumber() === value;
  });
}

/**
 * The caveat for a DCT image whose `/Decode` changes what its stored samples
 * look like on the page — any pair other than `[0 1]` — or undefined. Every
 * pair `[1 0]` is called inverted; anything else is described generally. One case is left alone: a CMYK
 * JPEG carrying Adobe's APP14 marker with every pair inverted. Photoshop
 * writes such JPEGs with inverted CMYK, PDF writers add `[1 0 …]` to undo
 * that, and a viewer that reads the marker shows the saved .jpg the way the
 * page does — so a caveat there would be the false one.
 */
function jpegDecodeNote(dict: PDFDict, jpeg: Uint8Array): string | undefined {
  const decode = dict.lookup(PDFName.of("Decode"));
  if (!(decode instanceof PDFArray)) return undefined;
  const values = decode
    .asArray()
    .map((n) => (n instanceof PDFNumber ? n.asNumber() : NaN));
  const pairs: [number, number][] = [];
  for (let i = 0; i + 1 < values.length; i += 2)
    pairs.push([values[i]!, values[i + 1]!]);
  if (pairs.every(([lo, hi]) => lo === 0 && hi === 1)) return undefined;
  const inverted = pairs.every(([lo, hi]) => lo === 1 && hi === 0);
  if (
    inverted &&
    classifyColorSpace(dict).kind === "cmyk" &&
    pairs.length === 4 &&
    hasAdobeApp14(jpeg)
  )
    return undefined;
  // "Inverted" and "a negative" only when every channel IS inverted: a pair
  // such as [0 0.5] rescales, and [1 0 0 1 0 1] inverts one channel of three
  // (audit #44 review).
  return inverted
    ? "Saved as stored, with its colours inverted: the PDF draws this JPEG through a /Decode array that inverts them, so the file looks like a negative of the page"
    : "Saved as stored, so its colours may differ from the page: the PDF draws this JPEG through a /Decode array that changes its colours";
}

/** Whether a JPEG carries an Adobe APP14 segment before its scan data. */
function hasAdobeApp14(jpeg: Uint8Array): boolean {
  let at = 2; // past SOI
  while (at + 4 <= jpeg.length && jpeg[at] === 0xff) {
    // Any number of 0xFF fill bytes may precede a marker.
    while (jpeg[at + 1] === 0xff && at + 5 <= jpeg.length) at++;
    const marker = jpeg[at + 1]!;
    if (marker === 0xda || marker === 0xd9) return false; // SOS / EOI
    const length = (jpeg[at + 2]! << 8) | jpeg[at + 3]!;
    if (
      marker === 0xee &&
      length >= 7 &&
      String.fromCharCode(...jpeg.subarray(at + 4, at + 9)) === "Adobe"
    )
      return true;
    at += 2 + length;
  }
  return false;
}

/** A metadata label for a JPEG, which we extract regardless of colour space. */
function jpegColorLabel(dict: PDFDict): string {
  const color = classifyColorSpace(dict);
  if (color.kind === "cmyk") return "CMYK (JPEG)";
  if (color.kind === "unsupported") return "JPEG";
  return color.label;
}

// ─────────────────────────────── Predictors ──────────────────────────────────
// pdf-lib decodes Flate/LZW but does NOT reverse the optional predictor step, so
// we do it here. Without this, predictor-encoded images (the common case for
// image XObjects written by many tools) would decode to garbage.

interface PredictorGeometry {
  predictor: number;
  colors: number;
  columns: number;
  bitsPerComponent: number;
}

/**
 * Read predictor geometry from `/DecodeParms` (a dict, or the parallel array
 * entry that carries `/Predictor`). Colours/columns/bit-depth default to the
 * image's own values, which is what real images use. `predictor: 1` = none.
 */
function readPredictorGeometry(
  dict: PDFDict,
  width: number,
  channels: number,
  bpc: number,
): PredictorGeometry {
  const parms =
    dict.lookup(PDFName.of("DecodeParms")) ?? dict.lookup(PDFName.of("DP"));
  let params: PDFDict | undefined;
  if (parms instanceof PDFDict) {
    params = parms;
  } else if (parms instanceof PDFArray) {
    for (let i = 0; i < parms.size(); i++) {
      const entry = parms.lookupMaybe(i, PDFDict);
      if (entry && entry.lookup(PDFName.of("Predictor"))) {
        params = entry;
        break;
      }
    }
  }
  if (!params) {
    return {
      predictor: 1,
      colors: channels,
      columns: width,
      bitsPerComponent: bpc,
    };
  }
  return {
    predictor: numberOr(params, "Predictor", 1),
    colors: numberOr(params, "Colors", channels),
    columns: numberOr(params, "Columns", width),
    bitsPerComponent: numberOr(params, "BitsPerComponent", bpc),
  };
}

/**
 * Reverse a Flate/LZW predictor. Supports TIFF horizontal differencing
 * (predictor 2) at 8 or 16 bits per component, and the PNG predictors (10–15)
 * at 1, 2, 4, 8 or 16 bits. PNG filters work on BYTES, with "the pixel to the left"
 * meaning `ceil(bits per pixel / 8)` bytes back, so sub-byte rows (a PNG-8
 * palette embedded by pdfTeX, say) reverse exactly like 8-bit ones. Returns
 * null for anything else so the caller can skip honestly instead of producing
 * wrong pixels.
 */
export function reversePredictor(
  data: Uint8Array,
  geom: PredictorGeometry,
): Uint8Array | null {
  const { predictor, colors, columns, bitsPerComponent } = geom;
  if (predictor <= 1) return data;
  const subByte =
    bitsPerComponent === 1 || bitsPerComponent === 2 || bitsPerComponent === 4;
  if (
    bitsPerComponent !== 8 &&
    bitsPerComponent !== 16 &&
    !(subByte && predictor >= 10)
  )
    return null;
  const bitsPerPixel = Math.max(1, colors) * bitsPerComponent;
  const bpp = Math.max(1, Math.ceil(bitsPerPixel / 8));
  const rowBytes = Math.ceil((columns * bitsPerPixel) / 8);
  if (rowBytes <= 0) return null;

  // TIFF predictor 2: per-row horizontal differencing, no filter-type byte.
  if (predictor === 2) {
    const rows = Math.floor(data.length / rowBytes);
    const out = data.slice(0, rows * rowBytes);
    for (let r = 0; r < rows; r++) {
      const off = r * rowBytes;
      if (bitsPerComponent === 16) {
        // Whole 16-bit samples are differenced, so a carry crosses the bytes.
        for (let i = off + bpp; i + 1 < off + rowBytes; i += 2) {
          const sum =
            ((out[i]! << 8) | out[i + 1]!) +
            ((out[i - bpp]! << 8) | out[i - bpp + 1]!);
          out[i] = (sum >> 8) & 0xff;
          out[i + 1] = sum & 0xff;
        }
        continue;
      }
      for (let i = bpp; i < rowBytes; i++) {
        out[off + i] = ((out[off + i] ?? 0) + (out[off + i - bpp] ?? 0)) & 0xff;
      }
    }
    return out;
  }

  // PNG predictors 10–15: each scanline is prefixed by a filter-type byte.
  if (predictor < 10) return null;
  const stride = rowBytes + 1;
  const rows = Math.floor(data.length / stride);
  const out = new Uint8Array(rows * rowBytes);
  let prev = new Uint8Array(rowBytes);
  for (let r = 0; r < rows; r++) {
    const filterType = data[r * stride];
    const srcOff = r * stride + 1;
    const cur = out.subarray(r * rowBytes, r * rowBytes + rowBytes);
    for (let i = 0; i < rowBytes; i++) {
      const left = i >= bpp ? (cur[i - bpp] ?? 0) : 0;
      const up = prev[i] ?? 0;
      const upLeft = i >= bpp ? (prev[i - bpp] ?? 0) : 0;
      let value = data[srcOff + i] ?? 0;
      switch (filterType) {
        case 0:
          break;
        case 1:
          value = (value + left) & 0xff;
          break;
        case 2:
          value = (value + up) & 0xff;
          break;
        case 3:
          value = (value + ((left + up) >> 1)) & 0xff;
          break;
        case 4:
          value = (value + paeth(left, up, upLeft)) & 0xff;
          break;
        default:
          return null;
      }
      cur[i] = value;
    }
    prev = cur;
  }
  return out;
}

/** PNG Paeth predictor: pick the neighbour closest to the linear estimate. */
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// ─────────────────────────── Pure PNG encoder ────────────────────────────────
// Deterministic: raw samples are wrapped in a valid PNG whose IDAT is deflated
// by the zlib pdf-lib already carries (pako, through `PDFContext.flateStream`),
// so no new dependency rides along. It used to be stored, uncompressed: a
// 10,000 x 10,000 scan of a few hundred KB inside the PDF came out as a
// 300 MB PNG (CO-07). Lossless either way.

/** Layouts without an alpha channel. A 16-bit sample is big-endian. */
type OpaqueKind = "rgb8" | "rgb16" | "gray8" | "gray16" | "gray1";

export type PngKind = OpaqueKind | "rgba8" | "rgba16" | "ga8" | "ga16";

const ALPHA_KIND = {
  rgb8: "rgba8",
  rgb16: "rgba16",
  gray8: "ga8",
  gray16: "ga16",
} as const satisfies Partial<Record<OpaqueKind, PngKind>>;

const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

/** Encode raw image samples as a lossless PNG at the given native dimensions. */
export function encodePng(
  width: number,
  height: number,
  kind: PngKind,
  samples: Uint8Array,
): Uint8Array {
  const { bitDepth, colorType, rowBytes } = pngLayout(width, kind);

  // Prefix each scanline with filter type 0 ("None").
  const stride = rowBytes + 1;
  const scanlines = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    scanlines[y * stride] = 0;
    scanlines.set(
      samples.subarray(y * rowBytes, y * rowBytes + rowBytes),
      y * stride + 1,
    );
  }

  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  // ihdr[10..12] = compression / filter / interlace = 0 (already zeroed).

  return concatBytes([
    PNG_SIGNATURE,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlibDeflate(scanlines)),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

function pngLayout(
  width: number,
  kind: PngKind,
): { bitDepth: number; colorType: number; rowBytes: number } {
  if (kind === "gray1")
    return { bitDepth: 1, colorType: 0, rowBytes: Math.ceil(width / 8) };
  const bitDepth = kind.endsWith("16") ? 16 : 8;
  const [colorType, channels] = kind.startsWith("rgba")
    ? [6, 4]
    : kind.startsWith("rgb")
      ? [2, 3]
      : kind.startsWith("ga")
        ? [4, 2]
        : [0, 1];
  return { bitDepth, colorType, rowBytes: (width * channels * bitDepth) / 8 };
}

/** Build a length-prefixed, CRC-suffixed PNG chunk. */
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array(4);
  for (let i = 0; i < 4; i++) typeBytes[i] = type.charCodeAt(i);

  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(typeBytes, 4);
  out.set(data, 8);

  const crcData = new Uint8Array(4 + data.length);
  crcData.set(typeBytes, 0);
  crcData.set(data, 4);
  view.setUint32(8 + data.length, crc32(crcData));
  return out;
}

/** One zlib stream (header, deflate, Adler-32), as PNG's IDAT requires. */
function zlibDeflate(data: Uint8Array): Uint8Array {
  return PDFContext.create().flateStream(data).getContents();
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// ──────────────────────────────── Utilities ──────────────────────────────────

function nameStr(name: PDFName): string {
  return name.asString().replace(/^\//, "");
}

function numberOf(dict: PDFDict, key: string): number {
  return numberOr(dict, key, 0);
}

function numberOr(dict: PDFDict, key: string, fallback: number): number {
  const value = dict.lookup(PDFName.of(key));
  return value instanceof PDFNumber ? value.asNumber() : fallback;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}
