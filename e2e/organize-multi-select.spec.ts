import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { uploadFiles } from "./helpers";

/**
 * Organize Pages' multi-select (audit organize-pages#3), proven on the
 * DOWNLOADED file in a real browser: on a six-page PDF whose page widths name
 * the pages, select 2, 3 and 5, rotate them, move them to the start, export,
 * and read the order and each page's /Rotate back with pdf-lib. The second
 * test does it from the keyboard alone and checks that one Undo puts a bulk
 * rotation back.
 */

const UI_TIMEOUT = 30_000;
const widthOf = (n: number) => 200 + 10 * n;

async function sixPages(): Promise<string> {
  const doc = await PDFDocument.create();
  for (let n = 1; n <= 6; n++) doc.addPage([widthOf(n), 400]);
  const path = join(mkdtempSync(join(tmpdir(), "pdfxyz-e2e-")), "six.pdf");
  writeFileSync(path, await doc.save());
  return path;
}

async function open(page: Page) {
  await page.goto("/tools/organize-pages");
  await uploadFiles(page, await sixPages());
  await expect(page.getByRole("button", { name: "Select page 6" })).toBeVisible(
    { timeout: UI_TIMEOUT },
  );
}

const group = (page: Page) =>
  page.getByRole("group", { name: "Selected pages" });

async function exported(page: Page) {
  await page.getByRole("button", { name: /apply & export/i }).click();
  const button = page.getByRole("button", { name: /download organized pdf/i });
  await expect(button).toBeVisible({ timeout: UI_TIMEOUT });
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    button.click(),
  ]);
  const doc = await PDFDocument.load(readFileSync((await download.path())!));
  return {
    order: doc.getPages().map((p) => (p.getWidth() - 200) / 10),
    rotate: doc.getPages().map((p) => p.getRotation().angle),
  };
}

test("select pages 2, 3 and 5, rotate and move them to the start", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "Select page 2" }).click();
  await page
    .getByRole("button", { name: "Select page 3" })
    .click({ modifiers: ["Shift"] });
  await page
    .getByRole("button", { name: "Select page 5" })
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(group(page).getByText("3 pages selected")).toBeVisible({
    timeout: UI_TIMEOUT,
  });
  await group(page).getByRole("button", { name: "Rotate right" }).click();
  await group(page).getByRole("button", { name: "Move to start" }).click();
  expect(await exported(page)).toEqual({
    order: [2, 3, 5, 1, 4, 6],
    rotate: [90, 90, 90, 0, 0, 0],
  });
});

test("from the keyboard alone, and one Undo puts a bulk rotation back", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "Select page 2" }).focus();
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "Select page 3" }).focus();
  await page.keyboard.press("Shift+Space");
  await page.getByRole("button", { name: "Select page 5" }).focus();
  await page.keyboard.press("Enter");
  await expect(group(page).getByText("3 pages selected")).toBeVisible({
    timeout: UI_TIMEOUT,
  });
  const rotateLeft = group(page).getByRole("button", { name: "Rotate left" });
  await rotateLeft.focus();
  await page.keyboard.press("Enter");
  // One Undo (Ctrl/Cmd+Z) turns all three back.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(
    page.getByRole("button", { name: /apply & export/i }),
  ).toHaveAttribute("aria-disabled", "true", { timeout: UI_TIMEOUT });
  // Then move them to the end, by keyboard, and export.
  const toEnd = group(page).getByRole("button", { name: "Move to end" });
  await toEnd.focus();
  await page.keyboard.press("Enter");
  const exportButton = page.getByRole("button", { name: /apply & export/i });
  await exportButton.focus();
  await page.keyboard.press("Enter");
  const download = page.getByRole("button", {
    name: /download organized pdf/i,
  });
  await expect(download).toBeVisible({ timeout: UI_TIMEOUT });
  const [file] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    download.press("Enter"),
  ]);
  const doc = await PDFDocument.load(readFileSync((await file.path())!));
  expect(doc.getPages().map((p) => (p.getWidth() - 200) / 10)).toEqual([
    1, 4, 6, 2, 3, 5,
  ]);
  expect(doc.getPages().map((p) => p.getRotation().angle)).toEqual([
    0, 0, 0, 0, 0, 0,
  ]);
});

// Review of lane w1 (2026-11-29), finding 7: a press on the page picture
// selects it, as other PDF tools do; the select box stays for the keyboard.
test("pressing the page pictures selects them, and the download follows", async ({
  page,
}) => {
  await open(page);
  const picture = (n: number) =>
    page
      .getByRole("listitem", { name: new RegExp(`^Page ${n}, position`) })
      .locator("[data-page-picture]");
  await picture(2).click();
  await picture(4).click({ modifiers: ["Shift"] });
  await picture(6).click({ modifiers: ["ControlOrMeta"] });
  await expect(group(page).getByText("4 pages selected")).toBeVisible({
    timeout: UI_TIMEOUT,
  });
  await group(page).getByRole("button", { name: "Move to end" }).click();
  expect(await exported(page)).toEqual({
    order: [1, 5, 2, 3, 4, 6],
    rotate: [0, 0, 0, 0, 0, 0],
  });
});
