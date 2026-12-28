/**
 * render.ts's output parts, fetched on demand as ONE chunk: the one-component
 * JPEG encoder (Grayscale JPEG pages), Black & white pages (PDF to JPG and
 * PDF to PNG, audit pdf-to-jpg#7 and pdf-to-png#3), and since 2026-12-28 the
 * resolution stamp every page image gets, colour ones too.
 *
 * Why one module for both: the webpack runtime every page loads carries one
 * hash per async chunk. Black & white in a chunk of its own cost all 146
 * pages first-load bytes (verifier, 2026-12-06: +8 B gz in the runtime, 144
 * pages grew). render.ts already opened a chunk for the grey JPEG encoder;
 * both of its `import()`s of this module now share that one chunk, so the
 * runtime's map keeps the size it had. Every page image fetches the encoders
 * with it (a few KB gz), only when pages are drawn.
 *
 * `src/deploy/lazy-chunks.test.ts` ("Black & white rides render.ts's
 * grey-output chunk") holds this on the build: only chunks carrying
 * render.ts load the chunk with the 1-bit encoder.
 */
export { encodeGrayJpeg } from "./gray-jpeg";
export { rasterizeBilevel } from "./raster-bilevel";
export { stampImageDpi } from "./image-dpi-stamp";
