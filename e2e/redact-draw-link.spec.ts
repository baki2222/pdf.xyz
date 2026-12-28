import { test, expect } from "@playwright/test";
import { PDFDocument, rgb } from "pdf-lib";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Redact PDF tells a person with a scan what this page can do (finding
 * forms-4, 2026-12-28): areas are ENTERED here, by position, and a box is
 * DRAWN in Edit PDF, which gets the file. It said "draw areas by position
 * below", and there is nothing to draw on below.
 */
test("a scan: areas are entered here, and drawn in Edit PDF with the same file", async ({
  page,
}) => {
  const doc = await PDFDocument.create();
  // No text at all, as a scan.
  doc.addPage([420, 300]).drawRectangle({
    x: 40,
    y: 40,
    width: 200,
    height: 90,
    color: rgb(0, 0, 0),
  });
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
  await page.goto("/tools/redact-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "scan.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await doc.save()),
  });
  const note = page.getByText(/use Redact in Edit PDF: it removes the text/);
  // Beside the numbers, from the start.
  await expect(note).toHaveCount(1);

  await page.getByLabel("Search the text").fill("John");
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await expect(page.getByText(/or enter areas by position below/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.locator("main")).not.toContainText(
    "draw areas by position",
  );
  // And in the panel that says there is no text.
  await expect(note).toHaveCount(2);

  await page.getByRole("link", { name: "Open it in Edit PDF" }).first().click();
  await expect(page).toHaveURL(/\/tools\/edit-pdf$/);
  await expect(
    page.getByText("Loaded scan.pdf from Redact PDF, unchanged."),
  ).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByRole("button", { name: "Redact", exact: true }),
  ).toBeVisible();
});
