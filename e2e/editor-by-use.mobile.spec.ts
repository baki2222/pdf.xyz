import { expect, test } from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { applyWhileTyping, at, openContract, tool } from "./editor-use-steps";

/**
 * On a phone, 2026-12-28: the first tap on Apply & download did nothing while
 * a box was open, and after each highlight the tool strip went back to Select.
 */

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

for (const [name, slug] of [
  ["Text", "edit-pdf"],
  ["Note", "annotate-pdf"],
  ["Comment", "annotate-pdf"],
] as const) {
  test(`one tap on Apply, with a ${name} box still open, applies it`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await openContract(page, slug);
    await tool(page, name).scrollIntoViewIfNeeded();
    await tool(page, name).tap();
    const spot = await at(page, 150, 400);
    await page.touchscreen.tap(spot.x, spot.y);
    const words = await applyWhileTyping(page, (x, y) =>
      page.touchscreen.tap(x, y),
    );
    expect(words).toContain("Paid today");
  });
}

test("two words are highlighted with two taps", async ({ page }) => {
  await openContract(page, "annotate-pdf");
  await expect(page.locator('[data-editor-page="0"]')).toHaveAttribute(
    "data-runs-read",
    /[1-9]/,
  );
  const marks = page.locator('[data-object-kind="highlight"]');
  for (const [i, x] of [110, 160].entries()) {
    const spot = await at(page, x, 98);
    await page.touchscreen.tap(spot.x, spot.y);
    await expect(marks).toHaveCount(i + 1);
  }
  await expect(tool(page, "Highlight")).toHaveAttribute("aria-pressed", "true");
});
