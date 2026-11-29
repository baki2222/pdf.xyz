import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { BLUE, RED, bmpOf, gifOf } from "../src/tests/image-format-fixtures";
import { pdfImages, pdfPageImages } from "./client-proof/artifacts";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Scan to PDF takes WebP, GIF and BMP photos (audit scan-to-pdf#3), proven
 * on the DOWNLOADED PDF: three photos in, three pages out, each holding one
 * image at its photo's own pixel size, decoded back in the browser to the
 * photo's colour (the GIF as its first, red, frame). A text file dropped
 * with them is still refused.
 */

const UI_TIMEOUT = 30_000;

async function webpInPage(page: Page): Promise<Buffer> {
  const url = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 40;
    canvas.height = 30;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "rgb(0,0,255)";
    ctx.fillRect(0, 0, 40, 30);
    return canvas.toDataURL("image/webp", 0.92);
  });
  expect(url.startsWith("data:image/webp")).toBe(true);
  return Buffer.from(url.split(",")[1]!, "base64");
}

/** The centre pixel of a JPEG, decoded by the browser. */
async function centre(page: Page, jpeg: Buffer): Promise<number[]> {
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(
      new Blob([bytes], { type: "image/jpeg" }),
    );
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(
      bitmap.width >> 1,
      bitmap.height >> 1,
      1,
      1,
    );
    return [data[0]!, data[1]!, data[2]!];
  }, jpeg.toString("base64"));
}

test("WebP, GIF and BMP photos become pages; a text file is refused", async ({
  page,
}) => {
  await page.goto("/tools/scan-to-pdf");
  const webp = await webpInPage(page);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles([
    { name: "a.webp", mimeType: "image/webp", buffer: webp },
    { name: "b.gif", mimeType: "image/gif", buffer: gifOf(12, 8, [RED, BLUE]) },
    { name: "c.bmp", mimeType: "image/bmp", buffer: bmpOf(20, 10, BLUE) },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hi") },
  ]);
  await expect(
    page.getByText("notes.txt: Choose JPG, PNG, WebP, GIF or BMP photos."),
  ).toBeVisible({ timeout: UI_TIMEOUT });
  await expect(page.locator("[data-scan-page]")).toHaveCount(3, {
    timeout: UI_TIMEOUT,
  });

  // Original keeps each photo's colour, so the decoded pixel can be checked.
  await page.getByRole("button", { name: "Original", exact: true }).click();
  await page.locator("main [data-run-trigger]").first().click();
  const button = page.getByRole("button", { name: "Download PDF" });
  await expect(button).toBeVisible({ timeout: UI_TIMEOUT });
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    button.click(),
  ]);
  const pdf = readFileSync((await download.path())!);

  const perPage = await pdfPageImages(pdf);
  expect(perPage.map((images) => images.length)).toEqual([1, 1, 1]);
  expect(perPage.map(([image]) => [image!.width, image!.height])).toEqual([
    [40, 30],
    [12, 8],
    [20, 10],
  ]);
  const images = await pdfImages(pdf);
  expect(images).toHaveLength(3);
  const near = (got: number[], want: number[]) =>
    got.every((v, i) => Math.abs(v - want[i]!) < 40);
  // Each image found by its photo's size (they are all different).
  for (const [width, colour, label] of [
    [40, BLUE, "webp"],
    [12, RED, "gif first frame"],
    [20, BLUE, "bmp"],
  ] as const) {
    const image = images.find((i) => i.width === width)!;
    expect(image.filter, label).toBe("/DCTDecode");
    const got = await centre(page, image.bytes);
    expect(near(got, [...colour]), `${label} ${got}`).toBe(true);
  }
});
