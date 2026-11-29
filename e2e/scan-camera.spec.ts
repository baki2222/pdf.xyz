import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { pdfPageImages } from "./client-proof/artifacts";
import { waitForHydration } from "./helpers";

/**
 * Scan to PDF's webcam (audit scan-to-pdf#2), in a real browser with
 * Chromium's FAKE camera (`--use-fake-device-for-media-stream`, a generated
 * moving picture — no real camera is opened). Proven at the points of
 * consumption: the served Permissions-Policy lets this page alone ask for the
 * camera; two captured frames become a downloaded PDF of two image pages;
 * and when the browser does not hand over the camera the page says so and
 * offers the file picker (`e2e/scan-camera-refused.spec.ts`, its own file:
 * the launch flags differ, and they are set per file).
 *
 * MEASURED 2026-11-29 (Playwright's headless Chromium, Windows): with the
 * fake device but no prompt answer, `getUserMedia` rejects with
 * NotSupportedError even after `grantPermissions(["camera"])`, and
 * `--deny-permission-prompts` gives the same; `--use-fake-ui-for-media-stream`
 * answers the prompt with "allow". So the capture runs with that flag, the
 * browser's own refusal is the run without it, and a refusal BY THE READER
 * (NotAllowedError, which this browser cannot be made to raise) is a stubbed
 * rejection, to check the words the page gives for it.
 */

test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  },
});

const UI_TIMEOUT = 30_000;

async function pressTakePhoto(page: Page) {
  await page.goto("/tools/scan-to-pdf");
  const take = page.getByRole("button", { name: "Take photo", exact: true });
  await waitForHydration(take);
  await take.click();
}

test("the scan page alone may ask for the camera (served header)", async ({
  request,
}) => {
  const scan = await request.get("/tools/scan-to-pdf");
  expect(scan.headers()["permissions-policy"]).toContain("camera=(self)");
  expect(scan.headers()["permissions-policy"]).toContain("microphone=()");
  const home = await request.get("/");
  expect(home.headers()["permissions-policy"]).toContain("camera=()");
  const merge = await request.get("/tools/merge-pdf");
  expect(merge.headers()["permissions-policy"]).toContain("camera=()");
});

test("two pages captured with the webcam become a two-page PDF", async ({
  page,
}) => {
  await pressTakePhoto(page);
  const camera = page.getByRole("group", { name: "Camera" });
  await expect(camera).toBeVisible({ timeout: UI_TIMEOUT });
  const capture = camera.getByRole("button", { name: "Capture page" });
  await expect(capture).not.toHaveAttribute("aria-disabled", "true", {
    timeout: UI_TIMEOUT,
  });
  await capture.click();
  await expect(page.locator("[data-scan-page]")).toHaveCount(1, {
    timeout: UI_TIMEOUT,
  });
  await capture.click();
  await expect(page.locator("[data-scan-page]")).toHaveCount(2, {
    timeout: UI_TIMEOUT,
  });
  await camera.getByRole("button", { name: "Done" }).click();
  await expect(camera).toHaveCount(0, { timeout: UI_TIMEOUT });
  // Done turned the camera off: no live track is left in the page.
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll("video")].some((v) => v.srcObject !== null),
    ),
  ).toBe(false);

  await page.locator("main [data-run-trigger]").first().click();
  const button = page.getByRole("button", { name: "Download PDF" });
  await expect(button).toBeVisible({ timeout: UI_TIMEOUT });
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    button.click(),
  ]);
  const perPage = await pdfPageImages(readFileSync((await download.path())!));
  expect(perPage.map((images) => images.length)).toEqual([1, 1]);
  for (const [image] of perPage) {
    expect(image!.width).toBeGreaterThan(100);
    expect(image!.height).toBeGreaterThan(100);
  }
});
