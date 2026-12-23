import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { SIGNATURE_INKS, inkRgb } from "../src/lib/pdf/editor/signature-ink";
import { sceneBmp } from "../src/tests/scan-scene";
import { fileInput, makePdfBytes, waitForHydration } from "./helpers";

/**
 * Sign PDF's "Download as PNG" (audit catalogue-missing-tools#11) on the
 * served build: a typed, a drawn and a photographed signature, each saved and
 * its pixels read back. See-through at every corner, ink in the middle, in
 * the ink that was picked, and nothing sent anywhere.
 */

const UI_TIMEOUT = 30_000;

async function openPanel(page: Page) {
  await page.goto("/tools/sign-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "contract.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await makePdfBytes("contract")),
  });
  const panel = page.getByRole("region", { name: "Create a signature" });
  await expect(panel).toBeVisible({ timeout: UI_TIMEOUT });
  return panel;
}

/** Press the button; the file's name, size, corner alphas and mean ink. */
async function save(page: Page, name = "Download as PNG") {
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    page.getByRole("button", { name }).click(),
  ]);
  const bytes = readFileSync((await download.path())!);
  const read = await page.evaluate(async (b64) => {
    const raw = atob(b64);
    const bitmap = await createImageBitmap(
      new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))]),
    );
    const canvas = document.createElement("canvas");
    const w = (canvas.width = bitmap.width);
    const h = (canvas.height = bitmap.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, w, h);
    const alpha = (x: number, y: number) => data[(y * w + x) * 4 + 3]!;
    let solid = 0;
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4)
      if (data[i + 3]! > 250) {
        solid += 1;
        for (let c = 0; c < 3; c += 1) sum[c]! += data[i + c]!;
      }
    return {
      width: w,
      height: h,
      corners: [
        alpha(0, 0),
        alpha(w - 1, 0),
        alpha(w - 1, h - 1),
        alpha(0, h - 1),
      ],
      ink: solid / (w * h),
      colour: sum.map((v) => Math.round(v / Math.max(1, solid))),
    };
  }, bytes.toString("base64"));
  return { ...read, file: download.suggestedFilename(), bytes };
}

const PNG_MAGIC = "89504e470d0a1a0a";
const near = (a: readonly number[], b: readonly number[]) =>
  Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));

test("a typed, a drawn and a photographed signature each download as a see-through PNG", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") sent.push(`${r.method()} ${r.url()}`);
  });
  const panel = await openPanel(page);
  const blue = SIGNATURE_INKS.find((i) => i.id === "blue")!;
  await panel.getByRole("radio", { name: blue.label }).click();

  // Typed, in the handwriting face the panel opens on.
  await panel.getByLabel("Your name").fill("Ada Lovelace");
  const typed = await save(page);
  expect(typed.file).toBe("signature.png");
  expect(typed.bytes.subarray(0, 8).toString("hex")).toBe(PNG_MAGIC);
  expect(typed.corners).toEqual([0, 0, 0, 0]);
  expect(typed.ink).toBeGreaterThan(0.02);
  expect(typed.ink).toBeLessThan(0.6);
  expect(near(typed.colour, inkRgb(blue.hex))).toBeLessThan(6);
  expect(typed.width).toBeGreaterThan(typed.height * 2);

  // It is that face, not the fallback: Print's letters are another shape.
  await panel.getByRole("radio", { name: "Print" }).click();
  const print = await save(page);
  expect(print.corners).toEqual([0, 0, 0, 0]);
  expect(
    Math.abs(print.width / print.height - typed.width / typed.height),
  ).toBeGreaterThan(0.3);

  // Drawn: one stroke on the pad.
  await panel.getByRole("tab", { name: "Draw" }).click();
  const canvas = panel.getByLabel("Signature drawing area");
  await canvas.scrollIntoViewIfNeeded();
  const pad = (await canvas.boundingBox())!;
  await page.mouse.move(pad.x + pad.width * 0.3, pad.y + pad.height * 0.6);
  await page.mouse.down();
  for (const [x, y] of [
    [0.4, 0.3],
    [0.5, 0.7],
    [0.6, 0.35],
  ] as const)
    await page.mouse.move(pad.x + pad.width * x, pad.y + pad.height * y, {
      steps: 5,
    });
  await page.mouse.up();
  await expect(panel.getByRole("button", { name: "Clear" })).toBeEnabled();
  const drawn = await save(page);
  expect(drawn.file).toBe("signature.png");
  expect(drawn.corners).toEqual([0, 0, 0, 0]);
  expect(drawn.ink).toBeGreaterThan(0.005);
  expect(near(drawn.colour, inkRgb(blue.hex))).toBeLessThan(6);

  // A photo of ink on gray paper, darker towards one side.
  const [w, h] = [600, 300];
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const wave = Math.abs(y - 150 - 60 * Math.sin(x / 40)) < 5;
      const v = wave && x > 100 && x < 500 ? 35 : 205 - x / 40;
      rgba.set([v, v, v, 255], (y * w + x) * 4);
    }
  await panel.getByRole("tab", { name: "Upload" }).click();
  await panel
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: "signature-photo.bmp",
      // The picker takes PNG, JPEG and WebP; the bytes are decoded as they are.
      mimeType: "image/png",
      buffer: sceneBmp({ width: w, height: h, rgba, corners: [] as never }),
    });
  await expect(panel.getByAltText("Signature preview")).toBeVisible({
    timeout: UI_TIMEOUT,
  });
  const photo = await save(page);
  expect(photo.file).toBe("signature.png");
  expect(photo.corners).toEqual([0, 0, 0, 0]);
  expect(photo.ink).toBeGreaterThan(0.02);
  expect(photo.width).toBeLessThan(w - 100);
  expect(Math.max(...photo.colour)).toBeLessThan(80);

  // CONTROL: with the paper kept it is a JPEG, says so, and has no holes.
  await panel.getByLabel("Remove paper background").uncheck();
  const kept = await save(page, "Download as JPEG");
  expect(kept.file).toBe("signature.jpg");
  expect(kept.corners).toEqual([255, 255, 255, 255]);

  // Taking the picture placed nothing and sent nothing.
  await expect(panel).toBeVisible();
  expect(sent).toEqual([]);
});
