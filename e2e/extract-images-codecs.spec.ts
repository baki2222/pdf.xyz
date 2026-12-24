/**
 * Extract Images saves the pictures a scanner or a print shop stores (audit
 * wave 2, extract-images#1): JPEG 2000, JBIG2, CCITT fax, CMYK and 16-bit,
 * through the SERVED page, read from the downloaded files with a PNG reader
 * of our own. Until 2026-12-23 all five were listed as skipped, so a scanned
 * PDF often gave nothing.
 *
 * Every pixel is checked, not only the size: pdf.js that cannot reach its
 * decoders reports no error, and a blank PNG has the right size too.
 */
import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";
import { readFile } from "node:fs/promises";
import {
  CODEC_H,
  CODEC_IMAGES,
  CODEC_W,
  codecPdf,
  faxBlack,
  quadrant,
} from "../src/tests/codec-image-fixtures";
import { readPng } from "../src/tests/read-png";
import { fileInput, waitForHydration } from "./helpers";

const RESULT_TIMEOUT = 60_000;
/** Opaque to the tool, which copies a JPEG without reading its pixels. */
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3]);

const { jpx, jbig2, g4, cmyk, rgb16 } = CODEC_IMAGES;
const everyKind = () =>
  codecPdf([
    jpx,
    { data: JPEG, filter: "DCTDecode", dict: { ColorSpace: "DeviceRGB" } },
    jbig2,
    g4,
    cmyk,
    rgb16,
  ]);

const payload = (name: string, bytes: Uint8Array) => ({
  name,
  mimeType: "application/pdf",
  buffer: Buffer.from(bytes),
});

/** The requests that carry a body: the tool must send none. */
function watchUploads(page: Page): { sent: string[]; seen: string[] } {
  const watch = { sent: [] as string[], seen: [] as string[] };
  page.on("request", (request) => {
    watch.seen.push(request.url());
    if (request.method() !== "GET") watch.sent.push(request.url());
  });
  return watch;
}

async function saved(page: Page, button: RegExp | string): Promise<JSZip> {
  const download = page.waitForEvent("download", { timeout: RESULT_TIMEOUT });
  await page.getByRole("button", { name: button }).click();
  return JSZip.loadAsync(await readFile(await (await download).path()));
}

const file = async (zip: JSZip, name: string) => {
  const entry = zip.file(name);
  expect(entry, `${name} is not in ${Object.keys(zip.files)}`).not.toBeNull();
  return entry!.async("uint8array");
};

/** How many pixels of a downloaded PNG differ from `want`. */
async function wrongPixels(
  zip: JSZip,
  name: string,
  want: (x: number, y: number) => readonly number[],
): Promise<number> {
  const png = readPng(await file(zip, name));
  expect([png.width, png.height]).toEqual([CODEC_W, CODEC_H]);
  let wrong = 0;
  for (let y = 0; y < png.height; y += 1)
    for (let x = 0; x < png.width; x += 1)
      if (`${png.at(x, y)}` !== `${want(x, y)}`) wrong += 1;
  return wrong;
}

const fax = (x: number, y: number) => [faxBlack(x, y) ? 0 : 1];

test("a PDF with one picture of each kind gives every one of them back", async ({
  page,
}) => {
  await page.goto("/tools/extract-images");
  const input = fileInput(page);
  await waitForHydration(input);
  const watch = watchUploads(page);
  await input.setInputFiles(payload("kinds.pdf", await everyKind()));
  await page.getByRole("button", { name: /^extract images$/i }).click();
  await expect(page.getByText("6 images extracted")).toBeVisible({
    timeout: RESULT_TIMEOUT,
  });
  await expect(page.getByText(/\d+ images? skipped/)).toHaveCount(0);
  // The CMYK picture says its colours were converted; nothing else does.
  await expect(page.getByText("1 image saved with a caveat")).toBeVisible();
  await expect(page.getByText(/^Converted from CMYK to RGB/)).toBeVisible();

  const zip = await saved(page, /^download zip/i);
  expect(await file(zip, "page-002-image-001.jpg")).toEqual(JPEG);
  expect(await wrongPixels(zip, "page-001-image-001.png", quadrant)).toBe(0);
  expect(await wrongPixels(zip, "page-003-image-001.png", fax)).toBe(0);
  expect(await wrongPixels(zip, "page-004-image-001.png", fax)).toBe(0);
  const converted = readPng(await file(zip, "page-005-image-001.png"));
  const [r, g, b] = converted.at(0, 0);
  expect([converted.width, converted.height]).toEqual([CODEC_W, CODEC_H]);
  // The CMYK fixture's first quadrant is red ink.
  expect(r! > 200 && g! < 80 && b! < 80, `${[r, g, b]}`).toBe(true);
  const deep = readPng(await file(zip, "page-006-image-001.png"));
  expect(deep.bitDepth).toBe(16);

  // The decoders came from this site, and nothing was sent anywhere.
  expect(watch.seen.some((url) => url.includes("openjpeg"))).toBe(true);
  expect(watch.seen.some((url) => url.includes("jbig2"))).toBe(true);
  expect(watch.sent).toEqual([]);
});

test("a JPEG 2000 picture in calibrated colour is named as converted", async ({
  page,
}) => {
  await page.goto("/tools/extract-images");
  const input = fileInput(page);
  await waitForHydration(input);
  const calibrated = {
    ...jpx,
    dict: {
      ...jpx.dict,
      ColorSpace: ["CalRGB", { WhitePoint: [0.95, 1, 1.09], Gamma: [2, 2, 2] }],
    },
  };
  await input.setInputFiles(
    payload("calibrated.pdf", await codecPdf([jpx, calibrated])),
  );
  await page.getByRole("button", { name: /^extract images$/i }).click();
  await expect(page.getByText("2 images extracted")).toBeVisible({
    timeout: RESULT_TIMEOUT,
  });
  await expect(page.getByText("1 image saved with a caveat")).toBeVisible();
  await expect(page.getByText(/^Converted from CalRGB to RGB/)).toBeVisible();
  const zip = await saved(page, /^download zip/i);
  expect(await wrongPixels(zip, "page-001-image-001.png", quadrant)).toBe(0);
  expect(
    await wrongPixels(zip, "page-002-image-001.png", quadrant),
  ).toBeGreaterThan(0);
});

test("two scanned PDFs in a batch each give their pages", async ({ page }) => {
  await page.goto("/tools/extract-images");
  const input = fileInput(page);
  await waitForHydration(input);
  const watch = watchUploads(page);
  await input.setInputFiles([
    payload("first.pdf", await codecPdf([jpx, g4])),
    payload("second.pdf", await codecPdf([jbig2, cmyk])),
  ]);
  await page.getByRole("button", { name: /^extract from 2/i }).click();
  await expect(
    page.getByRole("heading", { name: "Batch complete. 2 done, 0 failed." }),
  ).toBeVisible({ timeout: RESULT_TIMEOUT });
  await expect(page.getByText(/1 image saved with a caveat/)).toBeVisible();
  await expect(page.getByText(/transparency: open it/)).toHaveCount(0);

  const zip = await saved(page, /^download all/i);
  const names = Object.keys(zip.files).filter((n) => /\.(png|zip)$/.test(n));
  const named = (part: string, image: string) => {
    const hit = names.find((n) => n.includes(part) && n.endsWith(image));
    expect(hit, `${part} ${image} in ${names}`).toBeTruthy();
    return hit!;
  };
  expect(names).toHaveLength(4);
  const one = "page-001-image-001.png";
  const two = "page-002-image-001.png";
  expect(await wrongPixels(zip, named("first", one), quadrant)).toBe(0);
  expect(await wrongPixels(zip, named("first", two), fax)).toBe(0);
  expect(await wrongPixels(zip, named("second", one), fax)).toBe(0);
  expect(watch.sent).toEqual([]);
});

/**
 * A decoder that cannot be fetched costs only the images that need it, and
 * says it was the connection. Until 2026-12-23 a blocked pdf.js worker failed
 * the whole run with the loader's own message, the JPEG included. The second
 * run, with the block lifted, is what "try again" promises: the same file,
 * the same page, no reload. (It said to reload until later that day, when
 * pdf.js kept what had failed.)
 */
for (const [what, blocked, kept, lost] of [
  ["pdf.js", /pdf\.worker/, 2, 4],
  ["the codec files", /pdfjs-wasm/, 3, 3],
] as const)
  test(`when ${what} cannot be fetched the other images still come out, and Scan again brings the rest`, async ({
    page,
    context,
  }) => {
    // The context's route, since the page's does not see a worker's requests.
    let refused = 0;
    await context.route(blocked, (route) => {
      refused += 1;
      return route.abort("internetdisconnected");
    });
    const extract = async () => {
      const input = fileInput(page);
      await waitForHydration(input);
      await input.setInputFiles(payload("kinds.pdf", await everyKind()));
      await page.getByRole("button", { name: /^extract images$/i }).click();
    };
    await page.goto("/tools/extract-images");
    await extract();
    await expect(page.getByText(`${kept} images extracted`)).toBeVisible({
      timeout: RESULT_TIMEOUT,
    });
    await expect(page.getByText(`${lost} images skipped`)).toBeVisible();
    await expect(
      page.getByText(/did not load: check your connection and try again/),
    ).toBeVisible();
    expect(refused).toBeGreaterThan(0);
    const zip = await saved(page, /^download zip/i);
    expect(await file(zip, "page-002-image-001.jpg")).toEqual(JPEG);

    await context.unroute(blocked);
    await page.getByRole("button", { name: "Scan again" }).click();
    await page.getByRole("button", { name: /^extract images$/i }).click();
    await expect(page.getByText("6 images extracted")).toBeVisible({
      timeout: RESULT_TIMEOUT,
    });
  });
