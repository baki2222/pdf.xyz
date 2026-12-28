import { readFileSync } from "node:fs";
import { test, expect, type Page } from "@playwright/test";
import {
  PDFDocument,
  PDFHexString,
  PDFName,
  StandardFonts,
  type PDFTextField,
} from "pdf-lib";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Fill Forms' rows and the page (finding forms-3, 2026-12-28): each row is
 * called what the form or the page calls it, never a cut "topmostSubform…";
 * the row in use and its box point at each other, by pointer and by
 * keyboard; and the file can be taken to Edit PDF to type on the page.
 */

const NAMES = {
  first: "topmostSubform[0].Page1[0].f1_01[0]",
  last: "topmostSubform[0].Page1[0].f1_02[0]",
  bare: "topmostSubform[0].Page1[0].f1_03[0]",
  married: "topmostSubform[0].Page2[0].c2_01[0]",
} as const;

async function form(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([420, 520]);
  const pdf = doc.getForm();
  const add = (name: string, y: number) => {
    const field = pdf.createTextField(name);
    field.enableRequired();
    field.addToPage(page, { x: 150, y, width: 220, height: 24 });
    return field;
  };
  add(NAMES.first, 440).acroField.dict.set(
    PDFName.of("TU"),
    PDFHexString.fromText("Your first name and middle initial"),
  );
  add(NAMES.last, 390);
  page.drawText("Last name:", { x: 80, y: 398, size: 11, font });
  add(NAMES.bare, 250);
  const second = doc.addPage([420, 520]);
  pdf
    .createCheckBox(NAMES.married)
    .addToPage(second, { x: 50, y: 400, width: 14, height: 14 });
  // The same field again, on the second page: one answer, two boxes.
  pdf
    .getTextField(NAMES.last)
    .addToPage(second, { x: 150, y: 300, width: 220, height: 24 });
  second.drawText("I am married", { x: 72, y: 403, size: 11, font });
  return Buffer.from(await doc.save());
}

async function open(page: Page) {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
  await page.goto("/tools/fill-forms");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "form.pdf",
    mimeType: "application/pdf",
    buffer: await form(),
  });
}

const row = (page: Page, name: string) =>
  page.getByRole("textbox", { name, exact: true });
const marked = (page: Page) =>
  page.getByTestId("fill-forms-page").locator("[data-active]");

test("rows are called what the form and the page call them, also in the warning", async ({
  page,
}) => {
  await open(page);
  await expect(
    row(page, "Your first name and middle initial required"),
  ).toBeVisible({ timeout: 20_000 });
  await expect(row(page, "Last name required")).toBeVisible();
  await expect(row(page, "f1_03 required")).toBeVisible();
  await expect(
    page.getByRole("checkbox", { name: "I am married", exact: true }),
  ).toBeVisible();
  await expect(page.locator("main")).not.toContainText("topmostSubform");

  await row(page, "f1_03 required").fill("x");
  await page.getByRole("button", { name: "Fill form", exact: true }).click();
  await expect(
    page.getByText("Your first name and middle initial, Last name. Fill"),
  ).toBeVisible();
});

test("a row and its box on the page point at each other", async ({ page }) => {
  await open(page);
  const last = row(page, "Last name required");
  await expect(last).toBeVisible({ timeout: 20_000 });
  const sheet = page.getByTestId("fill-forms-page");
  await expect(sheet.locator("img")).toBeVisible({ timeout: 20_000 });

  // The row marks its box.
  await last.focus();
  await expect(marked(page)).toHaveAttribute("data-box-of", NAMES.last);

  // A press on another box goes to its row.
  const at = await sheet
    .locator(`[data-box-of="${NAMES.first}"]`)
    .boundingBox();
  await page.mouse.click(at!.x + at!.width / 2, at!.y + at!.height / 2);
  const first = row(page, "Your first name and middle initial required");
  await expect(first).toBeFocused();
  await expect(marked(page)).toHaveAttribute("data-box-of", NAMES.first);
  await page.keyboard.type("Ada");
  await expect(first).toHaveValue("Ada");

  // By keyboard: from a row to its box on another page, and back.
  const show = page.getByRole("button", {
    name: "Show I am married on page 2",
  });
  await show.focus();
  await page.keyboard.press("Enter");
  await expect(marked(page)).toHaveAttribute("data-box-of", NAMES.married);
  const back = page.getByRole("button", {
    name: "I am married: go to its answer in the list",
  });
  await expect(back).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("checkbox", { name: "I am married", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Space");

  await page.getByRole("button", { name: "Fill form", exact: true }).click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    (async () => {
      await page.getByRole("button", { name: "Fill anyway" }).click();
      await page.getByRole("button", { name: "Download filled PDF" }).click();
    })(),
  ]);
  const saved = (
    await PDFDocument.load(readFileSync((await download.path())!))
  ).getForm();
  expect((saved.getField(NAMES.first) as PDFTextField).getText()).toBe("Ada");
  expect(saved.getCheckBox(NAMES.married).isChecked()).toBe(true);
});

test("Tab goes from answer to answer, and Shift+Tab to the row's own button", async ({
  page,
}) => {
  await open(page);
  const first = row(page, "Your first name and middle initial required");
  await expect(row(page, "Last name required")).toBeVisible({
    timeout: 20_000,
  });
  await first.focus();
  await page.keyboard.press("Tab");
  await expect(row(page, "Last name required")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(row(page, "f1_03 required")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(
    page.getByRole("button", { name: "Show f1_03 on page 1" }),
  ).toBeFocused();
});

test("a press on a field's second box keeps the page it is on", async ({
  page,
}) => {
  await open(page);
  const sheet = page.getByTestId("fill-forms-page");
  await expect(sheet).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Next page" }).click();
  const box = sheet.locator(`[data-box-of="${NAMES.last}"]`);
  await expect(page.getByText("Page 2 of 2.")).toBeVisible();
  await box.scrollIntoViewIfNeeded();
  const at = (await box.boundingBox())!;
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(row(page, "Last name required")).toBeFocused();
  await expect(marked(page)).toHaveAttribute("data-box-of", NAMES.last);
  await expect(page.getByText("Page 2 of 2.")).toBeVisible();
  // Another row brings its own page back.
  await row(page, "f1_03 required").focus();
  await expect(page.getByText("Page 1 of 2.")).toBeVisible();
});

test("the file goes along to Edit PDF", async ({ page }) => {
  await open(page);
  const first = row(page, "Your first name and middle initial required");
  await expect(first).toBeVisible({ timeout: 20_000 });
  await first.fill("Ada");
  // Answers typed here stay behind, which is asked about once: No stays.
  const asked: string[] = [];
  let agree = false;
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void (agree ? dialog.accept() : dialog.dismiss());
  });
  const link = page.getByRole("link", { name: "Open it in Edit PDF" });
  await link.click();
  expect(asked).toHaveLength(1);
  await expect(first).toHaveValue("Ada");
  agree = true;
  await link.click();
  await expect(page).toHaveURL(/\/tools\/edit-pdf$/);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain("your answers in Fill Forms");
  await expect(
    page.getByText("Loaded form.pdf from Fill Forms, unchanged."),
  ).toBeVisible({ timeout: 20_000 });
});
