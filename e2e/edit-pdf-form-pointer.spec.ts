import { test, expect } from "@playwright/test";

/**
 * Audit edit-pdf#5, read from the SERVED page: Edit PDF tells a visitor with a
 * flat form that Create Fillable Forms' Find fields finds the blanks, links
 * that tool inside the page body (its Related tools card, not only the site
 * navigation every page carries), and says a scanned form is not searched.
 */

const WAIT_MS = 20_000;

test("Edit PDF points flat forms to Create Fillable Forms, with a link in the page body", async ({
  page,
}) => {
  await page.goto("/tools/edit-pdf");
  const main = page.locator("main");
  await expect(
    main.getByText("Turn a flat form into a fillable one"),
  ).toBeVisible({ timeout: WAIT_MS });
  await expect(
    main.getByText(/press “Find fields”/, { exact: false }),
  ).toBeVisible({ timeout: WAIT_MS });
  await expect(
    main.getByText(
      /A scanned form, where each page is only a picture, is not searched/,
    ),
  ).toBeVisible({ timeout: WAIT_MS });
  const related = main
    .getByRole("heading", { name: "Related tools" })
    .locator("xpath=ancestor::div[contains(@class,'border-t')][1]");
  const link = related.locator('a[href="/tools/create-forms"]');
  await expect(link).toHaveCount(1, { timeout: WAIT_MS });
});
