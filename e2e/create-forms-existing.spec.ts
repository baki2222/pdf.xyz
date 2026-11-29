import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFStream } from "pdf-lib";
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

/*
 * Review findings 1 and 2 (2026-11-29), through the page: changing ONLY an
 * existing field's width added a blank "field_1" from the untouched starter
 * card (drawn over the answer), and the resized answer kept its old look,
 * which readers stretch to the new box. The download now holds only the
 * original fields, and the resized field's look is its new box.
 */
test("existing fields: widen a filled field alone; no field is added and its look fits", async ({
  page,
}) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
  const source = await PDFDocument.create();
  source.addPage([612, 792]);
  const name = source.getForm().createTextField("name");
  name.addToPage(source.getPage(0), { x: 72, y: 700, width: 200, height: 24 });
  name.setText("Ada Lovelace");
  await page.goto("/tools/create-forms");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "filled.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await source.save()),
  });
  const card = page.locator('[data-existing-field="name"]');
  await expect(card).toBeVisible({ timeout: WAIT_MS });
  await card.getByLabel("Width").fill("400");
  await page.getByRole("button", { name: /create form/i }).click();
  await expect(
    page.getByText(/0 fields added to your PDF · 1 existing field changed/),
  ).toBeVisible({ timeout: WAIT_MS });
  const saved = page.waitForEvent("download", { timeout: WAIT_MS });
  await page
    .getByRole("button", { name: "Download form PDF" })
    .click({ timeout: WAIT_MS });
  const download = await saved;
  const doc = await PDFDocument.load(readFileSync((await download.path())!));
  const form = doc.getForm();
  expect(form.getFields().map((f) => f.getName())).toEqual(["name"]);
  const widget = form.getTextField("name").acroField.getWidgets()[0]!;
  const rect = widget.getRectangle();
  expect(rect.width).toBeCloseTo(400, 0);
  const normal = widget.dict
    .lookup(PDFName.of("AP"), PDFDict)
    .lookup(PDFName.of("N"), PDFStream);
  const bbox = normal.dict
    .lookup(PDFName.of("BBox"), PDFArray)
    .asArray()
    .map((n) => Number(n.toString()));
  expect(bbox[2]! - bbox[0]!).toBeCloseTo(rect.width, 0);
  expect(bbox[3]! - bbox[1]!).toBeCloseTo(rect.height, 0);
});
