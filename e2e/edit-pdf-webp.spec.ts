import { test, expect, type Page } from "@playwright/test";
import { fileInput, makePdfBytes, waitForHydration } from "./helpers";
import { captureDownload, pdfPageImages } from "./client-proof/artifacts";
import { axeViolations } from "./chat-citations-fixture";

/**
 * Audit edit-pdf#7 (2026-12-06), on the SERVED page: a WebP picture goes into
 * Edit PDF, and a WebP signature into Sign PDF, and the downloaded PDF holds
 * it as an image. The WebP is made by THIS browser's own encoder, so it is a
 * real one; a PNG through the same path is the positive control.
 *
 * Review 2026-12-06: every WebP was made a lossless PNG, so a 525 KB WebP
 * photo made a 3.98 MB PDF (8x its JPEG twin's) and a 4.3 MB phone-size one
 * was refused as "must be a PNG, JPG or WebP picture under 10 MB". The photo
 * cases below hold the PDF a WebP photo makes to its JPEG twin's size, and a
 * phone-size one to being taken; a transparent WebP still lands as a PNG.
 *
 * Every wait has its own bound: a number literal, as the wait reader asks.
 */
const STEP_MS = 20_000;
/** Edit PDF's picture limit (MAX_EDIT_IMAGE_BYTES), for the health checks. */
const LIMIT_BYTES = 10 * 1024 * 1024;

/**
 * A photo-like picture (a gradient with seeded grain, which compresses as a
 * photo does, not as a flat drawing), encoded by the browser as `type`.
 */
async function photo(
  page: Page,
  type: string,
  width: number,
  height: number,
  quality = 0.92,
): Promise<Buffer> {
  const b64 = await page.evaluate(
    ({ mime, w, h, q }) => {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d")!;
      const img = ctx.createImageData(w, h);
      let seed = 12345;
      for (let i = 0; i < w * h; i++) {
        seed = (seed * 1103515245 + 12345) >>> 0;
        const grain = (seed >>> 24) % 48;
        const x = i % w;
        const y = (i / w) | 0;
        img.data[i * 4] = ((x * 200) / w + grain) | 0;
        img.data[i * 4 + 1] = ((y * 180) / h + grain) | 0;
        img.data[i * 4 + 2] = (((x + y) * 120) / (w + h) + 60 + grain) | 0;
        img.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
      return canvas.toDataURL(mime, q).split(",")[1]!;
    },
    { mime: type, w: width, h: height, q: quality },
  );
  return Buffer.from(b64, "base64");
}

/** A dark scribble on a TRANSPARENT canvas, encoded as WebP (with alpha). */
async function transparentWebp(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 240;
    canvas.height = 80;
    const ctx = canvas.getContext("2d")!;
    ctx.strokeStyle = "#101828";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(20, 60);
    ctx.bezierCurveTo(60, 0, 120, 80, 220, 20);
    ctx.stroke();
    return canvas.toDataURL("image/webp").split(",")[1]!;
  });
  return Buffer.from(b64, "base64");
}

/** A dark scribble on white, encoded by the browser as `type`. */
async function picture(page: Page, type: string): Promise<Buffer> {
  const b64 = await page.evaluate((mime) => {
    const canvas = document.createElement("canvas");
    canvas.width = 240;
    canvas.height = 80;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 240, 80);
    ctx.strokeStyle = "#101828";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(20, 60);
    ctx.bezierCurveTo(60, 0, 120, 80, 220, 20);
    ctx.stroke();
    return canvas.toDataURL(mime).split(",")[1]!;
  }, type);
  return Buffer.from(b64, "base64");
}

function isWebp(bytes: Buffer): boolean {
  return (
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  );
}

async function openPdf(page: Page, slug: string) {
  await page.goto(`/tools/${slug}`);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "contract.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await makePdfBytes("contract", 1)),
  });
  await expect(page.locator('[data-editor-page="0"]')).toBeVisible({
    timeout: STEP_MS,
  });
}

const status = (page: Page) =>
  page.locator("[data-wysiwyg-editor] > [role=status]");

async function clickPage(page: Page) {
  const sheet = page.locator('[data-editor-page="0"]');
  await sheet.scrollIntoViewIfNeeded();
  const box = (await sheet.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.6);
}

async function downloadImages(page: Page) {
  const bytes = await captureDownload(
    page,
    page.getByRole("button", { name: /apply & download/i }),
  );
  return (await pdfPageImages(bytes))[0] ?? [];
}

for (const [kind, mime] of [
  ["WebP", "image/webp"],
  ["PNG (positive control)", "image/png"],
] as const) {
  test(`Edit PDF: a ${kind} picture lands in the downloaded PDF as an image`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openPdf(page, "edit-pdf");
    const bytes = await picture(page, mime);
    // Health: the browser really wrote the format this case is about.
    expect(isWebp(bytes)).toBe(mime === "image/webp");
    // Before the pick: the source PDF has no image on its page.
    await page.getByLabel(/^Choose a PNG, JPG or WebP image/).setInputFiles({
      name: `photo.${mime.split("/")[1]}`,
      mimeType: mime,
      buffer: bytes,
    });
    await expect(status(page)).toContainText("Image ready", {
      timeout: STEP_MS,
    });
    await expect(page.getByText("must be a PNG")).toHaveCount(0);
    await clickPage(page);
    await expect(status(page)).toContainText("Image placed", {
      timeout: STEP_MS,
    });
    const images = await downloadImages(page);
    expect(images.length).toBeGreaterThan(0);
    const placed = images.filter((i) => i.width === 240 && i.height === 80);
    expect(placed).toHaveLength(1);
    // An opaque picture, WebP or JPEG-able, is not stored as a lossless PNG
    // only because it came as a WebP: the WebP lands as a JPEG.
    if (mime === "image/webp") expect(placed[0]!.filter).toBe("/DCTDecode");
  });

  test(`Sign PDF: a ${kind} signature lands in the downloaded PDF as an image`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openPdf(page, "sign-pdf");
    const bytes = await picture(page, mime);
    expect(isWebp(bytes)).toBe(mime === "image/webp");
    await page.getByRole("tab", { name: "Upload" }).click();
    const zone = page
      .locator("[data-drop-sheet]")
      .filter({ hasText: "Drop a signature image, or" });
    await expect(zone).toBeVisible({ timeout: STEP_MS });
    // The picker lists WebP, so the file chooser does not grey it out.
    const picker = zone.locator('input[type="file"]');
    await expect(picker).toHaveAttribute("accept", /image\/webp/);
    await picker.setInputFiles({
      name: `signature.${mime.split("/")[1]}`,
      mimeType: mime,
      buffer: bytes,
    });
    await expect(page.getByAltText("Signature preview")).toBeVisible({
      timeout: STEP_MS,
    });
    await page.getByRole("button", { name: "Use signature" }).click();
    await expect(page.locator("[data-signature-ready]")).toBeVisible({
      timeout: STEP_MS,
    });
    await clickPage(page);
    await expect(status(page)).toContainText("Signature placed", {
      timeout: STEP_MS,
    });
    const images = await downloadImages(page);
    expect(images.length).toBeGreaterThan(0);
  });
}

/** Place `bytes` as Edit PDF's picture, and return the downloaded PDF. */
async function placeInEdit(
  page: Page,
  name: string,
  mime: string,
  bytes: Buffer,
) {
  await page.getByLabel(/^Choose a PNG, JPG or WebP image/).setInputFiles({
    name,
    mimeType: mime,
    buffer: bytes,
  });
  await expect(status(page)).toContainText("Image ready", { timeout: STEP_MS });
  await clickPage(page);
  await expect(status(page)).toContainText("Image placed", {
    timeout: STEP_MS,
  });
  return captureDownload(
    page,
    page.getByRole("button", { name: /apply & download/i }),
  );
}

test("Edit PDF: a WebP photo makes a PDF about the size its JPEG twin makes, stored as a JPEG", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openPdf(page, "edit-pdf");
  const webp = await photo(page, "image/webp", 1600, 1200);
  const jpeg = await photo(page, "image/jpeg", 1600, 1200);
  expect(isWebp(webp)).toBe(true);
  // Health: a photo-size picture, not a few hundred bytes of flat colour.
  expect(webp.length).toBeGreaterThan(100_000);
  const fromWebp = await placeInEdit(page, "photo.webp", "image/webp", webp);
  const webpImages = (await pdfPageImages(fromWebp))[0] ?? [];
  expect(
    webpImages.filter((i) => i.width === 1600 && i.height === 1200),
  ).toEqual([expect.objectContaining({ filter: "/DCTDecode" })]);
  // POSITIVE CONTROL: the same picture as a JPEG, through the same page.
  await openPdf(page, "edit-pdf");
  const fromJpeg = await placeInEdit(page, "photo.jpg", "image/jpeg", jpeg);
  // The lossless-PNG version made 8x; a re-encoded JPEG is within 2x.
  expect(fromWebp.length).toBeLessThan(fromJpeg.length * 2);
});

test("Edit PDF: a phone-size WebP photo under the limit is taken, not refused", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openPdf(page, "edit-pdf");
  const webp = await photo(page, "image/webp", 3000, 2250);
  // Health: a WebP under the limit, whose lossless PNG would not be.
  expect(isWebp(webp)).toBe(true);
  expect(webp.length).toBeLessThan(LIMIT_BYTES);
  expect(webp.length).toBeGreaterThan(1_000_000);
  await page.getByLabel(/^Choose a PNG, JPG or WebP image/).setInputFiles({
    name: "photo.webp",
    mimeType: "image/webp",
    buffer: webp,
  });
  await expect(status(page)).toContainText("Image ready", { timeout: STEP_MS });
  await expect(page.getByText(/must be a PNG|is over 10 MB/)).toHaveCount(0);
});

test("Edit PDF: a WebP with transparency still lands as a PNG (a JPEG cannot keep it)", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openPdf(page, "edit-pdf");
  const webp = await transparentWebp(page);
  expect(isWebp(webp)).toBe(true);
  const pdf = await placeInEdit(page, "logo.webp", "image/webp", webp);
  const placed = ((await pdfPageImages(pdf))[0] ?? []).filter(
    (i) => i.width === 240 && i.height === 80,
  );
  expect(placed).toEqual([expect.objectContaining({ filter: "/FlateDecode" })]);
});

test("Sign PDF: on a computer there is no Take a photo (capture would be a second file dialog)", async ({
  page,
}) => {
  await openPdf(page, "sign-pdf");
  await page.getByRole("tab", { name: "Upload" }).click();
  await expect(
    page
      .locator("[data-drop-sheet]")
      .filter({ hasText: "Drop a signature image, or" }),
  ).toBeVisible({ timeout: STEP_MS });
  await expect(page.getByRole("button", { name: "Take a photo" })).toHaveCount(
    0,
  );
  await expect(page.locator("input[type=file][capture]")).toHaveCount(0);
});

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("Sign PDF: Take a photo is its own camera input, beside the gallery picker, and passes axe", async ({
    page,
  }) => {
    await openPdf(page, "sign-pdf");
    // Health: this context really reports a touch screen.
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    await page.getByRole("tab", { name: "Upload" }).click();
    await expect(
      page.getByRole("button", { name: "Take a photo" }),
    ).toBeVisible({
      timeout: STEP_MS,
    });
    const camera = page.locator('input[type="file"][capture="environment"]');
    await expect(camera).toHaveCount(1);
    await expect(camera).toHaveAttribute(
      "accept",
      "image/png,image/jpeg,image/webp",
    );
    // The gallery picker carries no capture, so Android still offers the gallery.
    await expect(
      page
        .locator("[data-drop-sheet]")
        .filter({ hasText: "Drop a signature image, or" })
        .locator("input[type=file][capture]"),
    ).toHaveCount(0);
    expect(await axeViolations(page)).toEqual([]);
  });
});
