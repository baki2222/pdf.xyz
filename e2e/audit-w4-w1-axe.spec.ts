import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { BLUE, bmpOf } from "../src/tests/image-format-fixtures";
import { injectAxe } from "./axe-inject";
import { SCAN_SESSION_DB_NAME } from "../src/lib/pdf/scan-session-key";
import { fileInput, uploadFiles, waitForHydration } from "./helpers";

/**
 * axe over the states audit wave 4 lane w1 added, each with its new controls
 * ON SCREEN while axe runs (e2e/axe.spec.ts reads the pages as they load,
 * before a file is added, so it never sees them): Organize Pages with pages
 * selected, Scan to PDF's restore offer, Merge PDF with a photo row,
 * Grayscale PDF's page-colour choice and Split PDF's name pattern.
 */

const UI_TIMEOUT = 30_000;

async function violations(page: Page): Promise<string[]> {
  await injectAxe(page);
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: {
          run: (
            ctx: Document,
            opts: object,
          ) => Promise<{ violations: { id: string; nodes: unknown[] }[] }>;
        };
      }
    ).axe;
    const r = await axe.run(document, {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    return r.violations.map((v) => `${v.id} (${v.nodes.length})`);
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

async function pdfFile(pages: number): Promise<string> {
  const doc = await PDFDocument.create();
  for (let n = 1; n <= pages; n++) doc.addPage([300, 400]);
  const path = join(mkdtempSync(join(tmpdir(), "pdfxyz-e2e-")), "doc.pdf");
  writeFileSync(path, await doc.save());
  return path;
}

test("Organize Pages with pages selected", async ({ page }) => {
  await page.goto("/tools/organize-pages");
  await uploadFiles(page, await pdfFile(4));
  await page.getByRole("button", { name: "Select page 2" }).click();
  await page
    .getByRole("button", { name: "Select page 3" })
    .click({ modifiers: ["Shift"] });
  await expect(
    page
      .getByRole("group", { name: "Selected pages" })
      .getByText("2 pages selected"),
  ).toBeVisible({ timeout: UI_TIMEOUT });
  // Pressing a tile scrolls the board into view, which can leave the
  // toolbar's Undo under the site's sticky header; axe then reports that
  // button as obscured (target-size, seen in 2 of 24 runs). Back to the top,
  // with the selection still made and its buttons on screen.
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(
    page.getByRole("group", { name: "Selected pages" }),
  ).toBeInViewport({ timeout: UI_TIMEOUT });
  expect(await violations(page)).toEqual([]);
});

test("Scan to PDF offering an unfinished scan back", async ({ page }) => {
  await page.goto("/tools/scan-to-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles([
    { name: "a.bmp", mimeType: "image/bmp", buffer: bmpOf(20, 20, BLUE) },
  ]);
  await expect(page.locator("[data-scan-page]")).toHaveCount(1, {
    timeout: UI_TIMEOUT,
  });
  // The photo is on the page before it is in the browser's storage: a reload
  // in between offers nothing (3 of 12 runs, 2026-12-22).
  await expect.poll(() => storedPhotos(page), { timeout: UI_TIMEOUT }).toBe(1);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Restore 1 photo" }),
  ).toBeVisible({ timeout: UI_TIMEOUT });
  expect(await violations(page)).toEqual([]);
});

test("Merge PDF with a photo in the list", async ({ page }) => {
  await page.goto("/tools/merge-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  const png = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 10;
    c.height = 10;
    return c.toDataURL("image/png").split(",")[1]!;
  });
  await input.setInputFiles([
    {
      name: "doc.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(
        await (async () => {
          const d = await PDFDocument.create();
          d.addPage([300, 400]);
          return d.save();
        })(),
      ),
    },
    {
      name: "photo.png",
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64"),
    },
  ]);
  await expect(page.getByText("photo.png", { exact: true })).toBeVisible({
    timeout: UI_TIMEOUT,
  });
  expect(await violations(page)).toEqual([]);
});

test("Grayscale PDF's page colours and Split PDF's name pattern", async ({
  page,
}) => {
  const file = await pdfFile(2);
  await page.goto("/tools/grayscale-pdf");
  await uploadFiles(page, file);
  await page
    .getByRole("radiogroup", { name: "Page colours" })
    .getByRole("radio", { name: "Black and white" })
    .click();
  await expect(page.locator("[data-gray-tone-note]")).toContainText(
    "pure black or pure white",
    { timeout: UI_TIMEOUT },
  );
  expect(await violations(page)).toEqual([]);

  await page.goto("/tools/split-pdf");
  await uploadFiles(page, file);
  await page.getByLabel("File names (optional)").fill("{name}-part-{n}");
  await expect(
    page.getByRole("list", { name: "Files this split will make" }),
  ).toContainText("doc-part-1.pdf", { timeout: UI_TIMEOUT });
  expect(await violations(page)).toEqual([]);
});
