import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { pdfPageImages } from "./client-proof/artifacts";
import { waitForHydration } from "./helpers";

/**
 * Scan to PDF's webcam (audit scan-to-pdf#2), in a real browser with
 * Chromium's FAKE camera (`--use-fake-device-for-media-stream`, a generated
 * moving picture — no real camera is opened). Proven at the points of
 * consumption: the served Permissions-Policy lets this page alone ask for the
 * camera; two captured frames become a downloaded PDF of two image pages;
 * and with the camera refused the page says so and offers the file picker.
 */

test.use({
  launchOptions: { args: ["--use-fake-device-for-media-stream"] },
});

const UI_TIMEOUT = 30_000;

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
  context,
}) => {
  await context.grantPermissions(["camera"]);
  await page.goto("/tools/scan-to-pdf");
  const take = page.getByRole("button", { name: "Take photo", exact: true });
  await waitForHydration(take);
  await take.click();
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

test("with the camera refused, the page says so and offers the picker", async ({
  page,
}) => {
  // No permission granted: headless Chromium refuses the request.
  await page.goto("/tools/scan-to-pdf");
  const take = page.getByRole("button", { name: "Take photo", exact: true });
  await waitForHydration(take);
  await take.click();
  await expect(page.getByRole("alert")).toContainText(
    /camera was not allowed|could not open the camera/,
    { timeout: UI_TIMEOUT },
  );
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser", { timeout: UI_TIMEOUT }),
    page.getByRole("button", { name: "Choose photos instead" }).click(),
  ]);
  expect(chooser.isMultiple()).toBe(true);
  await expect(page.getByRole("group", { name: "Camera" })).toHaveCount(0, {
    timeout: UI_TIMEOUT,
  });
});
