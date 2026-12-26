import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { sceneBmp } from "../src/tests/scan-scene";

/** Press the button; the file's name, its size, corner alphas and mean ink. */
export async function saveSignature(
  page: Page,
  name = "Download as PNG",
): Promise<{
  file: string;
  width: number;
  height: number;
  corners: number[];
  ink: number;
  colour: number[];
}> {
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 30_000 }),
    page.getByRole("button", { name }).click(),
  ]);
  const bytes = readFileSync((await download.path())!);
  return {
    file: download.suggestedFilename(),
    ...(await readPicture(page, bytes)),
  };
}

/** A PNG's size, its corners' alphas and its ink, read by the page. */
export function readPicture(page: Page, bytes: Buffer) {
  return page.evaluate(async (b64) => {
    const bitmap = await createImageBitmap(
      new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]),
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
}

/** How much of the pad has ink on it, 0 to 1, for each side of it. */
export function inkOnPad(
  pad: Locator,
): Promise<{ left: number; right: number }> {
  return pad.evaluate((el) => {
    const canvas = el as HTMLCanvasElement;
    const { width, height } = canvas;
    const half = (from: number) => {
      const { data } = canvas
        .getContext("2d")!
        .getImageData(from, 0, width / 2, height);
      let on = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) on += 1;
      return on / (data.length / 4);
    };
    return { left: half(0), right: half(width / 2) };
  });
}

/** The largest difference between two colours, in one channel. */
export const colourGap = (a: readonly number[], b: readonly number[]) =>
  Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));

/** A photo of ink on gray paper, darker towards one side. */
export function signaturePhoto() {
  const [width, height] = [600, 300];
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const wave = Math.abs(y - 150 - 60 * Math.sin(x / 40)) < 5;
      const v = wave && x > 100 && x < 500 ? 35 : 205 - x / 40;
      rgba.set([v, v, v, 255], (y * width + x) * 4);
    }
  return {
    name: "signature-photo.bmp",
    // The picker takes PNG, JPEG and WebP; the bytes are decoded as they are.
    mimeType: "image/png",
    buffer: sceneBmp({ width, height, rgba, corners: [] as never }),
  };
}
