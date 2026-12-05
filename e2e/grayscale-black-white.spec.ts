import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import {
  PDFDict,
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

/**
 * Review of lane w1 (2026-11-29), finding 1, the witness: with a fixed cut,
 * pages on paper darker than it came out solid black (black shares
 * [1, 1, 0.038, 0.032] for paper at gray 0.62, 0.66, 0.75 and 1.0). The cut
 * now follows each page's paper, and a page that is dark all over (a photo)
 * is still black, and named on the result screen.
 */
async function dimScanPdf(): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const paper of [0.62, 0.66, 0.75, 1.0, 0.1]) {
    const page = doc.addPage([612, 792]);
    page.drawRectangle({
      x: 0,
      y: 0,
      width: 612,
      height: 792,
      color: rgb(paper, paper, paper),
    });
    for (let line = 0; line < 30; line++)
      page.drawText(`Line ${line + 1}: the tenant shall pay the rent.`, {
        x: 48,
        y: 740 - line * 22,
        size: 12,
        font,
        color: paper < 0.5 ? rgb(1, 1, 1) : rgb(0, 0, 0),
      });
  }
  const path = join(mkdtempSync(join(tmpdir(), "pdfxyz-e2e-")), "dim.pdf");
  writeFileSync(path, await doc.save());
  return path;
}

/** Each 1-bit page image's share of black pixels, padding bits left out. */
async function blackShares(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  const shares: number[] = [];
  for (const page of doc.getPages()) {
    const xobjects = page.node
      .Resources()!
      .lookup(PDFName.of("XObject"), PDFDict);
    for (const [, ref] of xobjects.entries()) {
      const obj = doc.context.lookup(ref);
      if (!(obj instanceof PDFRawStream)) continue;
      const num = (key: string) =>
        (obj.dict.get(PDFName.of(key)) as PDFNumber).asNumber();
      const [w, h] = [num("Width"), num("Height")];
      expect(num("BitsPerComponent")).toBe(1);
      const bits = inflateSync(Buffer.from(obj.contents));
      const rowBytes = (w + 7) >> 3;
      let black = 0;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          if (!(bits[y * rowBytes + (x >> 3)]! & (0x80 >> (x & 7)))) black++;
      shares.push(black / (w * h));
    }
  }
  return shares;
}

test("Black and white keeps a dim scan's text, and names a page that comes out black", async ({
  page,
}) => {
  test.setTimeout(RUN_TIMEOUT * 2);
  const bw = await convert(page, await dimScanPdf(), "Black and white");
  const shares = await blackShares(bw.bytes);
  expect(shares).toHaveLength(5);
  // Paper pages: text, not a black sheet (the fixed cut gave 1 and 1 here).
  for (const share of shares.slice(0, 4)) {
    expect(share).toBeGreaterThan(0.005);
    expect(share).toBeLessThan(0.2);
  }
  // The dark page stays dark, and the result screen says which it is.
  expect(shares[4]).toBeGreaterThan(0.5);
  await expect(page.locator("[data-gray-mostly-black]")).toHaveText(
    /^Page 5 came out mostly black\./,
    { timeout: UI_TIMEOUT },
  );
});
