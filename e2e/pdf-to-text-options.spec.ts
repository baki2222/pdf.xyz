import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";
import {
  brokenFixtureWords,
  brokenPagePdf,
} from "../src/tests/broken-page-pdf";

/**
 * Audit wave 2, pdf-to-text#3 and #6, through the SERVED page and read from
 * the downloaded TXT:
 *  - #3: a PDF with one page pdf.js cannot open downloads with the other
 *    pages and a line naming the bad one, and the result names it too; a long
 *    document shows a page count while it reads, and Cancel stops it with no
 *    result and nothing downloaded;
 *  - #6: a page range reads only those pages; the marker line appears only
 *    when ticked.
 */

const RESULT_TIMEOUT = 60_000;
const UI_TIMEOUT = 15_000;

async function open(page: Page, name: string, bytes: Uint8Array) {
  await page.goto("/tools/pdf-to-text");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name,
    mimeType: "application/pdf",
    buffer: Buffer.from(bytes),
  });
  await expect(
    page.getByRole("button", { name: /^extract text$/i }),
  ).toBeVisible({ timeout: UI_TIMEOUT });
}

async function extractAndDownload(page: Page): Promise<string> {
  await page.getByRole("button", { name: /^extract text$/i }).click();
  await expect(page.getByText("Text extracted", { exact: true })).toBeVisible({
    timeout: RESULT_TIMEOUT,
  });
  const download = page.waitForEvent("download", { timeout: RESULT_TIMEOUT });
  await page.getByRole("button", { name: /^download txt/i }).click();
  return (await readFile(await (await download).path())).toString("utf8");
}

async function pagesPdf(count: number, linesPerPage = 2): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= count; i += 1) {
    const page = doc.addPage([300, 400]);
    for (let l = 0; l < linesPerPage; l += 1)
      page.drawText(`alpha ${i} line ${l + 1}`, {
        x: 20,
        y: 370 - l * 14,
        size: 10,
        font,
      });
  }
  return doc.save();
}

test("PDF to Text keeps every readable page and marks the one it cannot read", async ({
  page,
}) => {
  await open(page, "damaged.pdf", await brokenPagePdf());
  const txt = await extractAndDownload(page);
  expect(txt).toContain(brokenFixtureWords(1));
  expect(txt).toContain(brokenFixtureWords(3));
  expect(txt).toContain(brokenFixtureWords(4));
  expect(txt).toContain("--- Page 2 could not be read ---");
  await expect(page.getByText("Page 2 could not be read")).toBeVisible();
});

test("PDF to Text reads only the chosen pages, with marker lines only when ticked", async ({
  page,
}) => {
  const bytes = await pagesPdf(4);
  await open(page, "four.pdf", bytes);
  // Default: every page, no markers.
  const all = await extractAndDownload(page);
  expect(all).toContain("alpha 1 line 1");
  expect(all).toContain("alpha 4 line 2");
  expect(all).not.toContain("--- Page");

  await open(page, "four.pdf", bytes);
  await page.getByLabel("Pages (leave empty for every page)").fill("2-3");
  const tick = page.getByRole("checkbox", {
    name: /add a line before each page/i,
  });
  await tick.check();
  await expect(tick).toBeChecked();
  const chosen = await extractAndDownload(page);
  expect(chosen).toBe(
    [
      "--- Page 2 ---\nalpha 2 line 1\nalpha 2 line 2",
      "--- Page 3 ---\nalpha 3 line 1\nalpha 3 line 2",
    ].join("\n\n"),
  );
});

test("PDF to Text counts pages while it reads, and Cancel stops with no download", async ({
  page,
}) => {
  const downloads: string[] = [];
  page.on("download", (d) => downloads.push(d.suggestedFilename()));
  await open(page, "long.pdf", await pagesPdf(3000, 30));
  await page.getByRole("button", { name: /^extract text$/i }).click();
  const bar = page.getByRole("progressbar", { name: "Progress" });
  await expect(bar).toHaveAttribute("aria-valuetext", /^\d+ of 3000 pages$/, {
    timeout: RESULT_TIMEOUT,
  });
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(
    page.getByRole("button", { name: /^extract text$/i }),
  ).toBeVisible({ timeout: UI_TIMEOUT });
  await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0);
  await expect(page.getByText("Text extracted", { exact: true })).toHaveCount(
    0,
  );
  expect(downloads).toEqual([]);
});
