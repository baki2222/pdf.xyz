import { expect, test } from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import {
  batchRows,
  downloadedArchive,
  openPageNumbers,
  SEQUENCE_WAIT_MS,
  sourcePdf,
} from "./fixtures/page-sequence";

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
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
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
    const { entries } = await downloadedArchive(page);
    expect(entries.map((e) => e.pages.map((p) => p.label))).toEqual([
      ["ACME-000001", "ACME-000002", "ACME-000003"],
      ["ACME-000004", "ACME-000005"],
    ]);
  });
}
