// @vitest-environment node
// @native-canvas
/**
 * Extract Images when pdf.js itself does not arrive: the connection dropped,
 * a blocker ate the worker, a deploy removed the old chunk. The images that
 * need no decoder still come out. Until 2026-12-23 the whole run failed with
 * the loader's own message, JPEGs included.
 *
 * The failure is raised where pdf.js is opened, through the `assets` a test
 * may pass: mocking the loader would leave a stub in the module cache every
 * test file shares (`mock-isolation.test.ts`). A real blocked worker is
 * `e2e/extract-images-codecs.spec.ts`.
 */
import { expect, it } from "vitest";
import { CODEC_IMAGES, codecPdf } from "@/tests/codec-image-fixtures";
import { DECODER_NOT_LOADED, extractPdfImages } from "./extract-images";

it("keeps every image that needs no decoder, and says why the rest are missing", async () => {
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3]);
  const { jpx, g4, cmyk, rgb16 } = CODEC_IMAGES;
  let opens = 0;
  const assets = {
    get wasmUrl(): string {
      opens += 1;
      throw new Error("Setting up fake worker failed");
    },
  };
  const { images, skipped } = await extractPdfImages(
    await codecPdf([
      jpx,
      { data: jpeg, filter: "DCTDecode", dict: { ColorSpace: "DeviceRGB" } },
      g4,
      cmyk,
      rgb16,
    ]),
    { assets },
  );
  expect(images.map((i) => [i.page, i.format])).toEqual([
    [2, "jpg"],
    [5, "png"],
  ]);
  expect(images[0]!.bytes).toEqual(jpeg);
  expect(skipped.map((s) => [s.page, s.reason])).toEqual([
    [1, DECODER_NOT_LOADED],
    [3, DECODER_NOT_LOADED],
    [4, DECODER_NOT_LOADED],
  ]);
  expect(DECODER_NOT_LOADED).toMatch(
    /check your connection, reload this page and try again$/,
  );
  // One failure settles the run: a 300-page scan does not wait 300 times.
  expect(opens).toBe(1);
});
