import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { fileInput, waitForHydration } from "./helpers";

/**
 * PDF to Text on an ordinary Bangla PDF printed by Chromium, through the
 * served page: the .txt the browser is handed holds the three lines as they
 * were printed.
 *
 * History: pdf.js's NUL for each joined letter went into the file, 17 of them
 * (review of audit search-demand#10, 2026-11-29), and then they were dropped
 * and the panel said that letters are missing. INVERTED 2026-12-26: the file
 * says what they are, and that is read now. The note, for a PDF that does not
 * say it, is held by pdf-to-text-bangla.test.tsx.
 */
const FIXTURE = path.resolve(
  "src/tests/fixtures/bangla-text/chromium-noto-bengali.pdf",
);
const printed = JSON.parse(
  readFileSync("src/tests/fixtures/bangla-text/lines.json", "utf8"),
) as string[];
const RESULT_MS = 30_000;
const DOWNLOAD_MS = 15_000;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

test("a Bangla PDF: the downloaded TXT holds every line as it was printed, and nothing is called missing", async ({
  page,
}, info) => {
  await page.goto("/tools/pdf-to-text");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "bangla.pdf",
    mimeType: "application/pdf",
    buffer: readFileSync(FIXTURE),
  });
  await page.getByRole("button", { name: "Extract text" }).click();
  await expect(page.getByText("Text extracted", { exact: true })).toBeVisible({
    timeout: RESULT_MS,
  });
  await expect(page.getByText("Some letters could not be read")).toHaveCount(0);
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: DOWNLOAD_MS }),
    page.getByRole("button", { name: /Download TXT/ }).click(),
  ]);
  const file = info.outputPath("bangla.txt");
  await download.saveAs(file);
  const txt = readFileSync(file, "utf8");
  const lines = txt.normalize("NFC").split(/\r?\n/).filter(Boolean);
  expect(lines).toEqual(printed.map((line) => line.normalize("NFC")));
});
