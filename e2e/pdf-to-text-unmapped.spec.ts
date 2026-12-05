import { readFileSync } from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { fileInput, waitForHydration } from "./helpers";

/**
 * PDF to Text on an ordinary Bangla PDF printed by Chromium, through the
 * served page: the .txt the browser is handed holds no NUL (U+0000), and
 * the panel says letters are missing (review of audit search-demand#10,
 * 2026-11-29). Before, pdf.js's NUL for each joined letter went into the
 * downloaded file, 17 of them in these three lines.
 */
const FIXTURE = path.resolve(
  "src/tests/fixtures/bangla-text/chromium-noto-bengali.pdf",
);
const RESULT_MS = 30_000;
const DOWNLOAD_MS = 15_000;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

test("a Bangla PDF: the downloaded TXT has no NUL, and the panel says some letters could not be read", async ({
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
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: "Some letters could not be read" }),
  ).toBeVisible({ timeout: RESULT_MS });
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: DOWNLOAD_MS }),
    page.getByRole("button", { name: /Download TXT/ }).click(),
  ]);
  const file = info.outputPath("bangla.txt");
  await download.saveAs(file);
  const txt = readFileSync(file, "utf8");
  // Health: Bengali script came through at all, so "no NUL" is not vacuous.
  const bengali = new RegExp(
    `[${String.fromCharCode(0x980)}-${String.fromCharCode(0x9ff)}]{3}`,
  );
  expect(txt).toMatch(bengali);
  expect(txt.split(String.fromCharCode(0)).length - 1).toBe(0);
});
