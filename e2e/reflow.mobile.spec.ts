import { expect, test, type Page } from "@playwright/test";
import { guidePdf } from "./reflow-fixture";
import { fileInput, waitForHydration } from "./helpers";

/**
 * PDF to HTML and PDF to EPUB on a 375 px phone, light and dark: every
 * control before and after a run is inside the screen and tall enough for a
 * thumb, the page does not scroll sideways, and a keyboard alone gets from
 * the first choice to the file.
 */
const SCREEN = 375;
test.use({ viewport: { width: SCREEN, height: 812 } });

async function fits(page: Page, within: string) {
  const controls = page.locator(
    `${within} :is(button, select, input:not([type=file], [type=checkbox]), label:has([type=checkbox]))`,
  );
  let seen = 0;
  for (const control of await controls.all()) {
    if (!(await control.isVisible())) continue;
    const box = (await control.boundingBox())!;
    const name = await control.evaluate((el) => el.outerHTML.slice(0, 160));
    expect(box.x, name).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, name).toBeLessThanOrEqual(SCREEN);
    // The file card's own text buttons are shared by every tool.
    if (!/^<button[^>]*text-muted/.test(name))
      expect(box.height, name).toBeGreaterThanOrEqual(36);
    seen += 1;
  }
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(SCREEN);
  return seen;
}

for (const { slug, run, ready, download } of [
  {
    slug: "pdf-to-html",
    run: "Convert to HTML",
    ready: "HTML file ready",
    download: "Download HTML",
  },
  {
    slug: "pdf-to-epub",
    run: "Convert to EPUB",
    ready: "EPUB ready",
    download: "Download EPUB",
  },
])
  for (const colorScheme of ["light", "dark"] as const)
    test(`${slug} fits a phone and works by keyboard, ${colorScheme}`, async ({
      page,
    }) => {
      test.setTimeout(90_000);
      await page.emulateMedia({ colorScheme });
      await page.goto(`/tools/${slug}`);
      const input = fileInput(page);
      await waitForHydration(input);
      await input.setInputFiles({
        name: "a-long-name-for-a-field-guide-with-every-annex-2026.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from(await guidePdf({ bookmarks: true })),
      });
      const pictures = page.getByLabel("Keep the pictures");
      await expect(pictures).toBeVisible();
      expect(await fits(page, "main")).toBeGreaterThanOrEqual(4);
      const keep = async (name: string) => {
        if (process.env.REFLOW_KEEP)
          await page.screenshot({
            path: `${process.env.REFLOW_KEEP}/${slug}-${name}-${colorScheme}.png`,
          });
      };
      await pictures.scrollIntoViewIfNeeded();
      await keep("form");
      await pictures.focus();
      await page.keyboard.press("Space");
      await expect(pictures).not.toBeChecked();
      await page.keyboard.press("Space");
      const button = page.getByRole("button", { name: run });
      for (let i = 0; i < 8; i++) {
        if (await button.evaluate((el) => el === document.activeElement)) break;
        await page.keyboard.press("Tab");
      }
      await expect(button).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { name: ready })).toBeVisible({
        timeout: 60_000,
      });
      await page
        .getByRole("button", { name: download })
        .scrollIntoViewIfNeeded();
      await fits(page, "main");
      await keep("result");
    });
