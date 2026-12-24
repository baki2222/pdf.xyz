/**
 * Decode ONE image of a PDF to pixels with pdf.js, for the kinds
 * `./extract-images` cannot re-wrap itself: JPEG 2000, JBIG2, CCITT fax and
 * CMYK samples. A lazy chunk: a PDF without such an image never loads it.
 *
 * The image is copied, alone, into a scratch one-page PDF, and that is what
 * pdf.js opens. pdf.js names the images of a page its own way, so finding one
 * picture among a real page's would be a guess; here there is only one. The
 * pixels are taken from pdf.js's decoded image object, never from a canvas:
 * no scaling, no canvas size limit, and a decode that failed is `null` and
 * not a blank picture. (Without `wasmUrl` a JPEG 2000 or JBIG2 image decodes
 * to nothing: `./wasm-assets`.)
 */
import {
  PDFDocument,
  PDFName,
  PDFObjectCopier,
  type PDFContext,
  type PDFDict,
  type PDFObject,
} from "pdf-lib";
import { PdfEngineError } from "./engine-errors";
import { awaitPdfjsDocument, loadPdfjs } from "./pdfjs";
import { MAX_DECODED_PIXELS } from "./pixel-ceiling";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/** Where pdf.js finds its decoders; Node tests point it at the package. */
export type PdfjsAssets = Partial<
  Record<"wasmUrl" | "cMapUrl", string> & { useWorkerFetch: boolean }
>;

export type ImageCodec = "JPXDecode" | "JBIG2Decode" | "CCITTFaxDecode";

export interface StoredPicture {
  /** The PDF the entries below belong to. */
  context: PDFContext;
  width: number;
  height: number;
  /** The codec's own data, or raw samples when `codec` is absent. */
  data: Uint8Array;
  codec?: ImageCodec;
  bitsPerComponent: number;
  colorSpace?: PDFObject;
  /** The codec's own /DecodeParms. */
  parms?: PDFDict;
  decode?: PDFObject;
  smaskInData?: PDFObject;
}

export interface DecodedPicture {
  width: number;
  height: number;
  /** `gray1` rows are packed MSB first, 1 = white, as PNG stores them. */
  kind: "gray1" | "gray8" | "rgb8" | "rgba8";
  pixels: Uint8Array;
  /** Every pixel has the same colour. */
  flat: boolean;
}

/** What a JPEG 2000 image says about itself, before anything is decoded. */
export interface JpxHeader {
  width: number;
  height: number;
  components: number;
  /** The deepest component's bits per sample. */
  bits: number;
  /** The JP2 header's enumerated colour space (12 = CMYK, 16 = sRGB). */
  colour?: number;
}

/**
 * Read the first SIZ marker (`FF 51`), as pdf.js does, so the size checked is
 * the size it decodes to. Null when there is none.
 */
export function readJpxHeader(data: Uint8Array): JpxHeader | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let siz = data.indexOf(0xff);
  while (siz !== -1 && data[siz + 1] !== 0x51)
    siz = data.indexOf(0xff, siz + 1);
  // Marker 2, length 2, capabilities 2, eight u32, then the component count.
  if (siz === -1 || siz + 40 > data.length) return null;
  const at = siz + 6;
  const width = view.getUint32(at) - view.getUint32(at + 8);
  const height = view.getUint32(at + 4) - view.getUint32(at + 12);
  const components = view.getUint16(at + 32);
  if (width < 1 || height < 1 || components < 1) return null;
  let bits = 0;
  for (let c = 0; c < components && at + 34 + c * 3 < data.length; c++)
    bits = Math.max(bits, (data[at + 34 + c * 3]! & 0x7f) + 1);

  // The JP2 `colr` box, when the data is a JP2 file: method 1, EnumCS u32.
  let colour: number | undefined;
  for (let i = data.indexOf(0x63); i !== -1 && i + 11 <= siz;) {
    if (view.getUint32(i) === 0x636f6c72 && data[i + 4] === 1) {
      colour = view.getUint32(i + 7);
      break;
    }
    i = data.indexOf(0x63, i + 1);
  }
  return {
    width,
    height,
    components,
    bits,
    ...(colour === undefined ? {} : { colour }),
  };
}

/** Samples a JPEG 2000 image may hold: the pixel ceiling, at four channels. */
export const MAX_JPX_SAMPLES = MAX_DECODED_PIXELS * 4;

/**
 * Pictures known to be good, 8 x 8 and 4 x 4: one per decoder file, since
 * CCITT and JBIG2 share `jbig2.wasm`. The fax one is eight all-white rows
 * and the end marker; the other is Pillow 12.3's output.
 */
const KNOWN_GOOD = {
  fax: "/wAQAQ==",
  jpx: "/0//UQApAAAAAAAEAAAABAAAAAAAAAAAAAAABAAAAAQAAAAAAAAAAAABBwEB/1IADAAAAAEAAAQEAAH/XAAEQED/ZAAlAAFDcmVhdGVkIGJ5IE9wZW5KUEVHIHZlcnNpb24gMi41LjT/kAAKAAAAAAAhAAH/k9+AgAvea6iiPE49Zh4x4PqD6h//2Q==",
};

/**
 * Whether the decoder `codec` needs is there. pdf.js answers "no decoder" and
 * "bad picture" the same way, with no image, so a picture that is known to be
 * good is what tells them apart.
 */
export async function decoderLoads(
  codec: ImageCodec,
  context: PDFContext,
  assets?: PdfjsAssets,
): Promise<boolean> {
  const fax = codec !== "JPXDecode";
  const size = fax ? 8 : 4;
  const known = await decodePicture(
    {
      context,
      width: size,
      height: size,
      data: Uint8Array.from(atob(fax ? KNOWN_GOOD.fax : KNOWN_GOOD.jpx), (c) =>
        c.charCodeAt(0),
      ),
      codec: fax ? "CCITTFaxDecode" : codec,
      bitsPerComponent: fax ? 1 : 8,
      colorSpace: PDFName.of("DeviceGray"),
      ...(fax ? { parms: context.obj({ K: -1, Columns: size }) } : {}),
    },
    assets,
  );
  return known !== null && known !== "not-loaded";
}

/**
 * Decode `picture`, or null when pdf.js cannot; "not-loaded" when the decoder
 * did not arrive. Throws only when pdf.js itself did not load. Neither of the
 * two is the picture's fault.
 */
export async function decodePicture(
  picture: StoredPicture,
  assets: PdfjsAssets = {},
): Promise<DecodedPicture | "not-loaded" | null> {
  const [pdfjs, guard] = await Promise.all([
    loadPdfjs(),
    import("./pdfjs-guard"),
  ]);
  let bytes: Uint8Array;
  try {
    bytes = await scratchPdf(picture);
    // A colour profile or JBIG2 globals stream can be a bomb of its own.
    await guard.preflightPdfjsOpen(bytes);
  } catch {
    return null;
  }

  const task = pdfjs.getDocument({
    data: bytes,
    ...PDFJS_DOCUMENT_DEFAULTS,
    // The page holds a picture and no text, so no character map is needed.
    cMapUrl: undefined,
    // The decoded samples themselves, not a bitmap of them.
    isOffscreenCanvasSupported: false,
    ...assets,
  });
  // Anything but a refusal of the file is a worker that did not start.
  const doc = await awaitPdfjsDocument(task).catch((err: unknown) => {
    if (err instanceof PdfEngineError) return null;
    throw err;
  });
  if (!doc) return null;
  try {
    const page = await doc.getPage(1);
    const ops = await page.getOperatorList();
    const at = ops.fnArray.indexOf(pdfjs.OPS.paintImageXObject);
    if (at === -1) return null;
    const name = (ops.argsArray[at] as [string])[0];
    const image = await new Promise<PdfjsImage | null>((resolve) =>
      page.objs.get(name, resolve as (value: unknown) => void),
    );
    return image?.data ? toPicture(image, image.data) : null;
  } catch (err) {
    return guard.isPartMissing(err) ? "not-loaded" : null;
  } finally {
    await task.destroy().catch(() => {});
  }
}

interface PdfjsImage {
  width: number;
  height: number;
  /** 1 = 1-bit gray, 2 = RGB, 3 = RGBA. */
  kind: number;
  data?: Uint8Array | Uint8ClampedArray | null;
}

/** A PDF whose one page draws `picture` and nothing else. */
async function scratchPdf(picture: StoredPicture): Promise<Uint8Array> {
  const { width, height, codec } = picture;
  const doc = await PDFDocument.create({ updateMetadata: false });
  const copier = PDFObjectCopier.for(picture.context, doc.context);
  const image = doc.context.stream(picture.data, {
    Type: "XObject",
    Subtype: "Image",
    Width: width,
    Height: height,
    BitsPerComponent: picture.bitsPerComponent,
    ...(codec ? { Filter: codec } : {}),
  });
  const entries: [string, PDFObject | undefined][] = [
    ["ColorSpace", picture.colorSpace],
    ["DecodeParms", picture.parms],
    ["Decode", picture.decode],
    ["SMaskInData", picture.smaskInData],
  ];
  for (const [key, value] of entries)
    if (value) image.dict.set(PDFName.of(key), copier.copy(value));

  const page = doc.addPage([100, 100]);
  page.node.setXObject(PDFName.of("Im"), doc.context.register(image));
  page.node.set(
    PDFName.of("Contents"),
    doc.context.register(doc.context.stream("q 100 0 0 100 0 0 cm /Im Do Q")),
  );
  return doc.save({ useObjectStreams: false });
}

/**
 * pdf.js's samples in the smallest PNG layout that holds them exactly: alpha
 * only when a pixel uses it, gray when R = G = B everywhere, one bit when
 * every gray is black or white. Null when there are fewer than declared.
 */
function toPicture(
  { width, height, kind }: PdfjsImage,
  source: Uint8Array | Uint8ClampedArray,
): DecodedPicture | null {
  const data = new Uint8Array(
    source.buffer,
    source.byteOffset,
    source.byteLength,
  );
  const count = width * height;

  if (kind === 1) {
    const rowBytes = Math.ceil(width / 8);
    if (data.length < rowBytes * height) return null;
    const pixels = data.slice(0, rowBytes * height);
    const lastMask = (0xff << (rowBytes * 8 - width)) & 0xff;
    const first = pixels[0]! >> 7 ? 0xff : 0;
    let flat = true;
    for (let i = 0; i < pixels.length; i++) {
      const mask = i % rowBytes === rowBytes - 1 ? lastMask : 0xff;
      pixels[i]! &= mask;
      if (pixels[i] !== (first & mask)) flat = false;
    }
    return { width, height, kind: "gray1", pixels, flat };
  }

  const stride = kind === 3 ? 4 : kind === 2 ? 3 : 0;
  if (stride === 0 || data.length < count * stride) return null;
  let opaque = true;
  let neutral = true;
  let bilevel = true;
  let flat = true;
  for (let i = 0; i < count * stride; i += stride) {
    const r = data[i]!;
    if (r !== data[i + 1] || r !== data[i + 2]) neutral = false;
    if (r !== 0 && r !== 255) bilevel = false;
    if (stride === 4 && data[i + 3] !== 255) opaque = false;
    for (let c = 0; c < stride; c++) if (data[i + c] !== data[c]) flat = false;
  }
  if (!opaque)
    return {
      width,
      height,
      kind: "rgba8",
      pixels: data.slice(0, count * 4),
      flat,
    };

  if (!neutral) {
    if (stride === 3)
      return {
        width,
        height,
        kind: "rgb8",
        pixels: data.slice(0, count * 3),
        flat,
      };
    const rgb = new Uint8Array(count * 3);
    for (let p = 0; p < count; p++)
      for (let c = 0; c < 3; c++) rgb[p * 3 + c] = data[p * 4 + c]!;
    return { width, height, kind: "rgb8", pixels: rgb, flat };
  }
  if (!bilevel) {
    const gray = new Uint8Array(count);
    for (let p = 0; p < count; p++) gray[p] = data[p * stride]!;
    return { width, height, kind: "gray8", pixels: gray, flat };
  }
  const rowBytes = Math.ceil(width / 8);
  const bits = new Uint8Array(rowBytes * height);
  for (let p = 0; p < count; p++)
    if (data[p * stride]) {
      const x = p % width;
      const at = Math.floor(p / width) * rowBytes + (x >> 3);
      bits[at]! |= 0x80 >> (x & 7);
    }
  return { width, height, kind: "gray1", pixels: bits, flat };
}
