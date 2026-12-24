/**
 * Pictures in a PDF: the one place allowed to call pdf-lib's raster image
 * embedders — see {@link embedRasterImage}, and the boundary guard that keeps
 * it the only one (`raster-embedder-boundary.test.ts`).
 *
 * Imported only by the modules that place a picture. Most tool pages do not have
 * it at load; the seven that do are named in `src/deploy/lazy-chunks.test.ts`.
 */

import type { PDFDocument, PDFImage, PDFPage, Rotation } from "pdf-lib";
import {
  orientationMatrix,
  swapsAxes,
  uprightJpeg,
  type ExifOrientation,
} from "./jpeg-orientation";
import { loadPdfLib } from "./pdf-lib";

/** The two raster image containers pdf-lib can embed. */
export type RasterImageFormat = "jpg" | "png";

/**
 * Give the embedder a view it cannot misread: offset 0, exact length, own
 * buffer. Returns the input untouched when it is already that shape, so the
 * paths we actually ship — a `File`/`Blob` read into a fresh `Uint8Array`, a
 * per-page JPEG off the rasterizer — copy nothing.
 *
 * `new Uint8Array(bytes)` and NOT `bytes.slice()`. On a Node `Buffer`,
 * `.slice()` is the deprecated alias for `subarray`: it returns a view with the
 * SAME `byteOffset`, sharing memory, so the "copy" is a no-op precisely for the
 * inputs that need it. The typed-array constructor copies for both a `Buffer`
 * and a plain view. (Measured, not remembered — `buf.slice().byteOffset` came
 * back as 8 for a `Buffer` at offset 8.)
 */
function normalizeImageBytes(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes
    : new Uint8Array(bytes);
}

/**
 * Embed a JPEG or PNG, from bytes in ANY valid `Uint8Array` shape.
 *
 * pdf-lib 1.17.1's `JpegEmbedder.for` reads the header through
 * `new DataView(imageData.buffer)` — the whole ArrayBuffer, discarding
 * `byteOffset` and `byteLength`. Hand it a view (a pooled Node `Buffer`, a
 * `subarray`) and it reads whatever precedes the image and throws
 * `SOI not found in JPEG` on a valid file. Every engine that embeds an image
 * catches that and re-words it as a problem with the user's file, so the bug
 * arrives disguised as bad input.
 *
 * Fixing it HERE rather than at each engine is the point: there were five call
 * sites when this was written, two of them (`grayscalePdf`, `redactPdf`) fed
 * by a browser canvas that no unit test could reach. (`grayscalePdf` has since
 * stopped embedding canvas output: it embeds its own one-component JPEG from
 * `gray-jpeg.ts`, and a jsdom runner test drives it end to end.) Five copies
 * of the same three lines is how the sixth call site gets missed.
 *
 * Upstream is not the answer for now: `pdf-lib@1.17.1` is still `latest` on npm
 * (published 2021-11-06) and `Hopding/pdf-lib@master` carries the same line, so
 * there is nothing to upgrade to. The maintained fork `@cantoo/pdf-lib` passes
 * `byteOffset`/`byteLength` — a dependency swap, decided separately.
 */
export async function embedRasterImage(
  doc: PDFDocument,
  bytes: Uint8Array,
  format: RasterImageFormat,
  {
    rewriteJpeg,
  }: {
    /**
     * Applied to the JPEG AFTER its EXIF turn is read — JPG to PDF passes
     * `stripJpegMetadata` here, which removes the Exif that holds the turn.
     * Passed in rather than imported: only JPG to PDF needs it.
     */
    rewriteJpeg?: (bytes: Uint8Array) => Uint8Array;
  } = {},
): Promise<PDFImage> {
  if (format === "png") return doc.embedPng(normalizeImageBytes(bytes));
  // The DCT stream is embedded as-is (lossless); only a turn requested by EXIF
  // is lifted out of it and recorded for {@link drawRasterImage}.
  const upright = uprightJpeg(bytes);
  const jpeg = rewriteJpeg ? rewriteJpeg(upright.bytes) : upright.bytes;
  const image = await doc.embedJpg(normalizeImageBytes(jpeg));
  if (upright.orientation !== 1) orientations.set(image, upright.orientation);
  return image;
}

/**
 * The EXIF turn each embedded JPEG still owes, keyed by the image itself so it
 * cannot be separated from it: whoever holds the `PDFImage` holds the turn.
 * Only {@link drawRasterImage} reads it, and `raster-draw-boundary.test.ts`
 * keeps every module that embeds through here drawing through there — a bare
 * `page.drawImage` would lay the stored pixels down on their side again.
 */
const orientations = new WeakMap<PDFImage, ExifOrientation>();

/**
 * Record the turn a decoded raster owes, for {@link drawRasterImage}: a TIFF
 * page's Orientation tag (274) is the same eight values as a JPEG's EXIF
 * turn, and is applied the same way, without touching the stored pixels.
 */
export function owesOrientation(
  image: PDFImage,
  orientation: ExifOrientation,
): void {
  if (orientation === 1) orientations.delete(image);
  else orientations.set(image, orientation);
}

/**
 * The size an embedded image is SHOWN at, in pixels: what a browser reports as
 * its natural size. A portrait phone photo is stored 4032×3024 and shown
 * 3024×4032; fitting it to a page must use the second.
 */
export function rasterDisplaySize(image: PDFImage): {
  width: number;
  height: number;
} {
  const orientation = orientations.get(image) ?? 1;
  return swapsAxes(orientation)
    ? { width: image.height, height: image.width }
    : { width: image.width, height: image.height };
}

/**
 * Draw an image from {@link embedRasterImage} upright into `box` — a box in
 * DISPLAY shape ({@link rasterDisplaySize}).
 *
 * An image with no turn owed goes through `page.drawImage` exactly as before,
 * so upright JPEGs and every PNG produce the same content stream they always
 * did. A turned one is drawn through ONE matrix for all eight orientations
 * (see `orientationMatrix`), with the same `q … gs … cm … Do Q` shape pdf-lib
 * writes, so opacity behaves the same on both paths.
 *
 * `orientation` overrides the turn recorded against the image: a TIFF
 * page's Orientation tag (274) is the same eight values as a JPEG's EXIF
 * turn, and `image-to-pdf.ts` passes it here.
 *
 * `rotate` is pdf-lib's own `drawImage` option — the box turned about its
 * `(x, y)` corner, which is how Edit PDF anchors an image on a page the reader
 * sees rotated. On the turned path it is the same translate-then-rotate
 * pdf-lib applies, composed BEFORE the orientation matrix, so the EXIF turn
 * happens inside the box and the page turn moves the box.
 */
export async function drawRasterImage(
  page: PDFPage,
  image: PDFImage,
  box: {
    x: number;
    y: number;
    width: number;
    height: number;
    opacity?: number;
    rotate?: Rotation;
    orientation?: ExifOrientation;
  },
): Promise<void> {
  const orientation = box.orientation ?? orientations.get(image) ?? 1;
  if (orientation === 1) {
    page.drawImage(image, box);
    return;
  }
  const {
    concatTransformationMatrix,
    drawObject,
    popGraphicsState,
    pushGraphicsState,
    setGraphicsState,
    toRadians,
  } = await loadPdfLib();
  const name = page.node.newXObject("Image", image.ref);
  const state =
    box.opacity === undefined
      ? []
      : [
          setGraphicsState(
            page.node.newExtGState(
              "GS",
              page.doc.context.obj({ Type: "ExtGState", ca: box.opacity }),
            ),
          ),
        ];
  const angle = box.rotate ? toRadians(box.rotate) : 0;
  const placement =
    angle === 0
      ? [concatTransformationMatrix(...orientationMatrix(orientation, box))]
      : [
          concatTransformationMatrix(
            Math.cos(angle),
            Math.sin(angle),
            -Math.sin(angle),
            Math.cos(angle),
            box.x,
            box.y,
          ),
          concatTransformationMatrix(
            ...orientationMatrix(orientation, { ...box, x: 0, y: 0 }),
          ),
        ];
  page.pushOperators(
    pushGraphicsState(),
    ...state,
    ...placement,
    drawObject(name),
    popGraphicsState(),
  );
}
