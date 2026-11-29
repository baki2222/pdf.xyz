import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { PDFArray, PDFDocument, PDFName } from "pdf-lib";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Create Fillable Forms' list of the fields a PDF already has (audit
 * create-forms#6), through the PAGE and judged on the DOWNLOADED PDF: one
 * field is deleted, one is shown on page 2 as well, and the download's
 * field tree and every page's /Annots agree with that.
 */

const WAIT_MS = 30_000;

async function threeFieldForm(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  doc.addPage([612, 792]);
  const form = doc.getForm();
  const page = doc.getPage(0);
  form
    .createTextField("name")
    .addToPage(page, { x: 72, y: 700, width: 200, height: 24 });
  form
    .createTextField("phone")
    .addToPage(page, { x: 72, y: 650, width: 200, height: 24 });
  form
    .createCheckBox("agree")
    .addToPage(page, { x: 72, y: 600, width: 16, height: 16 });
  return Buffer.from(await doc.save());
}

test("existing fields: delete one, show one on page 2, and the download agrees", async ({
  page,
}) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
  await page.goto("/tools/create-forms");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "supplier.pdf",
    mimeType: "application/pdf",
    buffer: await threeFieldForm(),
  });
  await expect(
    page.getByRole("heading", { name: "Fields already in this PDF" }),
  ).toBeVisible({ timeout: WAIT_MS });
  await page.getByRole("button", { name: "Remove field" }).click();
  const phone = page.locator('[data-existing-field="phone"]');
  await phone.getByRole("checkbox", { name: /Delete this field/ }).check();
  const agree = page.locator('[data-existing-field="agree"]');
  await agree.getByLabel("Also show on pages (optional)").fill("2");
  await page.getByRole("button", { name: /create form/i }).click();
  await expect(page.getByText(/2 existing fields changed/)).toBeVisible({
    timeout: WAIT_MS,
  });
  const saved = page.waitForEvent("download", { timeout: WAIT_MS });
  await page
    .getByRole("button", { name: "Download form PDF" })
    .click({ timeout: WAIT_MS });
  const download = await saved;
  const doc = await PDFDocument.load(readFileSync((await download.path())!));
  const form = doc.getForm();
  expect(form.getFields().map((f) => f.getName())).toEqual(["name", "agree"]);
  expect(form.getCheckBox("agree").acroField.getWidgets()).toHaveLength(2);
  const annotCount = (i: number) =>
    doc.getPage(i).node.lookup(PDFName.of("Annots"), PDFArray).size();
  expect([annotCount(0), annotCount(1)]).toEqual([2, 1]);
});
