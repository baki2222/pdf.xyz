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

test("with Highlight on, a finger up the page scrolls it and marks nothing; along a line it marks", async ({
  page,
}) => {
  await openContract(page, "annotate-pdf");
  await expect(page.locator('[data-editor-page="0"]')).toHaveAttribute(
    "data-runs-read",
    /[1-9]/,
  );
  await expect(tool(page, "Highlight")).toHaveAttribute("aria-pressed", "true");
  const hand = await page.context().newCDPSession(page);
  const swipe = async (
    a: { x: number; y: number },
    b: { x: number; y: number },
  ) => {
    const send = (type: string, x?: number, y?: number) =>
      hand.send("Input.dispatchTouchEvent", {
        type: type as "touchMove",
        touchPoints: x === undefined ? [] : [{ x, y: y! }],
      });
    await send("touchStart", a.x, a.y);
    for (let i = 1; i <= 10; i += 1)
      await send(
        "touchMove",
        a.x + ((b.x - a.x) * i) / 10,
        a.y + ((b.y - a.y) * i) / 10,
      );
    await send("touchEnd");
  };
  const marks = page.locator('[data-object-kind="highlight"]');
  const from = await at(page, 80, 102);
  await swipe(from, { x: from.x + 120, y: from.y });
  await expect(marks).toHaveCount(1);
  const top = () => page.evaluate(() => window.scrollY);
  const start = await at(page, 120, 102);
  const before = await top();
  await swipe({ x: start.x, y: start.y + 200 }, start);
  await expect.poll(top).toBeGreaterThan(before + 50);
  // One that begins on a word, too.
  const word = await at(page, 120, 102);
  await swipe(word, { x: word.x, y: word.y + 150 });
  await expect.poll(top).toBeLessThan(before - 50);
  await expect(marks).toHaveCount(1);
});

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
