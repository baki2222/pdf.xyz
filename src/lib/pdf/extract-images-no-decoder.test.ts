// @vitest-environment node
// @native-canvas
/**
 * JPEG 2000, JBIG2 and fax pictures when pdf.js cannot reach its decoders (a
 * dropped connection, a missing `wasmUrl`): each is listed as skipped, never
 * handed over as a blank PNG. A file of its own because pdf.js keeps a
 * decoder once loaded, and this process must never have loaded one.
 */
import { expect, it } from "vitest";
import { CODEC_IMAGES, codecPdf } from "@/tests/codec-image-fixtures";
import { nodeAssetOptions } from "@/tests/pdf-image-decode";
import { extractPdfImages } from "./extract-images";

it("skips each picture whose decoder did not load, and keeps the rest", async () => {
  const { jpx, jbig2, g4, rgb16 } = CODEC_IMAGES;
  const { images, skipped } = await extractPdfImages(
    await codecPdf([jpx, jbig2, g4, rgb16]),
    { assets: { ...nodeAssetOptions(), wasmUrl: "file:///nowhere/" } },
  );
  expect(skipped.map((s) => [s.page, s.reason])).toEqual([
    [1, "JPEG 2000 image could not be decoded"],
    [2, "JBIG2 image could not be decoded"],
    [3, "CCITT fax image could not be decoded"],
  ]);
  expect(images.map((i) => i.page)).toEqual([4]);
});
