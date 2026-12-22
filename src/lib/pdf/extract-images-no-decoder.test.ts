// @vitest-environment node
// @native-canvas
/**
 * JPEG 2000, JBIG2 and fax pictures when pdf.js cannot reach its decoders (a
 * dropped connection, a missing `wasmUrl`): each is listed as skipped, never
 * handed over as a blank PNG, and the reason is the connection, not the
 * picture. Until 2026-12-23 this test held "... could not be decoded", the
 * reason a damaged picture gets, which sent the reader to blame the file. A file of its own because pdf.js keeps a
 * decoder once loaded, and this process must never have loaded one.
 */
import { expect, it } from "vitest";
import { CODEC_IMAGES, codecPdf } from "@/tests/codec-image-fixtures";
import { nodeAssetOptions } from "@/tests/pdf-image-decode";
import { DECODER_NOT_LOADED, extractPdfImages } from "./extract-images";

it("skips each picture whose decoder did not load, and keeps the rest", async () => {
  const { jpx, jbig2, g4, rgb16, cmyk } = CODEC_IMAGES;
  const { images, skipped } = await extractPdfImages(
    await codecPdf([jpx, jbig2, g4, rgb16, cmyk]),
    { assets: { ...nodeAssetOptions(), wasmUrl: "file:///nowhere/" } },
  );
  expect(skipped.map((s) => [s.page, s.reason])).toEqual([
    [1, DECODER_NOT_LOADED],
    [2, DECODER_NOT_LOADED],
    [3, DECODER_NOT_LOADED],
  ]);
  // CMYK needs pdf.js and no decoder file, so it is not lost with them.
  expect(images.map((i) => i.page)).toEqual([4, 5]);
});
