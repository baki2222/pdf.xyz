import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  PDFDocument,
  StandardFonts,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";
import { denyConsent } from "./markdown-preview-fixture";

/**
 * Audit wave 2, pdf-to-markdown#7, through the SERVED page and read from the
 * downloaded .md: a bold phrase comes out as **phrase**, an oblique one as
 * *phrase*, and a short bold line standing alone becomes a heading. The
 * control is the same document drawn in regular Helvetica only: no markup.
 * In the browser the fonts' styles come from pdf.js's own font objects, the
 * path the unit test runs in Node's legacy build.
 */

const SIZE = 11;
const PITCH = 14;
const RESULT_TIMEOUT = 30_000;

function runs(page: PDFPage, y: number, parts: [string, PDFFont][]) {
  let x = 72;
  for (const [text, font] of parts) {
    page.drawText(text, { x, y, size: SIZE, font });
    x += font.widthOfTextAtSize(text, SIZE);
  }
}

async function termsPdf(styled: boolean): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = styled
    ? await doc.embedFont(StandardFonts.HelveticaBold)
    : regular;
  const italic = styled
    ? await doc.embedFont(StandardFonts.HelveticaOblique)
    : regular;
  const page = doc.addPage([612, 792]);
  let y = 720;
  runs(page, y, [
    ["The payment is due ", regular],
    ["within thirty days", bold],
    [" of the invoice date, and every reminder", regular],
  ]);
  y -= PITCH;
  runs(page, y, [
    ["is sent by post to the ", regular],
    ["registered address", italic],
    [" on file with the office.", regular],
  ]);
  y -= PITCH * 2.2;
  runs(page, y, [["Late Payment", bold]]);
  y -= PITCH * 2.2;
  runs(page, y, [
    [
      "Interest is charged on any amount still unpaid after the date shown",
      regular,
    ],
  ]);
  y -= PITCH;
  runs(page, y, [
    ["on the invoice, at the rate agreed in the contract.", regular],
  ]);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

async function downloadMarkdown(
  page: import("@playwright/test").Page,
  pdf: Buffer,
): Promise<string> {
  await page.goto("/tools/pdf-to-markdown");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "terms.pdf",
    mimeType: "application/pdf",
    buffer: pdf,
  });
  await page.getByRole("button", { name: /Create Markdown/ }).click();
  await expect(page.getByText("Markdown created", { exact: true })).toBeVisible(
    { timeout: RESULT_TIMEOUT },
  );
  const download = page.waitForEvent("download", { timeout: RESULT_TIMEOUT });
  await page.getByRole("button", { name: /download md/i }).click();
  return (await readFile(await (await download).path())).toString("utf8");
}

test.beforeEach(async ({ page }) => {
  await denyConsent(page);
});

test("PDF to Markdown writes **bold**, *italic* and a bold heading into the downloaded .md", async ({
  page,
}) => {
  const md = await downloadMarkdown(page, await termsPdf(true));
  expect(md).toContain(
    "The payment is due **within thirty days** of the invoice date",
  );
  expect(md).toContain("to the *registered address* on file");
  expect(md).toMatch(/^## Late Payment$/m);
});

test("CONTROL: the same PDF in regular type only comes out with no markup", async ({
  page,
}) => {
  const md = await downloadMarkdown(page, await termsPdf(false));
  expect(md).not.toContain("**");
  expect(md).not.toMatch(/^## Late Payment$/m);
  expect(md).toContain("The payment is due within thirty days");
});
