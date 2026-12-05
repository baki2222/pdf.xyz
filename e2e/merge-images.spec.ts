import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import {
  PDFDocument,
  PDFName,
  PDFDict,
  PDFRawStream,
  PDFNumber,
} from "pdf-lib";
import { BLUE, bmpOf } from "../src/tests/image-format-fixtures";
import { fileInput, waitForHydration, writeTempPdf } from "./helpers";

/**
 * Merge PDF takes JPG and PNG photos beside PDFs (audit merge-pdf#4), proven
 * on the DOWNLOADED file: a two-page PDF, a PNG and a JPG go in, the JPG is
 * moved to the top, and the merged PDF holds four pages in the list's order —
 * the JPG's page first, holding one image at the JPG's pixel size, then the
 * PDF's two pages, then the PNG's page with one image at the PNG's size. A
 * BMP dropped with them is refused by name.
 */

const UI_TIMEOUT = 30_000;

/** A solid image the browser encodes, at a size no other input has. */
async function encoded(
  page: Page,
  type: "image/png" | "image/jpeg",
  w: number,
  h: number,
): Promise<Buffer> {
  const url = await page.evaluate(
    ([t, width, height]) => {
      const canvas = document.createElement("canvas");
      canvas.width = width as number;
      canvas.height = height as number;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "rgb(200,30,30)";
      ctx.fillRect(0, 0, width as number, height as number);
      return canvas.toDataURL(t as string, 0.9);
    },
    [type, w, h] as const,
  );
  expect(url.startsWith(`data:${type}`)).toBe(true);
  return Buffer.from(url.split(",")[1]!, "base64");
}

/** Each page's image XObjects, as [width, height]. */
function pageImages(doc: PDFDocument): number[][][] {
  return doc.getPages().map((page) => {
    const xobjects = page.node
      .Resources()
      ?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    if (!xobjects) return [];
    return [...xobjects.entries()].flatMap(([, ref]) => {
      const obj = doc.context.lookup(ref);
      if (!(obj instanceof PDFRawStream)) return [];
      if (obj.dict.get(PDFName.of("Subtype"))?.toString() !== "/Image")
        return [];
      const n = (k: string) =>
        (obj.dict.get(PDFName.of(k)) as PDFNumber).asNumber();
      return [[n("Width"), n("Height")]];
    });
  });
}

test("photos join the merge list and become pages in the list's order", async ({
  page,
}) => {
  await page.goto("/tools/merge-pdf");
  const png = await encoded(page, "image/png", 64, 48);
  const jpg = await encoded(page, "image/jpeg", 30, 90);
  const pdf = await writeTempPdf("report.pdf", 2);
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles([
    {
      name: "report.pdf",
      mimeType: "application/pdf",
      buffer: readFileSync(pdf),
    },
    { name: "chart.png", mimeType: "image/png", buffer: png },
    { name: "certificate.jpg", mimeType: "image/jpeg", buffer: jpg },
    { name: "old.bmp", mimeType: "image/bmp", buffer: bmpOf(4, 4, BLUE) },
  ]);

  await expect(
    page.getByText(
      /"old\.bmp" can't be merged — choose PDF, JPG or PNG files\./,
    ),
  ).toBeVisible({ timeout: UI_TIMEOUT });
  for (const name of ["report.pdf", "chart.png", "certificate.jpg"])
    await expect(page.getByText(name, { exact: true })).toBeVisible({
      timeout: UI_TIMEOUT,
    });

  // Move the JPG from the bottom to the top.
  for (let i = 0; i < 2; i++)
    await page.getByRole("button", { name: "Move certificate.jpg up" }).click();
  await expect(
    page.getByRole("listitem", { name: /^certificate\.jpg, file 1 of 3/ }),
  ).toBeVisible({ timeout: UI_TIMEOUT });

  // "Merge 3 files": two of the rows are photos (review of lane w1, finding
  // 5: this pinned "Merge 3 PDFs", counting each photo as a PDF). A list of
  // PDFs alone still reads "Merge 2 PDFs" (e2e/continue-chain.spec.ts).
  const merge = page.getByRole("button", { name: /^merge 3 files$/i });
  await expect(merge).toBeEnabled({ timeout: UI_TIMEOUT });
  await merge.click();
  const button = page.getByRole("button", { name: /download merged pdf/i });
  await expect(button).toBeVisible({ timeout: UI_TIMEOUT });
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    button.click(),
  ]);
  const doc = await PDFDocument.load(readFileSync((await download.path())!));

  expect(doc.getPageCount()).toBe(4);
  expect(pageImages(doc)).toEqual([[[30, 90]], [], [], [[64, 48]]]);
  // The JPG's page is the photo's own shape (Fit to image, no margin).
  const first = doc.getPage(0).getSize();
  expect(first.width / first.height).toBeCloseTo(30 / 90, 2);
});
