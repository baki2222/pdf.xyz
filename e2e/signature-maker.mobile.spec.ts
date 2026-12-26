import { expect, test, type Page } from "@playwright/test";
import { SIGNATURE_MAX_EDGE } from "../src/lib/pdf/signature-image";
import { injectAxe } from "./axe-inject";
import { waitForHydration } from "./helpers";
import { inkOnPad, saveSignature } from "./signature-maker-fixture";

/**
 * Signature Maker on a 390 px phone, light and dark: a finger signs without
 * scrolling the page, the picture is as large as a computer's, every button
 * is tall enough for a thumb, nothing is wider than the screen, and axe finds
 * nothing on any tab or on the result.
 */
const SCREEN = 390;
test.use({
  viewport: { width: SCREEN, height: 844 },
  hasTouch: true,
  deviceScaleFactor: 3,
});

async function held(page: Page, where: string) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
    where,
  ).toBeLessThanOrEqual(SCREEN);
  await injectAxe(page);
  const found = await page.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: {
        run: (
          ctx: Element,
          opts: object,
        ) => Promise<{ violations: { id: string }[]; passes: unknown[] }>;
      };
    };
    const r = await axe.run(document.querySelector("[data-tool-panel]")!, {
      runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
    });
    return { ids: r.violations.map((v) => v.id), passed: r.passes.length };
  });
  expect(found.ids, where).toEqual([]);
  expect(found.passed, `axe read ${where}`).toBeGreaterThan(5);
  if (process.env.SIGNATURE_KEEP)
    await page.screenshot({
      path: `${process.env.SIGNATURE_KEEP}/${where.replaceAll(" ", "-")}.png`,
      fullPage: false,
    });
}

for (const colorScheme of ["light", "dark"] as const)
  test(`a finger signs on a phone, ${colorScheme}`, async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.goto("/tools/signature-maker");
    await waitForHydration(page.getByLabel("Your name"));
    await page.getByRole("button", { name: "No thanks" }).click();
    const panel = page.getByRole("region", { name: "Create a signature" });
    await panel.getByLabel("Your name").fill("Ada Lovelace");
    await held(page, `type ${colorScheme}`);
    await panel.getByRole("tab", { name: "Upload" }).click();
    await expect(
      panel.getByRole("button", { name: "Take a photo" }),
    ).toBeVisible();
    await held(page, `upload ${colorScheme}`);

    await panel.getByRole("tab", { name: "Draw" }).click();
    const pad = panel.getByLabel("Signature drawing area");
    await pad.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const scrolled = await page.evaluate(() => scrollY);
    const box = (await pad.boundingBox())!;
    const finger = await context.newCDPSession(page);
    const touch = (type: string, points: [number, number, number][]) =>
      finger.send("Input.dispatchTouchEvent", {
        type: type as "touchStart",
        touchPoints: points.map(([x, y, id]) => ({
          x: box.x + box.width * x,
          y: box.y + box.height * y,
          id,
        })),
      });
    // One finger signs on the left half, down and up as a scroll would go,
    // while a second one rests on the right.
    await touch("touchStart", [[0.03, 0.9, 1]]);
    for (let i = 1; i <= 12; i += 1)
      await touch("touchMove", [[0.03 + i * 0.035, i % 2 ? 0.1 : 0.9, 1]]);
    await touch("touchStart", [
      [0.45, 0.9, 1],
      [0.8, 0.5, 2],
    ]);
    await touch("touchMove", [
      [0.46, 0.5, 1],
      [0.9, 0.2, 2],
    ]);
    await touch("touchEnd", []);
    const ink = await inkOnPad(pad);
    expect(ink.left).toBeGreaterThan(0.02);
    expect(ink.right, "the resting finger drew nothing").toBe(0);
    expect(await page.evaluate(() => scrollY)).toBe(scrolled);

    // CONTROL for the half above: the other half does take ink, right up to
    // the edge, so the picture is as wide as the pad.
    await touch("touchStart", [[0.6, 0.8, 3]]);
    for (let i = 1; i <= 6; i += 1)
      await touch("touchMove", [[0.6 + i * 0.06, i % 2 ? 0.2 : 0.8, 3]]);
    await touch("touchEnd", []);
    expect((await inkOnPad(pad)).right).toBeGreaterThan(0.01);
    await held(page, `draw ${colorScheme}`);

    // The touch targets the panel shows while drawing.
    const small = await panel.evaluate((el) =>
      [...el.querySelectorAll("button, [role=tab], [role=radio]")]
        .map((n) => ({
          name: n.getAttribute("aria-label") ?? n.textContent,
          h: n.getBoundingClientRect().height,
        }))
        .filter(({ h }) => h > 0 && h < 40),
    );
    expect(small).toEqual([]);

    const picture = await saveSignature(page);
    expect(picture.file).toBe("signature.png");
    expect(picture.width).toBe(SIGNATURE_MAX_EDGE);
    expect(picture.colour.every((c) => c < 60)).toBe(true);
    await expect(page.getByAltText("Your signature")).toBeInViewport({
      timeout: 30_000,
    });
    await held(page, `result ${colorScheme}`);
  });
