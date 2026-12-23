import { expect, test } from "@playwright/test";
import { gridScene, sceneBmp } from "../src/tests/scan-scene";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Scan to PDF's corner editor under a thumb at 375 px (audit scan-to-pdf#1):
 * real touch events, sent through the browser's own input pipeline, move a
 * corner; the page behind does not scroll; every control is 44 px and on the
 * screen, with a handle at each edge of the photo.
 */

const SCREEN = { width: 375, height: 667 };
test.use({ viewport: SCREEN });

test("a corner is dragged by touch at 375 px, and everything fits", async ({
  page,
}) => {
  await page.goto("/tools/scan-to-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles([
    {
      name: "a.bmp",
      mimeType: "image/bmp",
      buffer: sceneBmp(gridScene({ width: 600, height: 800, away: 1.25 })),
    },
  ]);
  await page
    .getByRole("button", { name: "Crop and straighten page 1" })
    .tap({ timeout: 30_000 });
  const dialog = page.getByRole("dialog");
  const photo = dialog.locator("img");
  await expect(photo).toBeVisible({ timeout: 30_000 });
  // The handles as far out as they go.
  await dialog.getByRole("button", { name: "Use whole photo" }).tap();

  const measured = await dialog.evaluate((el) => {
    const buttons = [...el.querySelectorAll("button")].map((b) => {
      const r = b.getBoundingClientRect();
      return {
        name: b.getAttribute("aria-label") ?? b.textContent ?? "",
        width: r.width,
        height: r.height,
        inside:
          r.left >= -0.5 &&
          r.top >= -0.5 &&
          r.right <= window.innerWidth + 0.5 &&
          r.bottom <= window.innerHeight + 0.5,
      };
    });
    return { buttons, scrollWidth: el.scrollWidth, wide: el.clientWidth };
  });
  expect(measured.buttons.length).toBeGreaterThanOrEqual(7);
  expect(
    measured.buttons.filter((b) => b.width < 43.5 || b.height < 43.5),
  ).toEqual([]);
  expect(measured.buttons.filter((b) => !b.inside)).toEqual([]);
  expect(measured.scrollWidth).toBeLessThanOrEqual(measured.wide);

  const box = (await photo.boundingBox())!;
  const corner = dialog.getByRole("button", { name: "Bottom right corner" });
  const at = (await corner.boundingBox())!;
  const from = { x: at.x + at.width / 2, y: at.y + at.height / 2 };
  const touch = await page.context().newCDPSession(page);
  // Each event says when it happened: the thumb moves, then rests for half a
  // second before it lifts. Lifted while moving, Chromium takes it for a flick
  // and gives the next tap no click, on a blank page too (2026-12-23).
  const start = Date.now() / 1000;
  const send = (type: "touchStart" | "touchMove" | "touchEnd", k = 0) =>
    touch.send("Input.dispatchTouchEvent", {
      type,
      timestamp: start + (type === "touchEnd" ? 0.6 : k * 0.02),
      touchPoints:
        type === "touchEnd"
          ? []
          : [
              {
                x: from.x - k * 0.05 * box.width,
                y: from.y - k * 0.05 * box.height,
              },
            ],
    });
  await send("touchStart");
  for (let k = 1; k <= 4; k += 1) await send("touchMove", k);
  await send("touchEnd");
  // A fifth of the photo each way, still under the thumb.
  const left = await corner.evaluate((el) => [
    Number.parseFloat((el as HTMLElement).style.left),
    Number.parseFloat((el as HTMLElement).style.top),
  ]);
  expect(Math.abs(left[0]! - 80)).toBeLessThan(1);
  expect(Math.abs(left[1]! - 80)).toBeLessThan(1);
  await dialog.getByRole("button", { name: "Apply" }).tap();
  await expect(page.locator("[data-scan-page]")).toContainText("cropped");
});
