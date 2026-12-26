import { test, expect } from "@playwright/test";

/**
 * Audit edit-pdf#5, read from the SERVED page: Edit PDF tells a visitor with a
 * flat form to press its own Find fields, says a page that is only a picture
 * is not searched, and links Create Fillable Forms, for what its own fields
 * lack, inside the page body (its Related tools card, not only the site
 * navigation every page carries). Until 2026-12-26 it had no finder, and this
 * held the words that sent a visitor to the other tool's.
 *
 * The words are read from the served HTML (the use cases sit in a section a
 * visitor opens, so they are in the page but not on screen at load), and
 * the link from the rendered page.
 */

const WAIT_MS = 20_000;

test("Edit PDF says what Find fields does with a flat form, and links Create Fillable Forms in the page body", async ({
  page,
  request,
}) => {
  const html = await (await request.get("/tools/edit-pdf")).text();
  for (const words of [
    "Turn a flat form into a fillable one",
    "Under Forms, press “Find fields”",
    "A page that is only a picture is not searched",
    "sizes typed as numbers, use Create Fillable Forms",
  ])
    expect(html, words).toContain(words);
  expect(html).not.toContain("does not look for the blanks");

  await page.goto("/tools/edit-pdf");
  const related = page
    .locator("main")
    .getByRole("heading", { name: "Related tools" })
    .locator("xpath=ancestor::div[contains(@class,'border-t')][1]");
  await expect(related.locator('a[href="/tools/create-forms"]')).toHaveCount(
    1,
    { timeout: WAIT_MS },
  );
});
