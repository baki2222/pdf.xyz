import { writeFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { applied } from "./edit-paragraph";
import { PRINTED } from "./create-forms-detect-fixture";
import { widgetsAsViewed } from "./create-forms-preview-fixture";
import { fileInput, waitForHydration } from "./helpers";

/** What the desktop and the phone spec of Edit PDF's Find fields share. */

export async function openInEditor(page: Page, buffer: Buffer) {
  await page.goto("/tools/edit-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "flat-form.pdf",
    mimeType: "application/pdf",
    buffer,
  });
  await expect(
    page.locator('[data-editor-page="0"] [data-page-raster] canvas'),
  ).toBeAttached({ timeout: 20_000 });
}

export const findButton = (page: Page) =>
  page
    .getByRole("toolbar", { name: "Editor tools" })
    .getByRole("button", { name: "Find fields", exact: true });
export const panel = (page: Page) =>
  page.getByRole("region", { name: "Find fields" });
export const summary = (page: Page) =>
  page.locator("[data-find-fields-summary]");
export const row = (page: Page, name: string) =>
  panel(page).getByRole("checkbox", { name, exact: true });
export const outlines = (page: Page) => page.locator("[data-found-field]");
export const add = (page: Page) =>
  panel(page).getByRole("button", { name: /^Add \d+ fields?$/ });
/**
 * Is the place seen where the visitor is asked to check it: in the window,
 * with nothing (the header, the list, the dock) over its middle?
 */
export const isSeen = (place: Locator) =>
  place.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return (
      document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === el
    );
  });
/** The line by the Apply button about places that are not fields yet. */
export const waiting = (page: Page) => page.locator("[data-found-waiting]");
/** Fields the editor has placed, on the pages that are drawn. */
export const placed = (page: Page): Locator =>
  page.locator("[data-wysiwyg-editor]").getByText(/\d+ items? placed/);

/** The saved file's fields: which there are, and each on what is printed. */
export async function expectOnThePrintedForm(page: Page, names: string[]) {
  const path = test.info().outputPath("saved.pdf");
  writeFileSync(path, await applied(page));
  const widgets = await widgetsAsViewed(path);
  expect(widgets.map((w) => `${w.page} ${w.name}`).sort()).toEqual(
    [...names].sort(),
  );
  for (const w of widgets) {
    const x = w.x * w.pageWidth;
    const y = w.y * w.pageHeight;
    const right = x + w.width * w.pageWidth;
    const top = y + w.height * w.pageHeight;
    const on = PRINTED.some(
      (p) =>
        p.page === w.page &&
        x >= p.x0 - 1 &&
        right <= p.x1 + 1 &&
        (p.kind === "square"
          ? y >= p.y0 - 1 && top <= p.y1 + 1
          : y >= p.y0 - 1 && y <= p.y0 + 2),
    );
    // The fixture's one signature line is not in PRINTED: it is on page 3.
    const signs = w.page === 3 && Math.abs(y - 600) <= 2 && right <= 401;
    expect(on || signs, `${w.name} sits on a printed line or box`).toBe(true);
  }
}
