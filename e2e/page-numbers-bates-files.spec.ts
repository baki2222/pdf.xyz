import { expect, test } from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { ownerOnlyEncryptedPdf } from "../src/tests/encrypted-pdf-fixture";
import {
  batchRows,
  downloaded,
  downloadedArchive,
  expectCentered,
  openPageNumbers,
  readNumbered,
  SEQUENCE_WAIT_MS,
  sourcePdf,
} from "./fixtures/page-sequence";

/**
 * Add Page Numbers in the SERVED page (audit page-numbers#4 and #7,
 * 2026-12-23): one Bates sequence across several files, and italic numbers.
 * Every proof ends at the file a person downloads, read by pdf.js here.
 */

const A = (n: number) => `ACME-${String(n).padStart(6, "0")}`;

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, "denied");
  }, CONSENT_STORAGE_KEY);
});

test("a Bates sequence runs through the files in the order set by drag and by keyboard, past a locked file", async ({
  page,
}) => {
  await openPageNumbers(page, [
    await sourcePdf("alpha", 3),
    await sourcePdf("bravo", 2),
    {
      name: "locked.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(ownerOnlyEncryptedPdf()),
    },
    await sourcePdf("charlie", 4),
  ]);
  await page.getByRole("radio", { name: "Bates number" }).check();
  await page.getByLabel("Prefix").fill("ACME-");
  const rows = batchRows(page);
  const wait = { timeout: SEQUENCE_WAIT_MS };
  // Before the run: every file's first and last number, and the locked one.
  await expect(rows.nth(0)).toContainText(`${A(1)} to ${A(3)}`, wait);
  await expect(rows.nth(1)).toContainText(`${A(4)} to ${A(5)}`);
  await expect(rows.nth(2)).toContainText("It takes no numbers.");
  await expect(rows.nth(3)).toContainText(`${A(6)} to ${A(9)}`);
  await expect(page.locator("[data-sequence-notice]")).toContainText(
    "locked.pdf can’t be numbered",
  );

  // Drag charlie to the top, then move alpha down past bravo by keyboard.
  await rows.nth(3).dragTo(rows.nth(0));
  await expect(rows.nth(0)).toContainText("charlie.pdf");
  await expect(rows.nth(0)).toContainText(`${A(1)} to ${A(4)}`);
  const down = page.getByRole("button", { name: "Move alpha.pdf down" });
  await down.focus();
  await page.keyboard.press("Enter");
  await expect(rows.nth(1)).toContainText("bravo.pdf");
  await expect(rows.nth(1)).toContainText(`${A(5)} to ${A(6)}`);
  await expect(rows.nth(2)).toContainText(`${A(7)} to ${A(9)}`);
  await expect(down).toBeFocused();

  await page.getByRole("button", { name: "Number 4 PDFs" }).click();
  await expect(
    page.getByRole("heading", { name: "Batch complete. 3 done, 1 failed." }),
  ).toBeVisible(wait);
  await expect(rows.nth(0)).toContainText(`${A(1)} to ${A(4)}`);
  await expect(page.locator("[data-sequence-notice]")).toContainText(
    "locked.pdf can’t be numbered",
  );

  const { name, entries } = await downloadedArchive(page);
  expect(name).toBe("pdfxyz-numbered.zip");
  expect(
    entries.map((e) => [e.name, e.pages.map((p) => [p.source, p.label])]),
  ).toEqual([
    [
      "charlie-numbered.pdf",
      [1, 2, 3, 4].map((n) => [`charlie page ${n}`, A(n)]),
    ],
    ["bravo-numbered.pdf", [1, 2].map((n) => [`bravo page ${n}`, A(n + 4)])],
    ["alpha-numbered.pdf", [1, 2, 3].map((n) => [`alpha page ${n}`, A(n + 6)])],
  ]);
  entries.forEach((e) => expectCentered(e.pages));

  // The next file carries on from the last number used.
  await expect(page.getByText("The next number in this")).toContainText(A(10));
  await page.getByRole("button", { name: "Number more files" }).click();
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles(await sourcePdf("delta", 2));
  await expect(page.getByLabel("First number")).toHaveValue("10", wait);
  await page.getByRole("button", { name: /^Add page numbers/ }).click();
  await expect(
    page.getByText(`${A(10)} to ${A(11)}, next ${A(12)}`),
  ).toBeVisible(wait);
  const delta = await downloaded(page, /Download numbered PDF/);
  expect((await readNumbered(delta.bytes)).map((p) => p.label)).toEqual([
    A(10),
    A(11),
  ]);
});

test("ordinary numbers restart in each file until told to continue", async ({
  page,
}) => {
  const files = [await sourcePdf("one", 2), await sourcePdf("two", 3)];
  const run = async () => {
    await page.getByRole("button", { name: "Number 2 PDFs" }).click();
    await expect(
      page.getByRole("heading", { name: "Batch complete. 2 done, 0 failed." }),
    ).toBeVisible({ timeout: SEQUENCE_WAIT_MS });
    return (await downloadedArchive(page)).entries.map((e) =>
      e.pages.map((p) => p.label),
    );
  };
  await openPageNumbers(page, files);
  expect(await run()).toEqual([
    ["Page 1 of 2", "Page 2 of 2"],
    ["Page 1 of 3", "Page 2 of 3", "Page 3 of 3"],
  ]);
  await page.getByRole("button", { name: "Run again" }).click();
  await page
    .getByRole("checkbox", { name: /Continue from file to file/ })
    .check();
  await expect(batchRows(page).nth(1)).toContainText("3 to 5", {
    timeout: SEQUENCE_WAIT_MS,
  });
  expect(await run()).toEqual([
    ["Page 1 of 5", "Page 2 of 5"],
    ["Page 3 of 5", "Page 4 of 5", "Page 5 of 5"],
  ]);
});

test("Italic: the preview and the downloaded file are both in Times-Italic", async ({
  page,
}) => {
  await openPageNumbers(page, [await sourcePdf("italic", 2)]);
  await page.getByRole("button", { name: /Pages, font and color/ }).click();
  await page.getByRole("radio", { name: "Times" }).check();
  const preview = page.getByTestId("page-numbers-preview-first");
  await expect(preview).toHaveAttribute(
    "data-marks",
    /"face":"Times New Roman/,
    {
      timeout: SEQUENCE_WAIT_MS,
    },
  );
  await expect(preview).toHaveAttribute("data-state", "drawn");
  const upright = await preview.evaluate((c) =>
    (c as HTMLCanvasElement).toDataURL(),
  );
  await page.getByRole("checkbox", { name: "Italic" }).check();
  await expect(preview).toHaveAttribute("data-marks", /"italic":true/);
  await expect(preview).toHaveAttribute("data-state", "drawn");
  // The picture changed, not only the mark's description.
  expect(
    await preview.evaluate((c) => (c as HTMLCanvasElement).toDataURL()),
  ).not.toBe(upright);
  await page.getByRole("button", { name: /^Add page numbers/ }).click();
  const { bytes } = await downloaded(page, /Download numbered PDF/);
  const pages = await readNumbered(bytes);
  expect(pages.map((p) => [p.label, p.font])).toEqual([
    ["Page 1 of 2", "Times-Italic"],
    ["Page 2 of 2", "Times-Italic"],
  ]);
  expectCentered(pages);
});
