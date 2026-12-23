import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";

/**
 * PDF to HTML and PDF to EPUB say beside the file what is not in it: letters
 * the PDF does not name, and the answers of a filled form. On a 375 px phone,
 * where the boxes have the least room.
 */
test.use({ viewport: { width: 375, height: 812 } });

async function filledForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 400]);
  page.drawText("Name", { x: 40, y: 300, size: 12, font });
  const name = doc.getForm().createTextField("name");
  name.setText("Mary Whitcombe");
  name.addToPage(page, { x: 100, y: 294, width: 200, height: 20 });
  return doc.save();
}

for (const { slug, run, ready } of [
  { slug: "pdf-to-html", run: "Convert to HTML", ready: "HTML file ready" },
  { slug: "pdf-to-epub", run: "Convert to EPUB", ready: "EPUB ready" },
])
  test(`${slug} says what is missing from the file`, async ({ page }) => {
    const convert = async (bytes: Uint8Array) => {
      await page.goto(`/tools/${slug}`);
      const input = fileInput(page);
      await waitForHydration(input);
      await input.setInputFiles({
        name: "a.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from(bytes),
      });
      await page.getByRole("button", { name: run }).click();
      await expect(page.getByRole("heading", { name: ready })).toBeVisible({
        timeout: 60_000,
      });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(375);
    };
    const letters = page.getByText(
      /^Some letters could not be read: 17 marks have no letter stored/,
    );
    const answers = page.getByText(/^1 answer filled in on this form is not/);

    await convert(
      readFileSync("src/tests/fixtures/bangla-text/chromium-noto-bengali.pdf"),
    );
    await expect(letters).toBeVisible();
    await expect(answers).toHaveCount(0);

    await convert(await filledForm());
    await expect(answers).toBeVisible();
    await expect(letters).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Open Flatten PDF" }),
    ).toHaveAttribute("href", "/tools/flatten-pdf");
  });
