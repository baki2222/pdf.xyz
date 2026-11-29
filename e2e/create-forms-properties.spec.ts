import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import {
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
} from "pdf-lib";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Create Fillable Forms' per-field options (audit create-forms#5), through
 * the PAGE and judged on the DOWNLOADED PDF: the starter Text card is made
 * Required, given a tooltip, 14 pt, centred, 6 comb boxes and a date
 * format, and pdf-lib reads each one back out of the saved field.
 */

const WAIT_MS = 30_000;

async function blankPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

test("a Text card's options reach the downloaded field", async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
  await page.goto("/tools/create-forms");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "blank.pdf",
    mimeType: "application/pdf",
    buffer: await blankPdf(),
  });
  await expect(page.getByRole("button", { name: /create form/i })).toBeVisible({
    timeout: WAIT_MS,
  });

  await page.getByRole("checkbox", { name: /^Required/ }).check();
  await page.getByLabel("Tooltip (optional)").fill("Six digits");
  await page.getByLabel("Font size").selectOption("14");
  await page.getByLabel("Alignment").selectOption("center");
  await page.getByLabel("Max length (optional)").fill("6");
  await page.getByRole("checkbox", { name: /^Comb boxes/ }).check();
  await page.getByLabel("Format").selectOption("date");
  await page.getByLabel("Date layout").selectOption("yyyy-mm-dd");

  await page.getByRole("button", { name: /create form/i }).click();
  const saved = page.waitForEvent("download", { timeout: WAIT_MS });
  await page
    .getByRole("button", { name: "Download form PDF" })
    .click({ timeout: WAIT_MS });
  const download = await saved;
  const doc = await PDFDocument.load(readFileSync((await download.path())!));
  const field = doc.getForm().getTextField("field_1");
  const dict = field.acroField.dict;
  const ff = (dict.lookup(PDFName.of("Ff")) as PDFNumber).asNumber();
  expect(ff & 2).toBe(2);
  expect(ff & (1 << 24)).toBe(1 << 24);
  expect((dict.lookup(PDFName.of("MaxLen")) as PDFNumber).asNumber()).toBe(6);
  expect((dict.lookup(PDFName.of("TU")) as PDFHexString).decodeText()).toBe(
    "Six digits",
  );
  expect((dict.lookup(PDFName.of("Q")) as PDFNumber).asNumber()).toBe(1);
  expect(field.acroField.getDefaultAppearance()).toMatch(/\s14 Tf/);
  const aa = dict.lookup(PDFName.of("AA"), PDFDict);
  const format = aa
    .lookup(PDFName.of("F"), PDFDict)
    .lookup(PDFName.of("JS")) as PDFHexString;
  expect(format.decodeText()).toBe('AFDate_FormatEx("yyyy-mm-dd");');
});
