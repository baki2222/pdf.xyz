import { expect, test } from "@playwright/test";
import { PDFDocument } from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";

/**
 * PDF to TIFF on a 375 px phone, light and dark: every control before and
 * after a run is inside the screen, tall enough for a thumb, and the page
 * does not scroll sideways.
 */
const SCREEN = 375;
test.use({ viewport: { width: SCREEN, height: 812 } });

for (const colorScheme of ["light", "dark"] as const)
  test(`the controls and the result fit a phone, ${colorScheme}`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme });
    const doc = await PDFDocument.create();
    for (let i = 0; i < 3; i++)
      doc
        .addPage([612, 792])
        .drawRectangle({ x: 60, y: 500, width: 400, height: 90 });
    await page.goto("/tools/pdf-to-tiff");
    const input = fileInput(page);
    await waitForHydration(input);
    await input.setInputFiles({
      name: "a-long-name-for-a-scanned-contract-with-every-annex-2026.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(await doc.save()),
    });
    const fits = async (names: (string | RegExp)[]) => {
      for (const name of names) {
        const target = page.getByRole("button", { name, exact: true });
        await target.scrollIntoViewIfNeeded();
        const box = (await target.boundingBox())!;
        expect(box.x, `${name} left`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${name} right`).toBeLessThanOrEqual(SCREEN);
        expect(box.height, `${name} height`).toBeGreaterThanOrEqual(36);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(SCREEN);
    };
    await fits([
      "Colour",
      "Black & white",
      /^Screen/,
      /^Finest/,
      "Select pages",
      "One TIFF per page",
      "Convert 3 pages",
    ]);
    if (process.env.TIFF_KEEP)
      await page.screenshot({
        path: `${process.env.TIFF_KEEP}/form-${colorScheme}.png`,
        fullPage: false,
      });
    await page.getByRole("button", { name: "Black & white" }).tap();
    await page.getByRole("button", { name: "Convert 3 pages" }).tap();
    await expect(
      page.getByRole("heading", { name: "TIFF ready, 3 pages" }),
    ).toBeVisible({ timeout: 60_000 });
    await fits(["Download TIFF", "Download page 3 as its own TIFF"]);
    if (process.env.TIFF_KEEP) {
      await page
        .getByRole("button", { name: "Download TIFF" })
        .scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `${process.env.TIFF_KEEP}/result-${colorScheme}.png`,
      });
    }
  });
