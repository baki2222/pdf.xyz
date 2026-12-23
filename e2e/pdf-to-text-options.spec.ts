import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Audit wave 2, pdf-to-text#3 and #6, through the SERVED page and read from
 * the downloaded TXT:
 *  - #3: a long document shows a page count while it reads, and Cancel stops
 *    it with no result and nothing downloaded. The unreadable-page half is
 *    NOT here, and cannot be: the page opens a file by walking every page
 *    with pdf.js, so a page pdf.js cannot open is refused before extraction
 *    (measured with src/tests/broken-page-pdf.ts: "This file couldn't be read
 *    as a PDF"), and pdf.js 6 reads a broken content stream as an empty page.
 *    It is proven through the runner with an injected getTextContent failure
 *    (pdf-to-text-unreadable.test.tsx) and over real damaged bytes at the
 *    reader (pdf-to-text-options.test.ts);
 *  - #6: a page range reads only those pages; the marker line appears only
 *    when ticked.
 *  - #7 (2026-12-23): the second download is the same text for Excel and
 *    older Windows programs, with a byte order mark and CRLF line ends.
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
  await expect(tick).toBeChecked({ timeout: UI_TIMEOUT });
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
  await expect(page.getByRole("button", { name: "Cancel" })).toHaveCount(0, {
    timeout: UI_TIMEOUT,
  });
  await expect(page.getByText("Text extracted", { exact: true })).toHaveCount(
    0,
    { timeout: UI_TIMEOUT },
  );
  expect(downloads).toEqual([]);
});

test("PDF to Text saves a second TXT for Excel, marked UTF-8 with Windows line ends", async ({
  page,
}) => {
  const cafe = `caf${String.fromCharCode(0xe9)}`;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const sheet = doc.addPage([300, 300]);
  sheet.drawText(cafe, { x: 20, y: 200, size: 12, font });
  sheet.drawText("second line", { x: 20, y: 180, size: 12, font });
  await open(page, "menu.pdf", await doc.save());
  const plain = await extractAndDownload(page);
  expect(plain).toBe(`${cafe}\nsecond line`);

  const download = page.waitForEvent("download", { timeout: RESULT_TIMEOUT });
  await page
    .getByRole("button", { name: "TXT for Excel and older Windows" })
    .click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe("menu-text-windows.txt");
  expect(await readFile(await saved.path())).toEqual(
    Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(`${cafe}\r\nsecond line`, "utf8"),
    ]),
  );
});
