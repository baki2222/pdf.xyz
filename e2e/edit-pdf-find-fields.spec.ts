import { expect, test } from "@playwright/test";
import { axeViolations } from "./chat-citations-fixture";
import { flatForm } from "./create-forms-detect-fixture";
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
  waiting,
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

  // Tab: Add, before any row (since 2026-12-26: it came after the last of
  // them), then the page's own tick, then its rows from the top down.
  await page.keyboard.press("Tab");
  await expect(add(page)).toBeFocused();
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

// 2026-12-26: the panel opened below the last line on the screen, and took
// the keyboard's focus there without scrolling.
for (const [width, height] of [
  [1280, 720],
  [1024, 600],
  [640, 400],
] as const)
  test(`at ${width} x ${height} the press shows what was found`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await openInEditor(page, await flatForm());
    await findButton(page).focus();
    await page.keyboard.press("Enter");
    await expect(add(page)).toHaveText("Add 9 fields", { timeout: 30_000 });
    await expect(summary(page)).toBeFocused();
    await expect(summary(page).locator("p").first()).toBeInViewport({
      ratio: 1,
    });
    await expect(add(page)).toBeInViewport({ ratio: 1 });
  });

// 2026-12-26: between a phone and a wide screen the list is above the pages,
// and only the pages' own box was scrolled: no row's place was on the screen.
for (const [width, height] of [
  [820, 1100],
  [640, 400],
  [1024, 600],
] as const)
  test(`at ${width} x ${height} a row and its place are seen together`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await openInEditor(page, await flatForm());
    await findButton(page).click();
    await expect(add(page)).toHaveText("Add 9 fields", { timeout: 30_000 });
    for (const [name, on] of [
      ["Text field, Full name, page 1", 0],
      ["Signature field, Signature, page 3", 2],
      ["Text field, Phone, page 1", 0],
    ] as const) {
      await row(page, name).focus();
      const place = page
        .locator(`[data-editor-page="${on}"] [data-found-field]`)
        .nth(name.includes("Phone") ? 2 : 0);
      await expect.poll(() => isSeen(place), `the place of ${name}`).toBe(true);
      await expect(row(page, name)).toBeInViewport({ ratio: 1 });
    }

    // From lower down: the pages' top edge is under the header, so the first
    // place is on the screen but behind whatever stands there.
    await add(page).focus();
    await page.getByRole("region", { name: "Page view" }).evaluate((el) =>
      window.scrollBy({
        top: el.getBoundingClientRect().top - 60,
        behavior: "instant",
      }),
    );
    await row(page, "Text field, Full name, page 1").focus();
    await expect
      .poll(() =>
        isSeen(
          page.locator('[data-editor-page="0"] [data-found-field]').first(),
        ),
      )
      .toBe(true);
  });

test("by the Apply button it says what is ticked and not added, until it is", async ({
  page,
}) => {
  await openInEditor(page, await flatForm());
  await expect(waiting(page)).toHaveCount(0);
  await findButton(page).click();
  const line = (n: number) =>
    `${n} suggested fields are not added yet: check them, then press “Add ${n} fields”.`;
  // Nothing else was done, and Apply is off.
  await expect(waiting(page)).toHaveText(line(9), { timeout: 30_000 });
  await row(page, "Text field, Email, page 1").uncheck();
  await expect(waiting(page)).toHaveText(line(8));

  // With an edit made, Apply would save the file without them.
  await page
    .getByRole("toolbar", { name: "Editor tools" })
    .getByRole("button", { name: "Check", exact: true })
    .click();
  await page
    .locator('[data-editor-page="0"]')
    .click({ position: { x: 20, y: 20 } });
  await expect(placed(page)).toContainText("1 item placed");
  await expect(
    page.getByRole("button", { name: /apply & download/i }),
  ).toBeEnabled();
  await expect(waiting(page)).toHaveText(line(8));
  await add(page).click();
  await expect(waiting(page)).toHaveCount(0);
  await expect(placed(page)).toContainText("9 items placed");
});

test("Escape closes it from the pages too, after what is selected there", async ({
  page,
}) => {
  await openInEditor(page, await flatForm());
  await findButton(page).click();
  await expect(add(page)).toHaveText("Add 9 fields", { timeout: 30_000 });
  await page
    .locator('[data-editor-page="0"] [data-found-field]')
    .first()
    .click();
  await expect(page.getByRole("region", { name: "Page view" })).toBeFocused();
  // Its first press is for the tool that is chosen.
  await page.keyboard.press("t");
  await page.keyboard.press("Escape");
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(findButton(page)).toBeFocused();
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
