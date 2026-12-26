import { expect, test } from "@playwright/test";
import { axeViolations } from "./chat-citations-fixture";
import { flatForm, starterShadowForm } from "./create-forms-detect-fixture";
import { refuseConsent } from "./edit-paragraph";
import {
  add,
  expectOnThePrintedForm,
  findButton,
  isSeen,
  openInEditor,
  outlines,
  panel,
  placed,
  row,
  summary,
} from "./edit-pdf-find-fields-steps";

/**
 * Edit PDF's Find fields on a touch phone (390 x 844): the list is a sheet in
 * the dock, over no more than its share of the screen; a row shows its place
 * in the part of the page above it; a tap on an outline unticks it.
 */
test("the last place on a page that ends the file is seen above the list", async ({
  page,
}) => {
  await refuseConsent(page);
  await openInEditor(page, await starterShadowForm(60));
  await findButton(page).scrollIntoViewIfNeeded();
  await findButton(page).tap();
  await expect(add(page)).toHaveText("Add 2 fields", { timeout: 30_000 });
  await panel(page).locator("[data-found-row] button").last().tap();
  const place = page.locator("[data-found-field]").last();
  await expect
    .poll(async () => {
      const at = await place.boundingBox();
      const over = await panel(page).boundingBox();
      return !!at && !!over && at.y > 56 && at.y + at.height < over.y;
    })
    .toBe(true);
});

// 2026-12-26: both sheets stand where the panel does. With one of them open
// the button lit up and nothing was seen, and a second press closed the
// panel, ticks and all, still unseen.
test("the button brings the list up over a selected item and over the Pages sheet", async ({
  page,
}) => {
  await refuseConsent(page);
  await openInEditor(page, await flatForm());
  const tools = page.getByRole("toolbar", { name: "Editor tools" });
  const check = tools.getByRole("button", { name: "Check", exact: true });
  await check.scrollIntoViewIfNeeded();
  await check.tap();
  await page
    .locator('[data-editor-page="0"]')
    .tap({ position: { x: 20, y: 20 } });
  const properties = page.locator("[data-properties-sheet]");
  await expect(properties).toBeVisible();
  await findButton(page).scrollIntoViewIfNeeded();
  await findButton(page).tap();
  await expect(add(page)).toHaveText("Add 9 fields", { timeout: 30_000 });
  await expect(panel(page)).toBeVisible();
  await expect(properties).toHaveCount(0);
  // The first place is above the sheet: there is something to check.
  await expect.poll(() => isSeen(outlines(page).first())).toBe(true);

  await row(page, "Text field, Email, page 1").uncheck();
  const pages = tools.getByRole("button", { name: "Pages" });
  await pages.scrollIntoViewIfNeeded();
  await pages.tap();
  await expect(page.getByRole("region", { name: "Pages" })).toBeVisible();
  await expect(panel(page)).toBeHidden();
  await expect(findButton(page)).toHaveAttribute("aria-pressed", "false");
  await findButton(page).scrollIntoViewIfNeeded();
  await findButton(page).tap();
  await expect(panel(page)).toBeVisible();
  await expect(page.getByRole("region", { name: "Pages" })).toHaveCount(0);
  await expect(add(page)).toHaveText("Add 8 fields");
  // Seen, the next press closes it.
  await findButton(page).tap();
  await expect(panel(page)).toHaveCount(0);
});

test("find, untick on the page, add and save on a phone", async ({ page }) => {
  test.setTimeout(90_000);
  await refuseConsent(page);
  await openInEditor(page, await flatForm());
  await findButton(page).scrollIntoViewIfNeeded();
  await findButton(page).tap();
  await expect(summary(page)).toContainText("Found 9 possible fields", {
    timeout: 30_000,
  });
  // Straight from the opened file, with the editor's top still low on the
  // screen: the first place is above the sheet, not behind it.
  await expect.poll(() => isSeen(outlines(page).first())).toBe(true);
  const sheet = (await panel(page).boundingBox())!;
  expect(sheet.height).toBeLessThanOrEqual(844 * 0.45 + 1);
  expect(sheet.x).toBeGreaterThanOrEqual(0);
  expect(sheet.x + sheet.width).toBeLessThanOrEqual(390);
  expect(await axeViolations(page)).toEqual([]);

  // A row's place is seen above the sheet, not under it.
  const words = panel(page).locator("[data-found-row] button", {
    hasText: "Signature field, Signature",
  });
  await words.scrollIntoViewIfNeeded();
  const target = (await words.boundingBox())!;
  expect(target.height).toBeGreaterThanOrEqual(44);
  await words.tap();
  const place = page.locator('[data-editor-page="2"] [data-found-field]');
  await expect
    .poll(async () => {
      const at = await place.boundingBox();
      const over = await panel(page).boundingBox();
      return !!at && !!over && at.y > 56 && at.y + at.height < over.y;
    })
    .toBe(true);
  const at = (await place.boundingBox())!;
  await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
  await expect(
    row(page, "Signature field, Signature, page 3"),
  ).not.toBeChecked();

  await expect(add(page)).toHaveText("Add 8 fields");
  await expect(add(page)).toBeInViewport({ ratio: 1 });
  await add(page).tap();
  await expect(panel(page)).toHaveCount(0);
  await expect(placed(page)).toContainText("8 items placed");
  await expectOnThePrintedForm(page, [
    "1 full_name",
    "1 email",
    "1 phone",
    "1 contact_me_by_email",
    "1 send_the_newsletter",
    "2 full_name_2",
    "2 email_2",
    "2 phone_2",
  ]);
});
