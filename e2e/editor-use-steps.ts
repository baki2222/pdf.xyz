import { expect, type Page } from "@playwright/test";
import {
  rgb,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFString,
  StandardFonts,
} from "pdf-lib";
import { downloadBytesOf, pdfPageTexts } from "./client-proof/artifacts";
import { fileInput, waitForHydration } from "./helpers";

/** What the two `editor-by-use` specs share: a contract, and the presses. */

export const PAGE_W = 595;
export const PAGE_H = 842;
export const OLD_NAME = "Harbour Lane Ltd";
export const LONG_NAME = "Harbour Lane International Holdings Ltd";

export async function contract(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const page = doc.addPage([PAGE_W, PAGE_H]);
  let x = 72;
  for (const [text, font] of [
    ["The tenant", plain],
    [OLD_NAME, bold],
    ["shall pay the rent.", plain],
  ] as const) {
    page.drawText(text, { x, y: 740, size: 12, font });
    x += font.widthOfTextAtSize(text, 12) + 3.4;
  }
  page.drawText("The second line of the contract.", {
    x: 72,
    y: 710,
    size: 12,
    font: plain,
  });
  // White words in a dark band, as the head of a table has them.
  page.drawRectangle({
    x: 66,
    y: 532,
    width: 460,
    height: 26,
    color: rgb(0.1, 0.2, 0.5),
  });
  x = 72;
  for (const [text, font] of [
    ["Report for", plain],
    ["Acme", bold],
    ["third quarter", plain],
  ] as const) {
    page.drawText(text, { x, y: 540, size: 12, font, color: rgb(1, 1, 1) });
    x += font.widthOfTextAtSize(text, 12) + 3.4;
  }
  const field = doc.getForm().createTextField("name");
  field.setText("WWWWWW");
  field.addToPage(page, {
    x: 72,
    y: 600,
    width: 200,
    height: 24,
    borderWidth: 0,
  });
  return Buffer.from(await doc.save());
}

export async function openContract(page: Page, slug: string) {
  await page.goto(`/tools/${slug}`);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "contract.pdf",
    mimeType: "application/pdf",
    buffer: await contract(),
  });
  await expect(
    page.locator('[data-editor-page="0"] [data-page-raster] canvas'),
  ).toBeAttached({ timeout: 20_000 });
}

export const tool = (page: Page, name: string) =>
  page
    .locator("[data-wysiwyg-editor]")
    .getByRole("button", { name, exact: true });

/** Screen coordinates of a point of the page (from its top left, points). */
export async function at(page: Page, x: number, y: number) {
  // Its page view just under the site's header: a point off the screen, or
  // under the docked tools of a phone, cannot be pressed.
  await page.locator("[data-editor-viewport]").evaluate((el) =>
    window.scrollTo({
      top: el.getBoundingClientRect().top + window.scrollY - 80,
      behavior: "instant",
    }),
  );
  const box = (await page.locator('[data-editor-page="0"]').boundingBox())!;
  const scale = box.width / PAGE_W;
  return { x: box.x + x * scale, y: box.y + y * scale };
}

export const applyButton = (page: Page) =>
  page.getByRole("button", { name: /apply & download/i });

/**
 * Type into the box that is open, then press Apply the way a hand does: down,
 * and up at the same place, where the button may no longer be.
 */
export async function applyWhileTyping(
  page: Page,
  press: (x: number, y: number) => Promise<void>,
) {
  await expect(page.locator("textarea[data-text-editor]")).toBeFocused();
  await page.keyboard.type("Paid today");
  const apply = applyButton(page);
  await apply.scrollIntoViewIfNeeded();
  await expect(apply).not.toHaveAttribute("aria-disabled", "true");
  const box = (await apply.boundingBox())!;
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 20_000 }),
    press(box.x + box.width / 2, box.y + box.height / 2),
  ]);
  return wordsIn(await downloadBytesOf(download));
}

/** The words of the first page, and of the comments on it. */
async function wordsIn(file: Buffer): Promise<string> {
  const doc = await PDFDocument.load(file);
  const annots = doc.getPage(0).node.Annots();
  const said = (annots?.asArray() ?? []).map((ref) => {
    const text = doc.context
      .lookup(ref, PDFDict)
      .lookup(PDFName.of("Contents"));
    return text instanceof PDFString || text instanceof PDFHexString
      ? text.decodeText()
      : "";
  });
  return [(await pdfPageTexts(file))[0], ...said].join(" ");
}
