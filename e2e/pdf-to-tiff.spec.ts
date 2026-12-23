import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";
import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import { drawRasterImage, embedRasterImage } from "../src/lib/pdf/raster-image";
import {
  decodeTiffPage,
  readTiffPages,
  tiffRasterRgba,
} from "../src/lib/pdf/tiff";
import { makeJpegFixtureInPage } from "./client-proof/fixtures";
import { captureNamedDownload } from "./client-proof/artifacts";
import { fileInput, waitForHydration } from "./helpers";

/**
 * PDF to TIFF through the served page, on the file the browser saves (audit
 * catalogue-missing-tools#4 and search-demand#9). The pixels are read with
 * `tiff.ts`, a reader that shares no code with the writer, and compared with
 * the PNG that PDF to PNG saves of the same page at the same DPI, decoded by
 * the browser: the same page, drawn by pdf.js in the same browser, through
 * another tool.
 *
 * `TIFF_KEEP=<dir>` also writes each file there, for readers outside this
 * repository (libtiff through Pillow, Windows' image codecs, ffmpeg).
 */

const KEEP = process.env.TIFF_KEEP;
function keep(name: string, bytes: Buffer): void {
  if (!KEEP) return;
  mkdirSync(KEEP, { recursive: true });
  writeFileSync(path.join(KEEP, name), bytes);
}

/** Text in black and grey, a photo, a turned, a cropped and a wider page. */
async function reportPdf(page: Page): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const photo = await embedRasterImage(
    doc,
    (await makeJpegFixtureInPage(page, "photo.jpg", 320, 240)).bytes,
    "jpg",
  );
  const draw = (sheet: ReturnType<typeof doc.addPage>, label: string) => {
    [0, 0.53, 0.67].forEach((shade, i) =>
      sheet.drawText(`${label}: a line of text ${i + 1}`, {
        x: 24,
        y: 170 - i * 22,
        size: 12,
        font,
        color: rgb(shade, shade, shade),
      }),
    );
    sheet.drawRectangle({
      x: 24.4,
      y: 20,
      width: 80,
      height: 60,
      color: rgb(0.1, 0.4, 0.75),
    });
  };
  draw(doc.addPage([300, 200]), "Text");
  const second = doc.addPage([300, 200]);
  draw(second, "Photo");
  drawRasterImage(second, photo, { x: 130, y: 16, width: 140, height: 105 });
  const turned = doc.addPage([300, 200]);
  draw(turned, "Turned");
  turned.setRotation(degrees(90));
  const cropped = doc.addPage([300, 200]);
  draw(cropped, "Cropped");
  cropped.setCropBox(10, 10, 180, 180);
  draw(doc.addPage([420, 260]), "Wider");
  return Buffer.from(await doc.save());
}

async function open(page: Page, tool: string, pdf: Buffer): Promise<void> {
  await page.goto(`/tools/${tool}`);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "report.pdf",
    mimeType: "application/pdf",
    buffer: pdf,
  });
}

const press = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name }).click();

/** The PNGs PDF to PNG saves at 300 DPI, as RGBA the browser decoded. */
async function pngPages(
  page: Page,
  pdf: Buffer,
): Promise<{ width: number; height: number; rgba: Buffer }[]> {
  await open(page, "pdf-to-png", pdf);
  await press(page, /^Print/);
  await press(page, /^Render 5 pages$/);
  const { bytes: buffer } = await captureNamedDownload(
    page,
    page.getByRole("button", { name: /^Download ZIP/ }),
  );
  const zip = await JSZip.loadAsync(buffer);
  const out = [];
  for (const name of Object.keys(zip.files).sort()) {
    const { width, height, base64 } = await page.evaluate(
      async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const bitmap = await createImageBitmap(
          new Blob([bytes], { type: "image/png" }),
        );
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
        let text = "";
        for (let i = 0; i < data.length; i += 32768)
          text += String.fromCharCode(...data.subarray(i, i + 32768));
        return {
          width: bitmap.width,
          height: bitmap.height,
          base64: btoa(text),
        };
      },
      await zip.file(name)!.async("base64"),
    );
    out.push({ width, height, rgba: Buffer.from(base64, "base64") });
  }
  return out;
}

async function readTiff(bytes: Buffer) {
  const data = new Uint8Array(bytes);
  return Promise.all(
    readTiffPages("report.tif", data).map(async (page) => ({
      page,
      rgba: tiffRasterRgba(await decodeTiffPage("report.tif", data, page)),
    })),
  );
}

/** BT.601 luma, the weights the tool's greys use. */
const luma = (p: Buffer, i: number) =>
  0.299 * p[i]! + 0.587 * p[i + 1]! + 0.114 * p[i + 2]!;

test("the saved TIFF holds every page as pdf.js draws it: colour, grey and Group 4", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto("/tools/pdf-to-tiff");
  const pdf = await reportPdf(page);
  keep("report.pdf", pdf);
  const drawn = await pngPages(page, pdf);
  expect(drawn).toHaveLength(5);

  await open(page, "pdf-to-tiff", pdf);
  await press(page, /^Convert 5 pages$/);
  await expect(
    page.getByRole("heading", { name: "TIFF ready, 5 pages" }),
  ).toBeVisible({ timeout: 60_000 });
  const colour = await captureNamedDownload(
    page,
    page.getByRole("button", { name: "Download TIFF", exact: true }),
  );
  keep("colour.tif", colour.bytes);
  expect(colour.name).toBe("report.tif");
  const colourPages = await readTiff(colour.bytes);
  expect(colourPages.map(({ page: p }) => [p.width, p.height])).toEqual(
    drawn.map((d) => [d.width, d.height]),
  );
  colourPages.forEach(({ page: p, rgba }, i) => {
    expect([p.compression, p.dpi?.x, p.dpi?.y]).toEqual([5, 300, 300]);
    expect(
      Buffer.compare(Buffer.from(rgba), drawn[i]!.rgba),
      `page ${i + 1} differs from the PNG`,
    ).toBe(0);
  });

  await press(page, "Back to adjust");
  await press(page, "Grayscale");
  await press(page, /^Convert 5 pages$/);
  const grey = await captureNamedDownload(
    page,
    page.getByRole("button", { name: "Download TIFF", exact: true }),
  );
  keep("grey.tif", grey.bytes);
  const greyPages = await readTiff(grey.bytes);
  greyPages.forEach(({ rgba }, i) => {
    let worst = 0;
    for (let n = 0; n < rgba.length; n += 4)
      worst = Math.max(worst, Math.abs(rgba[n]! - luma(drawn[i]!.rgba, n)));
    expect(worst, `page ${i + 1} grey against the PNG's luma`).toBeLessThan(
      1.01,
    );
  });

  await press(page, "Back to adjust");
  await press(page, "Black & white");
  await press(page, /^Convert 5 pages$/);
  const bw = await captureNamedDownload(
    page,
    page.getByRole("button", { name: "Download TIFF", exact: true }),
  );
  keep("bw.tif", bw.bytes);
  const bwPages = await readTiff(bw.bytes);
  bwPages.forEach(({ page: p, rgba }, i) => {
    expect([p.compression, p.bits, p.dpi?.x]).toEqual([4, 1, 300]);
    let wrong = 0;
    let black = 0;
    for (let n = 0; n < rgba.length; n += 4) {
      const level = luma(drawn[i]!.rgba, n);
      if (rgba[n] === 0) black++;
      // Either side of the cut, a level clear; at it, rounding decides.
      if (rgba[n] === 0 ? level > 191 : level < 189) wrong++;
    }
    expect(wrong, `page ${i + 1} pixels on the wrong side of the cut`).toBe(0);
    expect(black).toBeGreaterThan(5000);
  });
});

test("one TIFF per page arrives as a ZIP of files numbered as in the PDF", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/tools/pdf-to-tiff");
  const pdf = await reportPdf(page);
  await open(page, "pdf-to-tiff", pdf);
  await press(page, "Black & white");
  await press(page, /^Fax/);
  await press(page, "Select pages");
  await page.getByPlaceholder("e.g. 1-3, 5").fill("2, 4-5");
  await press(page, "One TIFF per page");
  await press(page, /^Convert 3 pages$/);
  const zip = await captureNamedDownload(
    page,
    page.getByRole("button", { name: "Download ZIP (3 TIFFs)" }),
  );
  keep("each.zip", zip.bytes);
  expect(zip.name).toBe("report-tiff.zip");
  const files = await JSZip.loadAsync(zip.bytes, { checkCRC32: true });
  expect(Object.keys(files.files)).toEqual([
    "report-page-2.tif",
    "report-page-4.tif",
    "report-page-5.tif",
  ]);
  const cropped = await readTiff(
    await files.file("report-page-4.tif")!.async("nodebuffer"),
  );
  expect(cropped.map(({ page: p }) => [p.width, p.height, p.dpi?.x])).toEqual([
    [500, 500, 200],
  ]);
});

test("Black & white names the page whose highlighter turned black, and an early Cancel keeps the keyboard", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const fill of [rgb(1, 1, 0), rgb(0, 1, 1), rgb(0.68, 0.85, 0.9)]) {
    const sheet = doc.addPage([612, 792]);
    sheet.drawRectangle({ x: 70, y: 596, width: 300, height: 16, color: fill });
    const text = "The highlighted line of a report, in 12 point text";
    sheet.drawText(text, { x: 72, y: 600, size: 12, font });
    sheet.drawText(text, { x: 72, y: 560, size: 12, font });
  }
  await page.goto("/tools/pdf-to-tiff");
  await open(page, "pdf-to-tiff", Buffer.from(await doc.save()));
  await press(page, "Black & white");
  const convert = page.getByRole("button", { name: /^Convert 3 pages$/ });
  await convert.focus();
  // Pressed in the same frame as it appears, before a page is done.
  await page.evaluate(() => {
    new MutationObserver((_, seen) => {
      const cancel = [...document.querySelectorAll("button")].find(
        (b) => b.textContent === "Cancel",
      );
      if (!cancel) return;
      seen.disconnect();
      cancel.focus();
      cancel.click();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.keyboard.press("Enter");
  await expect(
    page.getByText(
      "Converting was stopped before the first page was finished.",
    ),
  ).toHaveCount(1);
  await expect(convert).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "TIFF ready, 3 pages" }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/turned black, and dark text/)).toHaveText(
    /^A coloured or shaded area on page 2 turned black/,
  );
  const saved = await captureNamedDownload(
    page,
    page.getByRole("button", { name: "Download TIFF", exact: true }),
  );
  keep("highlighter.tif", saved.bytes);
});

test("every control works from the keyboard", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/tools/pdf-to-tiff");
  await open(page, "pdf-to-tiff", await reportPdf(page));
  const colour = page.getByRole("button", { name: "Colour", exact: true });
  await expect(colour).toHaveAttribute("aria-pressed", "true");
  await colour.focus();
  const reached: string[] = [];
  for (let i = 0; i < 14; i++) {
    const label = await page.evaluate(
      () => document.activeElement?.textContent?.trim() ?? "",
    );
    reached.push(label);
    if (/^Black & white|^Fax|^One TIFF per page/.test(label))
      await page.keyboard.press("Space");
    if (/^Convert/.test(label)) break;
    await page.keyboard.press("Tab");
  }
  expect(reached).toEqual([
    "Colour",
    "Grayscale",
    "Black & white",
    "Screen150 DPI",
    "Fax200 DPI",
    "Archive300 DPI",
    "Fine400 DPI",
    "Finest600 DPI",
    "All pages",
    "Select pages",
    "One TIFF",
    "One TIFF per page",
    "Convert 5 pages",
  ]);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "5 TIFF files ready" }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    page.getByText(/^Black & white · CCITT Group 4 · 200 DPI/),
  ).toBeVisible();
});
