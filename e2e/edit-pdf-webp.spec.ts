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
 * Every wait has its own bound: a number literal, as the wait reader asks.
 */
const STEP_MS = 20_000;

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
    await page
      .getByLabel(/^Choose a PNG, JPG or WebP image/)
      .setInputFiles({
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
    expect(images.some((i) => i.width === 240 && i.height === 80)).toBe(true);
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

test("Sign PDF: Take a photo is its own camera input, beside the gallery picker, and passes axe", async ({
  page,
}) => {
  await openPdf(page, "sign-pdf");
  await page.getByRole("tab", { name: "Upload" }).click();
  await expect(page.getByRole("button", { name: "Take a photo" })).toBeVisible({
    timeout: STEP_MS,
  });
  const camera = page.locator('input[type="file"][capture="environment"]');
  await expect(camera).toHaveCount(1);
  await expect(camera).toHaveAttribute("accept", "image/*");
  // The gallery picker carries no capture, so Android still offers the gallery.
  await expect(
    page
      .locator("[data-drop-sheet]")
      .filter({ hasText: "Drop a signature image, or" })
      .locator("input[type=file][capture]"),
  ).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
});
