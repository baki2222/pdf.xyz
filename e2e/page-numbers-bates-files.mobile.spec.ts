import { expect, test, type Page } from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import {
  batchRows,
  downloadedArchive,
  openPageNumbers,
  SEQUENCE_WAIT_MS,
  sourcePdf,
} from "./fixtures/page-sequence";

/** How far the page scrolls sideways, in px: nothing may push it wider. */
const sideways = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

/**
 * A Bates sequence across files on a phone 375 px wide, light and dark: the
 * rows and their numbers fit, each Move button is a full touch target and
 * works by tap, and the downloaded files carry the numbers in that order.
 */
for (const colorScheme of ["light", "dark"] as const) {
  test(`375 px, ${colorScheme}: reorder by tap, and the numbers follow`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.emulateMedia({ colorScheme });
    await page.addInitScript((key) => {
      window.localStorage.setItem(key, "denied");
    }, CONSENT_STORAGE_KEY);
    await openPageNumbers(page, [
      await sourcePdf("a-rather-long-exhibit-name-for-a-narrow-phone", 2),
      await sourcePdf("second", 3),
    ]);
    await page.getByRole("radio", { name: "Bates number" }).check();
    await page.getByLabel("Prefix").fill("ACME-");
    const rows = batchRows(page);
    await expect(rows.nth(1)).toContainText("ACME-000003 to ACME-000005", {
      timeout: SEQUENCE_WAIT_MS,
    });
    // Nothing is pushed off the side of the screen.
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    // The numbers are on screen whole, not cut by the row.
    const detail = rows.nth(1).getByText("ACME-000003 to ACME-000005");
    expect(
      await detail.evaluate(
        (el) =>
          el.parentElement!.scrollWidth <= el.parentElement!.clientWidth + 1,
      ),
    ).toBe(true);
    const up = page.getByRole("button", { name: "Move second.pdf up" });
    const box = (await up.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await up.tap();
    await expect(rows.nth(0)).toContainText("ACME-000001 to ACME-000003");
    await page
      .getByRole("list", { name: "Files in this batch" })
      .screenshot({ path: test.info().outputPath("rows.png") });
    await page.getByRole("button", { name: "Number 2 PDFs" }).click();
    await expect(
      page.getByRole("heading", { name: "Batch complete. 2 done, 0 failed." }),
    ).toBeVisible({ timeout: SEQUENCE_WAIT_MS });
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    const { entries } = await downloadedArchive(page);
    expect(entries.map((e) => e.pages.map((p) => p.label))).toEqual([
      ["ACME-000001", "ACME-000002", "ACME-000003"],
      ["ACME-000004", "ACME-000005"],
    ]);
  });
}

/**
 * The whole label is printed in the rows, under the finished run and in the
 * single-file result, so a long prefix is held to the screen in each. The
 * check used to stop before Run, and the button that named the next number
 * pushed the page wider after it (2026-12-23).
 */
for (const { prefix, digits } of [
  { prefix: "SMITH-v-JONES-", digits: 8 },
  { prefix: "PRODUCTION_VOLUME_SEVENTEEN_CONFIDENTIAL_", digits: 12 },
]) {
  test(`375 px: "${prefix}" with ${digits} digits never widens the page`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.addInitScript((key) => {
      window.localStorage.setItem(key, "denied");
    }, CONSENT_STORAGE_KEY);
    const label = (n: number) => `${prefix}${String(n).padStart(digits, "0")}`;
    await openPageNumbers(page, [
      await sourcePdf("first", 2),
      await sourcePdf("second", 3),
    ]);
    await page.getByRole("radio", { name: "Bates number" }).check();
    await page.getByLabel("Prefix").fill(prefix);
    await page.getByLabel("Digits").fill(String(digits));
    await expect(batchRows(page).nth(1)).toContainText(
      `${label(3)} to ${label(5)}`,
      { timeout: SEQUENCE_WAIT_MS },
    );
    expect(await sideways(page), "before the run").toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: "Number 2 PDFs" }).click();
    const more = page.getByRole("button", { name: /^Number more files/ });
    await expect(more).toBeVisible({ timeout: SEQUENCE_WAIT_MS });
    await expect(page.getByText("The next number in this")).toContainText(
      label(6),
    );
    expect(await sideways(page), "after the run").toBeLessThanOrEqual(0);
    await more.click();
    await page
      .locator('input[type="file"]')
      .first()
      .setInputFiles(await sourcePdf("third", 2));
    await expect(page.getByLabel("First number")).toHaveValue("6", {
      timeout: SEQUENCE_WAIT_MS,
    });
    await expect(
      page.getByTestId("page-numbers-preview-first"),
    ).toHaveAttribute("data-state", "drawn", { timeout: SEQUENCE_WAIT_MS });
    expect(await sideways(page), "in the editor").toBeLessThanOrEqual(0);
    await page.getByRole("button", { name: /^Add page numbers/ }).click();
    await expect(page.getByText(`next ${label(8)}`)).toBeVisible({
      timeout: SEQUENCE_WAIT_MS,
    });
    expect(await sideways(page), "in the result").toBeLessThanOrEqual(0);
  });
}
