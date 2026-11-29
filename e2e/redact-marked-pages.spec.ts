import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";
import { pdfPageTexts } from "./client-proof/artifacts";

/**
 * Audit redact-pdf#6 through the served page: page 2 of three is covered
 * with Whole pages, "Flatten only pages with boxes" is ticked, and the
 * DOWNLOAD is read with pdf.js — pages 1 and 3 keep their text, page 2 has
 * none.
 */

const WAIT_MS = 30_000;

async function threePages(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const n of [1, 2, 3]) {
    doc.addPage([595, 842]).drawText(`Clause ${n} stays searchable`, {
      x: 56,
      y: 760,
      size: 12,
      font,
    });
  }
  return Buffer.from(await doc.save());
}

test("redact: only the boxed page is flattened; the others keep their text", async ({
  page,
}) => {
  await page.goto("/tools/redact-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "contract.pdf",
    mimeType: "application/pdf",
    buffer: await threePages(),
  });
  await page.getByLabel("Whole pages").fill("2");
  await page.getByRole("button", { name: "Add whole pages" }).click();
  await page
    .getByRole("checkbox", { name: /Flatten only pages with boxes/ })
    .check();
  await page.getByRole("button", { name: /^redact pdf$/i }).click();
  await expect(page.getByText(/\(1 of 3 pages\)/)).toBeVisible({
    timeout: WAIT_MS,
  });
  const saved = page.waitForEvent("download", { timeout: WAIT_MS });
  await page
    .getByRole("button", { name: /download redacted pdf/i })
    .click({ timeout: WAIT_MS });
  const download = await saved;
  const texts = await pdfPageTexts(readFileSync((await download.path())!));
  expect(texts).toHaveLength(3);
  expect(texts[0]).toContain("Clause 1 stays searchable");
  expect(texts[1]!.trim()).toBe("");
  expect(texts[2]).toContain("Clause 3 stays searchable");
});
