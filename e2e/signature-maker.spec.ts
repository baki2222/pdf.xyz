import { expect, test, type Page } from "@playwright/test";
import { SIGNATURE_INKS, inkRgb } from "../src/lib/pdf/editor/signature-ink";
import { SIGNATURE_MAX_EDGE } from "../src/lib/pdf/signature-image";
import { fileInput, makePdfBytes, waitForHydration } from "./helpers";
import {
  colourGap,
  inkOnPad,
  saveSignature,
  signaturePhoto,
} from "./signature-maker-fixture";

/**
 * Signature Maker (audit catalogue-missing-tools#11) on the served build: a
 * signature drawn, typed and photographed with no PDF opened, each saved and
 * its pixels read back, and nothing sent anywhere.
 */
const blue = SIGNATURE_INKS.find((i) => i.id === "blue")!;
const UI_TIMEOUT = 30_000;

async function open(page: Page) {
  await page.goto("/tools/signature-maker");
  await waitForHydration(page.getByLabel("Your name"));
  // The analytics question lies over the right half of a pad this low.
  await page.getByRole("button", { name: "No thanks" }).click();
  return page.getByRole("region", { name: "Create a signature" });
}
const made = (page: Page) =>
  page.getByRole("heading", { name: "Signature downloaded" });

test("drawn: Undo takes one stroke back, a stroke off the pad goes on, and the PNG is sharp and see-through", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") sent.push(`${r.method()} ${r.url()}`);
  });
  const panel = await open(page);
  await panel.getByRole("tab", { name: "Draw" }).click();
  const pad = panel.getByLabel("Signature drawing area");
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  // The whole pad is in the window, with its buttons.
  expect(box.height).toBeLessThan(300);
  // Read each time: a press on a button may have scrolled the page.
  const moveTo = async (x: number, y: number, steps = 1) => {
    const now = (await pad.boundingBox())!;
    await page.mouse.move(now.x + now.width * x, now.y + now.height * y, {
      steps,
    });
  };

  // Out over the top edge and back in: one stroke, no lift.
  await moveTo(0.05, 0.8);
  await page.mouse.down();
  await moveTo(0.15, -0.3, 8);
  await moveTo(0.25, 0.8, 8);
  await moveTo(0.4, 0.2, 8);
  await page.mouse.up();
  const first = await inkOnPad(pad);
  expect(first.left).toBeGreaterThan(0.01);
  expect(first.right).toBe(0);

  await moveTo(0.6, 0.8);
  await page.mouse.down();
  await moveTo(0.95, 0.2, 8);
  await page.mouse.up();
  expect((await inkOnPad(pad)).right).toBeGreaterThan(0.005);
  await panel.getByRole("button", { name: "Undo" }).click();
  expect(await inkOnPad(pad)).toEqual(first);

  // Drawn again, and the ink is changed after the drawing.
  await moveTo(0.6, 0.8);
  await page.mouse.down();
  await moveTo(0.95, 0.2, 8);
  await page.mouse.up();
  await panel.getByRole("radio", { name: blue.label }).click();
  const drawn = await saveSignature(page);
  expect(drawn.file).toBe("signature.png");
  expect(drawn.corners.filter((a) => a > 0).length).toBeLessThanOrEqual(1);
  expect(drawn.width).toBe(SIGNATURE_MAX_EDGE);
  expect(drawn.ink).toBeGreaterThan(0.005);
  expect(colourGap(drawn.colour, inkRgb(blue.hex))).toBeLessThan(6);

  // The result says what was saved, and has the reader's focus.
  await expect(made(page)).toBeVisible({ timeout: UI_TIMEOUT });
  await expect(page.locator("main")).toContainText(
    `signature.png · ${drawn.width} × ${drawn.height} pixels · transparent background`,
  );
  expect(
    await page.evaluate(() => {
      const at = document.activeElement;
      return at !== null && at !== document.body
        ? at.closest("[data-runner-stage]") !== null
        : false;
    }),
  ).toBe(true);
  const picture = page.getByAltText("Your signature");
  expect(
    await picture.evaluate((el) => getComputedStyle(el).backgroundColor),
  ).toBe("rgb(255, 255, 255)");

  // The drawing is still there to change, and so is the reader's place.
  await page.getByRole("button", { name: "Back to adjust" }).click();
  await expect(
    panel.getByRole("button", { name: "Download as PNG" }),
  ).toBeFocused();
  expect((await inkOnPad(pad)).left).toBeGreaterThan(0.01);
  await panel.getByRole("button", { name: "Clear" }).click();
  expect(await inkOnPad(pad)).toEqual({ left: 0, right: 0 });
  await panel.getByRole("button", { name: "Download as PNG" }).click();
  await expect(panel.getByRole("alert")).toHaveText(
    "Draw your signature first.",
  );
  expect(sent).toEqual([]);
});

test("typed with the keyboard alone, saved for next time, and ready in Sign PDF", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const panel = await open(page);
  await panel.getByLabel("Your name").focus();
  await page.keyboard.type("Ada Lovelace");
  const press = async (name: string, key: string) => {
    const control = panel.getByRole(
      name === "Save for next time" ? "checkbox" : "button",
      { name },
    );
    for (let i = 0; i < 20; i += 1) {
      if (await control.evaluate((el) => el === document.activeElement)) break;
      await page.keyboard.press("Tab");
    }
    await expect(control).toBeFocused();
    await page.keyboard.press(key);
  };
  await press("Save for next time", "Space");
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    press("Download as PNG", "Enter"),
  ]);
  expect(download.suggestedFilename()).toBe("signature.png");
  await expect(made(page)).toBeVisible({ timeout: UI_TIMEOUT });
  const again = await saveSignature(page, "Download again");
  expect(again.corners).toEqual([0, 0, 0, 0]);
  expect(again.ink).toBeGreaterThan(0.02);
  expect(again.width).toBeGreaterThan(again.height * 2);

  await page
    .locator("main")
    .getByRole("link", { name: "Sign PDF" })
    .first()
    .click();
  await expect(page).toHaveURL(/\/tools\/sign-pdf$/);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "contract.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await makePdfBytes("contract")),
  });
  await expect(
    page.getByRole("button", { name: "Use saved signature “Ada Lovelace”" }),
  ).toBeVisible({ timeout: UI_TIMEOUT });
});

test("a photo loses its paper, and keeps it when asked", async ({ page }) => {
  test.setTimeout(120_000);
  const panel = await open(page);
  await panel.getByRole("tab", { name: "Upload" }).click();
  await panel
    .locator('input[type="file"]')
    .first()
    .setInputFiles(signaturePhoto());
  await expect(panel.getByAltText("Signature preview")).toBeVisible({
    timeout: UI_TIMEOUT,
  });
  const photo = await saveSignature(page);
  expect(photo.corners).toEqual([0, 0, 0, 0]);
  expect(photo.ink).toBeGreaterThan(0.02);
  expect(Math.max(...photo.colour)).toBeLessThan(80);

  // CONTROL: with the paper kept it is a JPEG, says so, and has no holes.
  await page.getByRole("button", { name: "Back to adjust" }).click();
  await panel.getByLabel("Remove paper background").uncheck();
  const kept = await saveSignature(page, "Download as JPEG");
  expect(kept.file).toBe("signature.jpg");
  expect(kept.corners).toEqual([255, 255, 255, 255]);
  await expect(page.locator("main")).toContainText("with its paper");
});
