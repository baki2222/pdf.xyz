import { test, expect } from "@playwright/test";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
  type PDFObject,
} from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Audit redact-pdf#3 through the served page: an ID number typed into a form
 * field and written in a comment is FOUND by Find, each listed with where it
 * is, and after "Redact PDF" (Flatten every page, the default) the number is
 * in no string and no stream of the DOWNLOADED file. The same scan finds it
 * in the input first.
 */

const ID = "4729-1138";
const WAIT_MS = 30_000;

async function filledPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText("Applicant details", { x: 56, y: 760, size: 14, font });
  const field = doc.getForm().createTextField("applicant.id");
  field.setText(`ID ${ID}`);
  field.addToPage(page, { x: 150, y: 600, width: 220, height: 22 });
  page.node.set(
    PDFName.of("Annots"),
    doc.context.obj([
      ...(page.node.lookup(PDFName.of("Annots"), PDFArray)?.asArray() ?? []),
      doc.context.register(
        doc.context.obj({
          Type: "Annot",
          Subtype: "Text",
          Rect: [400, 500, 420, 520],
          Contents: PDFString.of(`Call about ${ID}`),
        }),
      ),
    ]),
  );
  return Buffer.from(await doc.save());
}

async function occurrences(bytes: Buffer, needle: string): Promise<number> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  let hits = 0;
  const seen = new Set<PDFObject>();
  const walk = (o: PDFObject | undefined): void => {
    if (!o || seen.has(o)) return;
    seen.add(o);
    if (o instanceof PDFString || o instanceof PDFHexString) {
      if (o.decodeText().includes(needle)) hits++;
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) walk(v);
    } else if (o instanceof PDFArray) {
      for (const v of o.asArray()) walk(v);
    } else if (o instanceof PDFRawStream) {
      walk(o.dict);
      let data: Uint8Array;
      try {
        data = decodePDFRawStream(o).decode();
      } catch {
        data = o.contents;
      }
      if (Buffer.from(data).toString("latin1").includes(needle)) hits++;
    }
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) walk(obj);
  return hits;
}

test("redact: Find lists an ID in a form field and a comment, and the download holds it nowhere", async ({
  page,
}) => {
  const input = await filledPdf();
  expect(await occurrences(input, ID)).toBeGreaterThanOrEqual(2);
  await page.goto("/tools/redact-pdf");
  const picker = fileInput(page);
  await waitForHydration(picker);
  await picker.setInputFiles({
    name: "form.pdf",
    mimeType: "application/pdf",
    buffer: input,
  });
  await page.getByLabel(/search the text/i).fill(ID);
  await page.getByRole("button", { name: /^find$/i }).click();
  await expect(page.getByText(/2 of 2 will be redacted/i)).toBeVisible({
    timeout: WAIT_MS,
  });
  await expect(page.getByText("in the form field “applicant.id”")).toBeVisible({
    timeout: WAIT_MS,
  });
  await expect(page.getByText("in a comment")).toBeVisible({
    timeout: WAIT_MS,
  });
  await page.getByRole("button", { name: /^redact pdf$/i }).click();
  const saved = page.waitForEvent("download", { timeout: WAIT_MS });
  await page
    .getByRole("button", { name: /download redacted pdf/i })
    .click({ timeout: WAIT_MS });
  const download = await saved;
  const { readFileSync } = await import("node:fs");
  const out = readFileSync((await download.path())!);
  expect(await occurrences(out, ID)).toBe(0);
});
