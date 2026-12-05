import { test, expect } from "@playwright/test";

/**
 * Audit edit-pdf#5, read from the SERVED page: Edit PDF tells a visitor with a
 * flat form that Create Fillable Forms' Find fields finds the blanks, links
 * that tool inside the page body (its Related tools card, not only the site
 * navigation every page carries), and says a scanned form is not searched.
 *
 * The words are read from the served HTML (the use cases sit in a section a
 * visitor opens, so they are in the page but not on screen at load), and
 * the link from the rendered page.
 */

const WAIT_MS = 20_000;

test("Edit PDF points flat forms to Create Fillable Forms, with a link in the page body", async ({
  page,
  request,
}) => {
  const html = await (await request.get("/tools/edit-pdf")).text();
  for (const words of [
    "Turn a flat form into a fillable one",
    "open Create Fillable Forms and press “Find fields”",
    "A scanned form, where each page is only a picture, is not searched",
  ])
    expect(html, words).toContain(words);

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
