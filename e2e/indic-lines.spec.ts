import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { VIEWER_LABELS } from "../src/lib/pdf/viewer-copy";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Pages of Bengali from Word and LibreOffice, through the served tools: the
 * words are found and read as they were typed, and Edit PDF does not open a
 * line that is stored as shapes. Until 2026-12-27 a space stood inside some of
 * these words, so they were in no text and no search.
 */
const DIR = "src/tests/fixtures/indic-lines";
const LINES = JSON.parse(readFileSync(`${DIR}/lines.json`, "utf8")) as Record<
  string,
  string[]
>;
const RESULT_MS = 30_000;
const DOWNLOAD_MS = 15_000;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

async function open(page: Page, tool: string, name: string) {
  await page.goto(`/tools/${tool}`);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles(`${DIR}/${name}.pdf`);
}

for (const name of ["word-bengali", "writer-bengali"])
  test(`PDF to Text: every word of ${name}`, async ({ page }, info) => {
    await open(page, "pdf-to-text", name);
    await page.getByRole("button", { name: "Extract text" }).click();
    await expect(page.getByText("Text extracted", { exact: true })).toBeVisible(
      { timeout: RESULT_MS },
    );
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: DOWNLOAD_MS }),
      page.getByRole("button", { name: /Download TXT/ }).click(),
    ]);
    const file = info.outputPath("text.txt");
    await download.saveAs(file);
    const words = (text: string) =>
      text.normalize("NFC").split(/\s+/).filter(Boolean).sort();
    expect(words(readFileSync(file, "utf8"))).toEqual(
      words(LINES[name]!.join(" ")),
    );
  });

for (const [name, word, count] of [
  ["word-bengali", "কোন", 1],
  ["word-bengali", "শোক", 1],
  ["writer-bengali", "গাছগুলো", 3],
  ["word-telugu-names", "లక్ష్మి", 1],
  ["word-brackets", "(কোন)", 1],
] as const)
  test(`Redact PDF: ${word} is found in ${name}`, async ({ page }) => {
    await open(page, "redact-pdf", name);
    await page.getByLabel(/search the text/i).fill(word);
    await page.getByRole("button", { name: /^find$/i }).click();
    await expect(
      page.getByText(`${count} of ${count} will be redacted`),
    ).toBeVisible();
  });

test("PDF Viewer: words of a LibreOffice page are found and can be selected", async ({
  page,
}) => {
  await open(page, "pdf-viewer", "writer-bengali");
  await page.getByRole("button", { name: VIEWER_LABELS.search }).click();
  const field = page.getByRole("searchbox", {
    name: VIEWER_LABELS.searchField,
  });
  await field.fill("তুলা ও রুটি");
  await field.press("Enter");
  await expect(page.locator("[data-viewer-search-status]")).toContainText(
    "4 matches on 1 page.",
  );
  // The highlight is over its own words, and they are what a copy gives.
  const hit = page.locator('mark[data-viewer-hit="active"]').first();
  await expect(hit).toBeVisible();
  const copied = await page.locator('[data-viewer-page="1"]').evaluate((el) => {
    const layer = el.querySelector("mark")!.closest("div,span")!.parentElement!;
    const range = document.createRange();
    range.selectNodeContents(layer);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection.toString();
  });
  expect(copied.normalize("NFC")).toContain("তুলা ও রুটি");
});

test("Edit PDF: a line that is stored as shapes says so, and is not opened", async ({
  page,
}) => {
  await open(page, "edit-pdf", "word-bengali");
  await page.getByRole("button", { name: "Edit text", exact: true }).click();
  const lines = page.getByRole("button", { name: /Edit text “/ });
  await expect(lines.first()).toBeVisible();
  await lines.first().click();
  await expect(
    page
      .getByText(
        "This text is stored in the PDF as shapes, not as the letters you read",
      )
      .filter({ visible: true })
      .first(),
  ).toBeVisible();
  await expect(page.locator("[data-run-editor]")).toHaveCount(0);
});
