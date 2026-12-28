import { expect, test, type Locator, type Page } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { downloadBytesOf, pdfPageTexts } from "./client-proof/artifacts";
import { fileInput, waitForHydration } from "./helpers";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";

/**
 * Wave 14, forms-5: by keyboard alone a signature could be made and never put
 * on the page, so Apply & download never came on. Enter on the pages now puts
 * the ready item in the middle of what is seen, selected, and the arrow keys
 * move it. No mouse is used here after the file is picked.
 */

async function fixture(pages = 1): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i += 1)
    doc
      .addPage([612, 792])
      .drawText(`PAGE ${i}`, { x: 72, y: 720, size: 14, font });
  return Buffer.from(await doc.save());
}

const pagesView = (page: Page) =>
  page.getByRole("region", { name: "Page view" });
const items = (page: Page) => page.locator("[data-object-id]");
const said = (page: Page) =>
  page.locator("[data-wysiwyg-editor] > [role=status]");

async function open(page: Page, slug: string, pages = 1) {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
  await page.goto(`/tools/${slug}`);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "contract.pdf",
    mimeType: "application/pdf",
    buffer: await fixture(pages),
  });
  await expect(
    page.locator('[data-editor-page="0"] [data-page-raster] canvas'),
  ).toBeAttached({ timeout: 30_000 });
}

/** Tab until `control` has the focus, as a person would. */
async function tabTo(page: Page, control: Locator, most = 60) {
  for (let i = 0; i < most; i += 1) {
    if (await control.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(control).toBeFocused();
}

/** The page has come to rest: closing the signature panel scrolls it. */
async function still(page: Page) {
  let last = Number.NaN;
  await expect
    .poll(async () => {
      const y = (await pagesView(page).boundingBox())!.y;
      const same = y === last;
      last = y;
      return same;
    })
    .toBe(true);
}

/** How far the item's middle is from the middle of what is seen, in pixels. */
async function offCentre(page: Page, item: Locator) {
  const view = (await pagesView(page).boundingBox())!;
  const box = (await item.boundingBox())!;
  const top = Math.max(view.y, 0);
  const bottom = Math.min(view.y + view.height, page.viewportSize()!.height);
  expect(bottom - top, "the pages are on the screen").toBeGreaterThan(60);
  return {
    x: box.x + box.width / 2 - (view.x + view.width / 2),
    y: box.y + box.height / 2 - (top + bottom) / 2,
  };
}

test("a signature is typed, placed, moved and saved by keyboard alone", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await open(page, "sign-pdf");
  await page.getByLabel("Your name").focus();
  await page.keyboard.type("Ada Lovelace");
  await tabTo(page, page.getByRole("button", { name: "Use signature" }));
  await page.keyboard.press("Enter");
  // The way on is said, and the focus is where the next key counts.
  await expect(said(page)).toContainText("press Enter");
  await expect(pagesView(page)).toBeFocused();
  await expect(items(page)).toHaveCount(0);

  await still(page);
  await page.keyboard.press("Enter");
  await expect(items(page)).toHaveCount(1);
  await expect(said(page)).toContainText("arrow keys");
  const item = items(page).first();
  const off = await offCentre(page, item);
  expect(Math.abs(off.x)).toBeLessThan(20);
  expect(Math.abs(off.y)).toBeLessThan(60);

  const before = (await item.boundingBox())!;
  for (let i = 0; i < 3; i += 1) await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowRight");
  const after = (await item.boundingBox())!;
  expect(after.y - before.y).toBeGreaterThan(10);
  expect(after.x - before.x).toBeGreaterThan(3);
  await expect(items(page)).toHaveCount(1);

  const apply = page.getByRole("button", { name: /Apply & download/ });
  await expect(apply).toBeEnabled();
  await tabTo(page, apply, 90);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.keyboard.press("Enter"),
  ]);
  const file = await downloadBytesOf(download);
  expect((await pdfPageTexts(file))[0]).toContain("Ada Lovelace");
});

/** Each tool that places with one click, and what it leaves on the page. */
const ONE_CLICK = [
  ["Check", "mark"],
  ["Date", "text"],
  ["Text field", "field"],
  ["Signature field", "field"],
  ["Rectangle", "shape"],
  ["Arrow", "line"],
  ["Redact", "redact"],
  ["Link", "link"],
] as const;

test("every one-click tool of Edit PDF places on Enter, on the page being read", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await open(page, "edit-pdf", 3);
  // Page 2 is brought into view, by the keys that scroll the pages.
  await pagesView(page).focus();
  await page.keyboard.press("Enter");
  // The control: with no placing tool, Enter puts nothing down.
  await expect(items(page)).toHaveCount(0);
  await page.locator('[data-editor-page="1"]').evaluate((el) => {
    const view = el.closest("[data-editor-viewport]")!;
    view.scrollTop +=
      el.getBoundingClientRect().top +
      el.clientHeight / 2 -
      view.getBoundingClientRect().top -
      view.clientHeight / 2;
  });
  for (const [i, [label, kind]] of ONE_CLICK.entries()) {
    const button = page.getByRole("button", { name: label, exact: true });
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(items(page), `${label}: only chosen yet`).toHaveCount(i);
    await pagesView(page).focus();
    await page.keyboard.press("Enter");
    await expect(items(page), label).toHaveCount(i + 1);
    const placed = page.locator(
      `[data-editor-page="1"] [data-object-id][data-object-kind="${kind}"]`,
    );
    await expect(placed.last(), label).toBeAttached();
    if (label === "Link") {
      // Its address is asked for first; the arrow keys move it from the pages.
      await expect(page.getByLabel("Link address")).toBeFocused();
      await expect(said(page)).toContainText("Type its address");
      await pagesView(page).focus();
    }
    const before = (await placed.last().boundingBox())!;
    await page.keyboard.press("Shift+ArrowUp");
    await expect
      .poll(async () => (await placed.last().boundingBox())!.y, {
        message: `${label}: the arrow keys move it`,
      })
      .toBeLessThan(before.y - 3);
  }
});

test("Enter with the Text tool opens a box to type in, in the middle", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await open(page, "edit-pdf");
  await page.getByRole("button", { name: "Text", exact: true }).focus();
  await page.keyboard.press("Enter");
  await pagesView(page).focus();
  await still(page);
  await page.keyboard.press("Enter");
  await page.keyboard.type("BY KEYS");
  await page.keyboard.press("Escape");
  const box = page.locator('[data-object-kind="text"]');
  await expect(box).toHaveCount(1);
  // The Enter that opened it is not a line of its text.
  await expect(box.locator("text")).toHaveText("BY KEYS");
  // Escape leaves the focus on the pages, not at the top of the site.
  await expect(pagesView(page)).toBeFocused();
  const before = (await box.boundingBox())!;
  await page.keyboard.press("Shift+ArrowDown");
  await expect
    .poll(async () => (await box.boundingBox())!.y)
    .toBeGreaterThan(before.y + 3);
});
