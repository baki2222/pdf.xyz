import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { uploadFiles, writeTempPdf } from "./helpers";

/**
 * Delete Pages, read from the DOWNLOADED file.
 *
 * Audit remove-pages#4 (2026-12-06): a range pasted with an en dash ("2–4",
 * as a word processor writes it) was refused as "isn't a valid page or
 * range". Typed into the page box here, it must mark those pages, and the
 * downloaded PDF must be the pages that were left.
 */

const UI_TIMEOUT = 30_000;
const EN_DASH = String.fromCharCode(0x2013);

async function download(page: Page): Promise<Uint8Array> {
  const button = page.getByRole("button", { name: /^download pdf$/i });
  await expect(button).toBeVisible({ timeout: UI_TIMEOUT });
  const [file] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    button.click(),
  ]);
  return readFileSync((await file.path())!);
}

test("a range pasted with an en dash marks those pages for deletion", async ({
  page,
}) => {
  await page.goto("/tools/remove-pages");
  await uploadFiles(page, await writeTempPdf("pasted.pdf", 6));
  const box = page.getByLabel("Select pages by range");
  await expect(box).toBeVisible({ timeout: UI_TIMEOUT });
  await box.fill(`2${EN_DASH}4`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  // The note under the box would say the entry is not valid; instead the
  // run button counts the three pages the range marked.
  const run = page.getByRole("button", { name: /^delete 3 pages$/i });
  await expect(run).toBeEnabled({ timeout: UI_TIMEOUT });
  await run.click();
  const doc = await PDFDocument.load(await download(page));
  expect(doc.getPageCount()).toBe(3);
});

test("a spaced list marks each page it names", async ({ page }) => {
  await page.goto("/tools/remove-pages");
  await uploadFiles(page, await writeTempPdf("spaced.pdf", 6));
  const box = page.getByLabel("Select pages by range");
  await expect(box).toBeVisible({ timeout: UI_TIMEOUT });
  await box.fill("1 3;5");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const run = page.getByRole("button", { name: /^delete 3 pages$/i });
  await expect(run).toBeEnabled({ timeout: UI_TIMEOUT });
  await run.click();
  const doc = await PDFDocument.load(await download(page));
  expect(doc.getPageCount()).toBe(3);
});
