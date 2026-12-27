import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  PDFDocument,
  PDFName,
  PDFString,
  StandardFonts,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";
import { denyConsent } from "./markdown-preview-fixture";
import { chromeFont, ownUnitPdf } from "../src/tests/own-unit-pdfs";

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

test("a bold that Chrome made itself, and one only the font's own entry states, stay bold", async ({
  page,
}) => {
  const printed = await downloadMarkdown(
    page,
    await readFile("src/tests/fixtures/paragraphs/chrome-report.pdf"),
  );
  expect(printed).toContain("apart from **one rafter near the chimney**,");
  const font = (name: string, weight: number) =>
    chromeFont({ says: { name, weight } });
  const plain = font("BAAAAA+Sample", 400);
  const stated = await downloadMarkdown(
    page,
    Buffer.from(
      await ownUnitPdf([
        { text: "Hamburg and", font: plain, size: 12, x: 60, y: 700 },
        {
          text: "Bremen",
          font: font("AAAAAA+Sample", 700),
          size: 12,
          x: 130,
          y: 700,
        },
        { text: "are open today", font: plain, size: 12, x: 180, y: 700 },
      ]),
    ),
  );
  expect(stated).toContain("Hamburg and **Bremen** are open today");
});

/**
 * Review of lane w4: a bold label over a short value ("Total due" over an
 * amount) became a heading, and a link whose words held a bold word lost
 * its address. Read from the downloaded .md.
 */
async function invoicePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([612, 792]);
  let y = 720;
  runs(page, y, [
    [
      "Thank you for your order. The goods listed below were sent today",
      regular,
    ],
  ]);
  y -= PITCH;
  runs(page, y, [
    ["by courier to the address given when you ordered.", regular],
  ]);
  y -= PITCH * 2.2;
  runs(page, y, [["Total due", bold]]);
  y -= PITCH * 2.2;
  runs(page, y, [["$1,250.00", regular]]);
  y -= PITCH * 2.2;
  const before = "Please read ";
  const anchor = ["the ", "Terms", " page"];
  runs(page, y, [
    [before, regular],
    [anchor[0]!, regular],
    [anchor[1]!, bold],
    [anchor[2]!, regular],
    [" before you sign.", regular],
  ]);
  const x1 = 72 + regular.widthOfTextAtSize(before, SIZE);
  const x2 =
    x1 +
    regular.widthOfTextAtSize(anchor[0]!, SIZE) +
    bold.widthOfTextAtSize(anchor[1]!, SIZE) +
    regular.widthOfTextAtSize(anchor[2]!, SIZE);
  const link = doc.context.register(
    doc.context.obj({
      Type: "Annot",
      Subtype: "Link",
      Rect: [x1, y - 3, x2, y + SIZE],
      Border: [0, 0, 0],
      A: {
        Type: "Action",
        S: "URI",
        URI: PDFString.of("https://example.com/terms"),
      },
    }),
  );
  page.node.set(PDFName.of("Annots"), doc.context.obj([link]));
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

test("a bold label is not a heading, and a link over a bold word keeps its address", async ({
  page,
}) => {
  const md = await downloadMarkdown(page, await invoicePdf());
  expect(md).not.toMatch(/^#+ Total due$/m);
  expect(md).toContain("**Total due**");
  expect(md).toContain(
    "Please read [the **Terms** page](https://example.com/terms) before you sign.",
  );
});

/**
 * Verify of lane w4, the mirror case: a bold run that starts BEFORE a link
 * was closed after the space in front of it (`**Please read **[`), which no
 * Markdown reader treats as emphasis. One wholly bold line with a link over
 * its middle words, read from the downloaded .md.
 */
async function boldLinePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([612, 792]);
  let y = 720;
  runs(page, y, [
    [
      "Thank you for your order. The goods listed below were sent today",
      regular,
    ],
  ]);
  y -= PITCH;
  runs(page, y, [
    ["by courier to the address given when you ordered.", regular],
  ]);
  y -= PITCH * 2.2;
  const before = "Please read ";
  const anchor = "the Terms page";
  runs(page, y, [[`${before}${anchor} before you sign.`, bold]]);
  const x1 = 72 + bold.widthOfTextAtSize(before, SIZE);
  const x2 = x1 + bold.widthOfTextAtSize(anchor, SIZE);
  const link = doc.context.register(
    doc.context.obj({
      Type: "Annot",
      Subtype: "Link",
      Rect: [x1, y - 3, x2, y + SIZE],
      Border: [0, 0, 0],
      A: {
        Type: "Action",
        S: "URI",
        URI: PDFString.of("https://example.com/terms"),
      },
    }),
  );
  page.node.set(PDFName.of("Annots"), doc.context.obj([link]));
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

test("a bold line with a link in it keeps every ** against a word", async ({
  page,
}) => {
  const md = await downloadMarkdown(page, await boldLinePdf());
  expect(md).toContain(
    "**Please read** [**the Terms page**](https://example.com/terms) **before you sign.**",
  );
  expect(md).not.toContain("read **[");
});
