import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { BLUE, RED, bmpOf } from "../src/tests/image-format-fixtures";
import { SCAN_SESSION_DB_NAME } from "../src/lib/pdf/scan-session-key";
import { pdfPageImages } from "./client-proof/artifacts";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Scan to PDF keeps an unfinished scan on the device (audit scan-to-pdf#4),
 * proven in a real browser: two photos added, the page reloaded, "Restore 2
 * photos" offered and taken, the PDF built and downloaded (two image pages,
 * in order) — and then the browser's own IndexedDB, read with page.evaluate,
 * holds no photo. With storage refused (as in a private window) the tool
 * still makes the PDF.
 */

const UI_TIMEOUT = 30_000;

async function addPhotos(page: Page) {
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles([
    { name: "first.bmp", mimeType: "image/bmp", buffer: bmpOf(30, 20, RED) },
    { name: "second.bmp", mimeType: "image/bmp", buffer: bmpOf(20, 30, BLUE) },
  ]);
  await expect(page.locator("[data-scan-page]")).toHaveCount(2, {
    timeout: UI_TIMEOUT,
  });
}

/** Every photo record in the session database, read by the browser itself. */
function storedPhotos(page: Page): Promise<number> {
  return page.evaluate(
    (name) =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("photos")) {
            db.close();
            return resolve(0);
          }
          const count = db
            .transaction("photos", "readonly")
            .objectStore("photos")
            .count();
          count.onsuccess = () => {
            db.close();
            resolve(count.result);
          };
          count.onerror = () => reject(count.error);
        };
      }),
    SCAN_SESSION_DB_NAME,
  );
}

async function createAndDownload(page: Page) {
  await page.locator("main [data-run-trigger]").first().click();
  const button = page.getByRole("button", { name: "Download PDF" });
  await expect(button).toBeVisible({ timeout: UI_TIMEOUT });
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    button.click(),
  ]);
  return readFileSync((await download.path())!);
}

test("a reload offers the scan back, and downloading deletes it", async ({
  page,
}) => {
  await page.goto("/tools/scan-to-pdf");
  await addPhotos(page);
  await expect.poll(() => storedPhotos(page), { timeout: UI_TIMEOUT }).toBe(2);

  await page.reload();
  const restore = page.getByRole("button", { name: "Restore 2 photos" });
  await expect(restore).toBeVisible({ timeout: UI_TIMEOUT });
  await restore.click();
  await expect(page.locator("[data-scan-page]")).toHaveCount(2, {
    timeout: UI_TIMEOUT,
  });
  await expect(page.locator("[data-scan-page]").first()).toContainText(
    "first.bmp",
    { timeout: UI_TIMEOUT },
  );

  const pdf = await createAndDownload(page);
  const perPage = await pdfPageImages(pdf);
  expect(perPage.map(([image]) => [image!.width, image!.height])).toEqual([
    [30, 20],
    [20, 30],
  ]);
  await expect.poll(() => storedPhotos(page), { timeout: UI_TIMEOUT }).toBe(0);

  // Nothing is offered on the next visit.
  await page.reload();
  await waitForHydration(fileInput(page));
  await expect(page.locator("[data-scan-restore]")).toHaveCount(0, {
    timeout: UI_TIMEOUT,
  });
});

test("with storage refused, as in a private window, the tool still works", async ({
  page,
}) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException("refused", "SecurityError");
    };
  });
  await page.goto("/tools/scan-to-pdf");
  await addPhotos(page);
  const pdf = await createAndDownload(page);
  expect((await pdfPageImages(pdf)).length).toBe(2);
  await expect(page.locator("[data-scan-restore]")).toHaveCount(0, {
    timeout: UI_TIMEOUT,
  });
});
