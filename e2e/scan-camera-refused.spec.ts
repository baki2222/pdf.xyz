import { expect, test, type Page } from "@playwright/test";
import { waitForHydration } from "./helpers";

/**
 * Scan to PDF's webcam when the browser does not hand over the camera
 * (audit scan-to-pdf#2): the page says so in plain words and offers the file
 * picker. Chromium's fake camera device is present but no prompt is
 * answered, which in Playwright's headless Chromium makes `getUserMedia`
 * reject (measured 2026-11-29: NotSupportedError, also after
 * `grantPermissions(["camera"])` and with `--deny-permission-prompts`). A
 * refusal BY THE READER (NotAllowedError, which this browser cannot be made
 * to raise) is a stubbed rejection, to check the words the page gives for it.
 * The capture itself is `e2e/scan-camera.spec.ts` (launch flags are set per
 * file, so the two cannot share one).
 */

test.use({ launchOptions: { args: ["--use-fake-device-for-media-stream"] } });

const UI_TIMEOUT = 30_000;

async function pressTakePhoto(page: Page) {
  await page.goto("/tools/scan-to-pdf");
  const take = page.getByRole("button", { name: "Take photo", exact: true });
  await waitForHydration(take);
  await take.click();
}

test("the browser's refusal: the page says so and offers the picker", async ({
  page,
}) => {
  await pressTakePhoto(page);
  const note = page
    .getByRole("alert")
    .filter({ hasText: "Choose photos instead" });
  await expect(note).toContainText(/could not open the camera|not allowed/, {
    timeout: UI_TIMEOUT,
  });
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser", { timeout: UI_TIMEOUT }),
    page.getByRole("button", { name: "Choose photos instead" }).click(),
  ]);
  expect(chooser.isMultiple()).toBe(true);
  await expect(page.getByRole("group", { name: "Camera" })).toHaveCount(0, {
    timeout: UI_TIMEOUT,
  });
});

test("the reader's refusal is named as such", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException("denied", "NotAllowedError"));
  });
  await pressTakePhoto(page);
  await expect(
    page.getByRole("alert").filter({ hasText: "Choose photos instead" }),
  ).toContainText("The camera was not allowed", { timeout: UI_TIMEOUT });
});
