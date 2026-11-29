import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { pdfPageImages } from "./client-proof/artifacts";
import { waitForHydration } from "./helpers";

/**
 * Scan to PDF's webcam (audit scan-to-pdf#2), in a real browser with
 * Chromium's FAKE camera (`--use-fake-device-for-media-stream`, a generated
 * moving picture — no real camera is opened). Proven at the points of
 * consumption: the served Permissions-Policy lets every page allow the camera
 * on its own origin, so a visit that ARRIVES by an in-site link can open it
 * (a policy is fixed when the document loads; review of lane w1, 2026-11-29:
 * camera=(self) on the scan page alone left every such visit blocked, and
 * the reader was told to change their site settings); two captured frames become a downloaded PDF of two image pages;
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

test("every page lets its own origin ask for the camera (served header)", async ({
  request,
}) => {
  // Inverted 2026-11-29: this pinned camera=() on "/" and Merge, the defect.
  for (const url of ["/tools/scan-to-pdf", "/", "/tools/merge-pdf"]) {
    const policy = (await request.get(url)).headers()["permissions-policy"];
    expect(policy, url).toContain("camera=(self)");
    expect(policy, url).toContain("microphone=()");
  }
});

test("the webcam opens on a scan page reached by a link from the home page", async ({
  page,
}) => {
  await page.goto("/");
  const link = page.locator('main a[href="/tools/scan-to-pdf"]').first();
  await waitForHydration(link);
  // A marker on the window survives a soft navigation only: it proves the
  // scan page below runs in the HOME page's document, the case at issue.
  await page.evaluate(() => {
    (window as unknown as { __softNav: boolean }).__softNav = true;
  });
  await link.click();
  await page.waitForURL("**/tools/scan-to-pdf", { timeout: UI_TIMEOUT });
  const take = page.getByRole("button", { name: "Take photo", exact: true });
  await waitForHydration(take);
  expect(
    await page.evaluate(
      () => (window as unknown as { __softNav?: boolean }).__softNav === true,
    ),
    "health: the link was followed without a document load",
  ).toBe(true);
  await take.click();
  await expect(page.getByRole("group", { name: "Camera" })).toBeVisible({
    timeout: UI_TIMEOUT,
  });
  // No camera problem note in the page (Next's route announcer, outside
  // main, is also role="alert" after a soft navigation, and says the title).
  await expect(page.locator("main").getByRole("alert")).toHaveCount(0, {
    timeout: UI_TIMEOUT,
  });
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
