import { expect, test } from "@playwright/test";
import { axeViolations } from "./chat-citations-fixture";
import { flatForm } from "./create-forms-detect-fixture";
import { refuseConsent } from "./edit-paragraph";
import {
  add,
  expectOnThePrintedForm,
  findButton,
  openInEditor,
  outlines,
  panel,
  placed,
  row,
  summary,
} from "./edit-pdf-find-fields-steps";
import { makePdfBytes } from "./helpers";

/**
 * Edit PDF's Find fields (audit edit-pdf#5), through the page, with the
 * keyboard alone: a flat form is opened, the button pressed, one suggestion
 * unticked, the rest added, undone, done again and saved, and the saved
 * file's fields are read by pdf.js against what the form PRINTS.
 * Phone: edit-pdf-find-fields.mobile.spec.ts.
 */

const FINDER = "pdfxyz:lazy:editor-find-fields";
/** A rule's own name, in the chunk both tools' panels share. */
const RULES = "full-width-divider";

test.beforeEach(async ({ page }) => {
  await refuseConsent(page);
});

test("keyboard only: find, untick one, add, undo, redo, save", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await openInEditor(page, await flatForm());
  await findButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(summary(page)).toContainText(
    "Found 9 possible fields on 3 of 4 pages: check each one, untick what is wrong, then press Add.",
    { timeout: 30_000 },
  );
  await expect(summary(page)).toBeFocused();
  await expect(summary(page)).toContainText(
    "The writing on page 4 shows sideways or upside down",
  );
  // The one line that mentions signing is suggested, so none was left out.
  await expect(summary(page)).not.toContainText("signing");
  await expect(row(page, "Signature field, Signature, page 3")).toBeChecked();
  await expect(outlines(page).first()).toBeAttached();
  await expect(placed(page)).toContainText("0 items placed");
  expect(await axeViolations(page)).toEqual([]);

  // Tab: the page's own tick, then its rows from the top down.
  await page.keyboard.press("Tab");
  await expect(
    panel(page).getByRole("checkbox", { name: "Page 1: 5 of 5 ticked" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(row(page, "Text field, Full name, page 1")).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await expect(row(page, "Text field, Email, page 1")).not.toBeChecked();
  await expect(
    page.locator('[data-editor-page="0"] [data-found-field][data-on="false"]'),
  ).toHaveCount(1);

  // Coming to a row of another page brings its place into view.
  await row(page, "Signature field, Signature, page 3").focus();
  await expect(
    page.locator('[data-editor-page="2"] [data-found-field]'),
  ).toBeInViewport();

  await add(page).focus();
  await expect(add(page)).toHaveText("Add 8 fields");
  await page.keyboard.press("Enter");
  await expect(panel(page)).toHaveCount(0);
  await expect(findButton(page)).toBeFocused();
  await expect(outlines(page)).toHaveCount(0);
  await expect(placed(page)).toContainText("8 items placed");

  await page.keyboard.press("Control+z");
  await expect(placed(page)).toContainText("0 items placed");
  await page.keyboard.press("Control+Shift+z");
  await expect(placed(page)).toContainText("8 items placed");

  await expectOnThePrintedForm(page, [
    "1 full_name",
    "1 phone",
    "1 contact_me_by_email",
    "1 send_the_newsletter",
    "2 full_name_2",
    "2 email",
    "2 phone_2",
    "3 signature",
  ]);
});

test("an outline is ticked and unticked where it is, and the pages keep the rest", async ({
  page,
}) => {
  await openInEditor(page, await flatForm());
  await findButton(page).click();
  await expect(add(page)).toHaveText("Add 9 fields", { timeout: 30_000 });
  const first = page
    .locator('[data-editor-page="0"] [data-found-field]')
    .first();
  await first.scrollIntoViewIfNeeded();
  await first.click();
  await expect(first).toHaveAttribute("data-on", "false");
  await expect(row(page, "Text field, Full name, page 1")).not.toBeChecked();
  await expect(add(page)).toHaveText("Add 8 fields");
  await first.click();
  await expect(add(page)).toHaveText("Add 9 fields");
  await expect(placed(page)).toContainText("0 items placed");

  // A page turned: the list was of the page as it was.
  await page
    .getByRole("button", { name: /^Rotate/ })
    .first()
    .click();
  await expect(summary(page)).toHaveText(
    "The pages changed. Press Find fields again.",
  );
  await expect(outlines(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("a file with nothing to suggest says so", async ({ page }) => {
  await openInEditor(page, Buffer.from(await makePdfBytes("letter", 1)));
  await findButton(page).click();
  await expect(summary(page)).toContainText("Found nothing to suggest", {
    timeout: 30_000,
  });
  await expect(add(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(findButton(page)).toBeFocused();
});

test("the finder comes with the press, and a press it fails can be tried again", async ({
  page,
}) => {
  let down = true;
  const seen: string[] = [];
  await page.route("**/_next/static/chunks/**/*.js", async (route) => {
    const response = await route.fetch();
    const body = (await response.body()).toString("utf8");
    if (body.includes(RULES)) seen.push(RULES);
    if (body.includes(FINDER)) {
      seen.push(FINDER);
      if (down) return route.abort();
    }
    return route.fulfill({ response, body });
  });
  await openInEditor(page, await flatForm());
  await page.waitForLoadState("networkidle");
  expect(seen).toEqual([]);

  await findButton(page).click();
  const again = page.getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible({ timeout: 20_000 });
  expect(seen).toContain(FINDER);
  // Nothing else of the editor is lost.
  await expect(
    page.locator('[data-editor-page="0"] [data-page-raster] canvas'),
  ).toBeAttached();
  down = false;
  await again.click();
  await expect(add(page)).toHaveText("Add 9 fields", { timeout: 30_000 });
  expect(seen).toContain(RULES);
});
