import { expect, test } from "@playwright/test";
import {
  SITE,
  download,
  mockWorker,
  openList,
  printPages,
  readPdf,
  violations,
} from "./webpage-list-fixture";

/**
 * Webpage to PDF's list on a 375px touch phone (audit webpage-to-pdf#6), in
 * the light and the dark scheme: nothing scrolls sideways with a long
 * address in it, every control is 44px, and the keyboard alone runs it.
 */
for (const colorScheme of ["light", "dark"] as const)
  test(`a list at 375px, ${colorScheme}`, async ({ page, browser }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.emulateMedia({ colorScheme });
    const worker = await mockWorker(page, await printPages(browser));
    worker.failing.add("/privacy");
    const long = `http://localhost/${"a-long-path-".repeat(12)}`;
    const box = await openList(page);
    await box.pressSequentially(`${SITE}/terms`);
    await page.keyboard.press("Enter");
    await box.pressSequentially("site.example/privacy");
    await page.keyboard.press("Enter");
    await box.fill(`${await box.inputValue()}${long}`);

    const fits = async () => {
      const controls = await page.evaluate(() =>
        [
          ...document.querySelectorAll<HTMLElement>(
            "[data-chunk] button, [data-chunk] [role=radio]",
          ),
        ].map((el) => ({
          name: el.textContent,
          height: el.getBoundingClientRect().height,
        })),
      );
      // Health: the list's own buttons were found.
      expect(controls.length).toBeGreaterThanOrEqual(4);
      const small = controls.filter(({ height }) => height < 43.9);
      expect(small).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(375);
      expect(await violations(page)).toEqual([]);
    };
    await fits();
    const run = page.getByRole("button", { name: "Render 2 pages" });
    await run.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "List complete. 1 done, 1 failed." }),
    ).toBeFocused();
    await fits();
    const { bytes } = await download(
      page,
      page.getByRole("button", { name: "Download one PDF (1 of 3 pages)" }),
    );
    const pdf = await readPdf(bytes);
    expect(pdf.bookmarks).toEqual([
      ["Terms of service", 1],
      ["Not in this PDF", 3],
    ]);
  });
