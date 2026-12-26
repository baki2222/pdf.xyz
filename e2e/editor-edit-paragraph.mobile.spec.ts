import { expect, test } from "@playwright/test";
import {
  applied,
  box,
  drawnLines,
  expectSameLines,
  fileLines,
  openForEditing,
  outline,
  refuseConsent,
  shot,
  unit,
} from "./edit-paragraph";

/**
 * Edit text by the paragraph on a touch phone (390 x 844, 3x): the choice is
 * in the dock above the toolbar, a tap opens the paragraph, the note over the
 * box stays inside the screen, and the file has the lines that are drawn.
 */

test.beforeEach(async ({ page }) => {
  await refuseConsent(page);
});

test("choose Paragraph, tap one, retype it, download", async ({ page }) => {
  test.setTimeout(90_000);
  await openForEditing(page, "chrome-letter.pdf");
  const paragraph = unit(page, "Paragraph");
  await expect(paragraph).toBeInViewport({ ratio: 1 });
  for (const name of ["Line", "Paragraph"] as const) {
    const target = (await unit(page, name).boundingBox())!;
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(target.width).toBeGreaterThanOrEqual(44);
  }
  await paragraph.tap();
  const still = outline(page, "We still need");
  await expect(still).toBeAttached({ timeout: 20_000 });
  await shot(page, "phone-outlines");
  await still.scrollIntoViewIfNeeded();
  const at = (await still.boundingBox())!;
  await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
  await expect(box(page)).toBeFocused();
  // The choice makes room for the keyboard while a paragraph is typed.
  await expect(paragraph).toHaveCount(0);
  await box(page).press("End");
  await box(page).pressSequentially(
    " We need four helpers, two in the morning and two after lunch, and somebody to take the money home. ZQ!",
  );
  await expect(page.locator("[data-paragraph-warning]")).toHaveCount(1);
  await shot(page, "phone-typing");
  const note = (await page.locator("[data-paragraph-note]").boundingBox())!;
  expect(note.x).toBeGreaterThanOrEqual(0);
  expect(note.x + note.width).toBeLessThanOrEqual(390);
  await expect(page.locator("[data-paragraph-note]")).toBeInViewport({
    ratio: 1,
  });
  // A tap outside the box finishes it.
  const sheet = (await page.locator('[data-editor-page="0"]').boundingBox())!;
  await page.touchscreen.tap(sheet.x + sheet.width - 6, at.y);
  await expect(box(page)).toHaveCount(0);
  await shot(page, "phone-finished");
  const drawn = await drawnLines(page);
  expect(drawn.length).toBeGreaterThan(1);
  const after = await fileLines(await applied(page));
  expectSameLines(drawn.slice(0, 2), after);
  expect(after.map((l) => l.text).join("")).toContain("Westillneedhelp");
});
