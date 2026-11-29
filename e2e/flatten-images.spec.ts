import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  StandardFonts,
} from "pdf-lib";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Flatten PDF's "Flatten to images" (audit flatten-pdf#4) in the served page:
 * a filled form goes in, 100 DPI is chosen, and the DOWNLOAD is read — one
 * image per page, its pixel width the page width / 72 x 100, no font, no
 * field, no annotation.
 */

const WAIT_MS = 30_000;

async function formPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText("Application", { x: 60, y: 720, size: 18, font });
  const field = doc.getForm().createTextField("name");
  field.setText("Ada Lovelace");
  field.addToPage(page, { x: 60, y: 600, width: 300, height: 30 });
  doc.addPage([300, 420]);
  return Buffer.from(await doc.save());
}

test("Flatten to images at 100 DPI: every page of the download is one picture", async ({
  page,
}) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
  await page.goto("/tools/flatten-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "form.pdf",
    mimeType: "application/pdf",
    buffer: await formPdf(),
  });
  await expect(page.getByText("Found 1 fillable form field.")).toBeVisible({
    timeout: WAIT_MS,
  });
  await page.getByRole("radio", { name: "Flatten to images" }).click();
  await page.getByRole("radio", { name: "100 DPI" }).click();
  // The markup option is a fields-only choice; pictures draw everything.
  await expect(
    page.getByRole("checkbox", { name: /Also flatten comments and markup/ }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Flatten to images" }).click();
  await expect(
    page.getByText("2 pages saved as pictures at 100 DPI", { exact: false }),
  ).toBeVisible({ timeout: WAIT_MS });

  const saved = page.waitForEvent("download", { timeout: WAIT_MS });
  await page
    .getByRole("button", { name: "Download flattened PDF" })
    .click({ timeout: WAIT_MS });
  const download = await saved;
  expect(download.suggestedFilename()).toBe("form-flattened.pdf");
  const doc = await PDFDocument.load(readFileSync((await download.path())!));
  expect(doc.getPageCount()).toBe(2);
  expect(doc.catalog.get(PDFName.of("AcroForm"))).toBeUndefined();
  for (const [index, width] of [
    [0, 612],
    [1, 300],
  ] as const) {
    const leaf = doc.getPage(index).node;
    // pdf-lib gives a loaded page an empty /Annots; it must stay empty.
    const annots = leaf.lookup(PDFName.of("Annots"));
    expect(annots instanceof PDFArray ? annots.size() : 0).toBe(0);
    const resources = leaf.Resources()!;
    const fonts = resources.lookup(PDFName.of("Font"));
    expect(fonts instanceof PDFDict ? fonts.keys() : []).toEqual([]);
    const xobjects = resources.lookup(PDFName.of("XObject"), PDFDict);
    const streams = xobjects.keys().map((k) => xobjects.lookup(k));
    expect(streams).toHaveLength(1);
    const image = streams[0] as PDFRawStream;
    expect(image.dict.get(PDFName.of("Subtype"))).toBe(PDFName.of("Image"));
    const px = (image.dict.lookup(PDFName.of("Width")) as PDFNumber).asNumber();
    expect(Math.abs(px - (width / 72) * 100)).toBeLessThanOrEqual(1);
  }
});
