import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import {
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  StandardFonts,
  rgb,
} from "pdf-lib";
import { uploadFiles } from "./helpers";

/**
 * Grayscale PDF's "Black and white" choice (audit grayscale-pdf#3), proven on
 * the DOWNLOADED file: a page of coloured text through the real page, read
 * back with pdf-lib. Each page image must be declared 1-bit DeviceGray and
 * its inflated stream must be exactly one bit a pixel (rows padded to a
 * byte), so nothing but black and white can be in it. The same file made
 * with "Shades of gray" is the control: 8-bit, and larger.
 */

const RUN_TIMEOUT = 120_000;
const UI_TIMEOUT = 30_000;

async function colourTextPdf(): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 0; n < 2; n++) {
    const page = doc.addPage([612, 792]);
    for (let line = 0; line < 30; line++) {
      page.drawText(
        `Line ${line + 1}: the contract shall be governed by law.`,
        {
          x: 48,
          y: 740 - line * 22,
          size: 12,
          font,
          // Dark blue body, every fifth line a pale "link" blue.
          color: line % 5 === 0 ? rgb(0.42, 0.61, 0.85) : rgb(0.1, 0.1, 0.5),
        },
      );
    }
  }
  const path = join(mkdtempSync(join(tmpdir(), "pdfxyz-e2e-")), "colour.pdf");
  writeFileSync(path, await doc.save());
  return path;
}

async function convert(page: Page, file: string, tone: string) {
  await page.goto("/tools/grayscale-pdf");
  await uploadFiles(page, file);
  const colours = page.getByRole("radiogroup", { name: "Page colours" });
  await expect(colours).toBeVisible({ timeout: UI_TIMEOUT });
  await colours.getByRole("radio", { name: tone }).click();
  await expect(colours.getByRole("radio", { name: tone })).toHaveAttribute(
    "aria-checked",
    "true",
    { timeout: UI_TIMEOUT },
  );
  await page.locator("main [data-run-trigger]").first().click();
  const button = page.getByRole("button", { name: /^Download .* PDF$/ });
  await expect(button).toBeVisible({ timeout: RUN_TIMEOUT });
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    button.click(),
  ]);
  return {
    name: download.suggestedFilename(),
    bytes: new Uint8Array(readFileSync((await download.path())!)),
  };
}

async function pageImages(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const out: { bpc: number; cs: string; w: number; h: number; raw: number }[] =
    [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (d.get(PDFName.of("Subtype"))?.toString() !== "/Image") continue;
    const num = (key: string) => {
      const v = d.get(PDFName.of(key));
      return v instanceof PDFNumber ? v.asNumber() : NaN;
    };
    const filter = String(d.get(PDFName.of("Filter")));
    out.push({
      bpc: num("BitsPerComponent"),
      cs: String(d.get(PDFName.of("ColorSpace"))),
      w: num("Width"),
      h: num("Height"),
      raw:
        filter === "/FlateDecode"
          ? inflateSync(Buffer.from(obj.contents)).length
          : NaN,
    });
  }
  return { pages: doc.getPageCount(), images: out };
}

test("Black and white makes 1-bit pages, smaller than shades of gray", async ({
  page,
}) => {
  test.setTimeout(RUN_TIMEOUT * 3);
  const file = await colourTextPdf();

  const bw = await convert(page, file, "Black and white");
  expect(bw.name).toBe("colour-black-and-white.pdf");
  const bwRead = await pageImages(bw.bytes);
  expect(bwRead.pages).toBe(2);
  expect((await PDFDocument.load(bw.bytes)).getTitle()).toBe(
    "colour (black and white)",
  );
  expect(bwRead.images).toHaveLength(2);
  for (const image of bwRead.images) {
    expect(image.bpc).toBe(1);
    expect(image.cs).toBe("/DeviceGray");
    // One bit a pixel, each row padded to a whole byte: nothing else fits.
    expect(image.raw).toBe(((image.w + 7) >> 3) * image.h);
  }

  const gray = await convert(page, file, "Shades of gray");
  expect(gray.name).toBe("colour-grayscale.pdf");
  const grayRead = await pageImages(gray.bytes);
  // Control: the default output is 8-bit, so the reader above can tell them apart.
  expect(grayRead.images.every((image) => image.bpc === 8)).toBe(true);
  expect(bw.bytes.byteLength).toBeLessThan(gray.bytes.byteLength);
});
