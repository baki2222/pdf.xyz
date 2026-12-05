import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { uploadFiles } from "./helpers";

/**
 * Split PDF's file names (audit split-pdf#5), read from the DOWNLOADED ZIP:
 * By text names each file after the text it starts with, and a typed name
 * pattern renames the files in any mode. Each entry is opened with pdf-lib,
 * so a name is checked against the pages actually inside it.
 */

const UI_TIMEOUT = 30_000;

async function invoicesPdf(): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const lines = [
    ["Invoice number INV-0041", "Acme Ltd"],
    ["continued"],
    ["Invoice number INV-0042", "Beta plc"],
    ["continued"],
  ];
  for (const page of lines) {
    const p = doc.addPage([612, 792]);
    page.forEach((text, i) =>
      p.drawText(text, { x: 48, y: 740 - i * 20, size: 14, font }),
    );
  }
  const path = join(mkdtempSync(join(tmpdir(), "pdfxyz-e2e-")), "bills.pdf");
  writeFileSync(path, await doc.save());
  return path;
}

async function zipEntries(page: Page) {
  const button = page.getByRole("button", { name: /^Download ZIP/ });
  await expect(button).toBeVisible({ timeout: UI_TIMEOUT });
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    button.click(),
  ]);
  const zip = await JSZip.loadAsync(readFileSync((await download.path())!));
  const out: { name: string; pages: number }[] = [];
  for (const name of Object.keys(zip.files).sort()) {
    const bytes = await zip.files[name]!.async("uint8array");
    out.push({ name, pages: (await PDFDocument.load(bytes)).getPageCount() });
  }
  return out;
}

async function open(page: Page, mode: string) {
  await page.goto("/tools/split-pdf");
  await uploadFiles(page, await invoicesPdf());
  const modeButton = page.getByRole("button", { name: mode, exact: true });
  await expect(modeButton).toBeVisible({ timeout: UI_TIMEOUT });
  await modeButton.click();
  await expect(modeButton).toHaveAttribute("aria-pressed", "true", {
    timeout: UI_TIMEOUT,
  });
}

test("By text names each file after the text it starts with", async ({
  page,
}) => {
  await open(page, "By text");
  await page
    .getByLabel("Start a new file at every page containing")
    .fill("invoice number");
  await expect(
    page.getByRole("checkbox", {
      name: "Name each file after the text it starts with",
    }),
  ).toBeChecked({ timeout: UI_TIMEOUT });
  const preview = page.getByRole("list", {
    name: "Files this split will make",
  });
  await expect(preview.getByRole("listitem")).toHaveCount(2, {
    timeout: UI_TIMEOUT,
  });
  await page.locator("main [data-run-trigger]").first().click();
  expect(await zipEntries(page)).toEqual([
    { name: "bills-1-Invoice number INV-0041.pdf", pages: 2 },
    { name: "bills-2-Invoice number INV-0042.pdf", pages: 2 },
  ]);
});

test("a name pattern renames the files, and a repeated name gets a number", async ({
  page,
}) => {
  await open(page, "Each page");
  await page.getByLabel("File names (optional)").fill("{name}-part-{n}");
  await page.locator("main [data-run-trigger]").first().click();
  expect(await zipEntries(page)).toEqual([
    { name: "bills-part-1.pdf", pages: 1 },
    { name: "bills-part-2.pdf", pages: 1 },
    { name: "bills-part-3.pdf", pages: 1 },
    { name: "bills-part-4.pdf", pages: 1 },
  ]);

  // A pattern with no number in it: every name the same, so each gets one.
  await page.getByRole("button", { name: /back to adjust/i }).click();
  await page.getByLabel("File names (optional)").fill("statement: copy");
  await page.locator("main [data-run-trigger]").first().click();
  expect(await zipEntries(page)).toEqual([
    { name: "statement copy-2.pdf", pages: 1 },
    { name: "statement copy-3.pdf", pages: 1 },
    { name: "statement copy-4.pdf", pages: 1 },
    { name: "statement copy.pdf", pages: 1 },
  ]);
});
