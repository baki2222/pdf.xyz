import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import JSZip from "jszip";
import {
  AFRelationship,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  decodePDFRawStream,
} from "pdf-lib";
import { uploadFiles, writeTempPdf } from "./helpers";

/**
 * Delete Pages, read from the DOWNLOADED file.
 *
 * Audit remove-pages#4 (2026-12-06): a range pasted with an en dash ("2–4",
 * as a word processor writes it) was refused as "isn't a valid page or
 * range". Typed into the page box here, it must mark those pages, and the
 * downloaded PDF must be the pages that were left.
 */

const UI_TIMEOUT = 30_000;
const EN_DASH = String.fromCharCode(0x2013);

async function download(page: Page): Promise<Uint8Array> {
  const button = page.getByRole("button", { name: /^download pdf$/i });
  await expect(button).toBeVisible({ timeout: UI_TIMEOUT });
  const [file] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    button.click(),
  ]);
  return readFileSync((await file.path())!);
}

test("a range pasted with an en dash marks those pages for deletion", async ({
  page,
}) => {
  await page.goto("/tools/remove-pages");
  await uploadFiles(page, await writeTempPdf("pasted.pdf", 6));
  const box = page.getByLabel("Select pages by range");
  await expect(box).toBeVisible({ timeout: UI_TIMEOUT });
  await box.fill(`2${EN_DASH}4`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  // The note under the box would say the entry is not valid; instead the
  // run button counts the three pages the range marked.
  const run = page.getByRole("button", { name: /^delete 3 pages$/i });
  await expect(run).toBeEnabled({ timeout: UI_TIMEOUT });
  await run.click();
  const doc = await PDFDocument.load(await download(page));
  expect(doc.getPageCount()).toBe(3);
});

test("a spaced list marks each page it names", async ({ page }) => {
  await page.goto("/tools/remove-pages");
  await uploadFiles(page, await writeTempPdf("spaced.pdf", 6));
  const box = page.getByLabel("Select pages by range");
  await expect(box).toBeVisible({ timeout: UI_TIMEOUT });
  await box.fill("1 3;5");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const run = page.getByRole("button", { name: /^delete 3 pages$/i });
  await expect(run).toBeEnabled({ timeout: UI_TIMEOUT });
  await run.click();
  const doc = await PDFDocument.load(await download(page));
  expect(doc.getPageCount()).toBe(3);
});

/**
 * Audit remove-pages#5 (2026-12-06): deleting pages dropped the PDF's
 * attached files (an e-invoice's XML) and its XMP metadata. Read from the
 * downloaded file's catalog: /Names /EmbeddedFiles holds the same bytes, /AF
 * still names the file, and /Metadata is there.
 */
const INVOICE_XML =
  '<?xml version="1.0"?><rsm:CrossIndustryInvoice>INV-77</rsm:CrossIndustryInvoice>';

async function invoicePdf(): Promise<string> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 4; i += 1) doc.addPage([300 + i, 400]);
  doc.setTitle("Invoice 77");
  await doc.attach(new TextEncoder().encode(INVOICE_XML), "factur-x.xml", {
    mimeType: "text/xml",
    afRelationship: AFRelationship.Alternative,
  });
  doc.catalog.set(
    PDFName.of("Metadata"),
    doc.context.register(
      doc.context.stream(
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"><pdf:Producer>Billing App</pdf:Producer></rdf:Description></rdf:RDF></x:xmpmeta>',
        { Type: "Metadata", Subtype: "XML" },
      ),
    ),
  );
  const dir = mkdtempSync(join(tmpdir(), "pdfxyz-e2e-"));
  const path = join(dir, "invoice.pdf");
  writeFileSync(path, await doc.save());
  return path;
}

/** The attached files (name -> text), /AF names and XMP of a saved PDF. */
async function attachmentsOf(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const tree = doc.catalog
    .lookupMaybe(PDFName.of("Names"), PDFDict)
    ?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const pairs = tree?.lookupMaybe(PDFName.of("Names"), PDFArray);
  const files: Record<string, string> = {};
  for (let i = 0; pairs && i + 1 < pairs.size(); i += 2) {
    const spec = ctx.lookup(pairs.get(i + 1), PDFDict);
    const stream = ctx.lookup(
      spec.lookup(PDFName.of("EF"), PDFDict).get(PDFName.of("F")),
    );
    const key = ctx.lookup(pairs.get(i));
    // pdf-lib writes the name as a hex string; other writers use a literal.
    if (
      stream instanceof PDFRawStream &&
      (key instanceof PDFString || key instanceof PDFHexString)
    ) {
      files[key.decodeText()] = Buffer.from(
        decodePDFRawStream(stream).decode(),
      ).toString();
    }
  }
  const af = doc.catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
  const meta = doc.catalog.lookup(PDFName.of("Metadata"));
  return {
    files,
    af: af?.size() ?? 0,
    xmp:
      meta instanceof PDFRawStream
        ? Buffer.from(decodePDFRawStream(meta).decode()).toString()
        : "",
    producer: doc.getProducer(),
  };
}

test("deleting a page keeps the e-invoice's attached XML and the XMP metadata", async ({
  page,
}) => {
  await page.goto("/tools/remove-pages");
  await uploadFiles(page, await invoicePdf());
  const box = page.getByLabel("Select pages by range");
  await expect(box).toBeVisible({ timeout: UI_TIMEOUT });
  await box.fill("2");
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const run = page.getByRole("button", { name: /^delete 1 page$/i });
  await expect(run).toBeEnabled({ timeout: UI_TIMEOUT });
  await run.click();
  const bytes = await download(page);
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(3);
  const out = await attachmentsOf(bytes);
  expect(out.files).toEqual({ "factur-x.xml": INVOICE_XML });
  expect(out.af).toBe(1);
  expect(out.xmp).toContain(`<pdf:Producer>${out.producer}</pdf:Producer>`);
  expect(out.xmp).not.toContain("Billing App");
});

test("splitting keeps the attached XML in every piece", async ({ page }) => {
  await page.goto("/tools/split-pdf");
  await uploadFiles(page, await invoicePdf());
  const mode = page.getByRole("button", { name: "Each page", exact: true });
  await expect(mode).toBeVisible({ timeout: UI_TIMEOUT });
  await mode.click();
  await page.getByRole("button", { name: /split into 4 files/i }).click();
  const button = page.getByRole("button", { name: /^Download ZIP/ });
  await expect(button).toBeVisible({ timeout: UI_TIMEOUT });
  const [file] = await Promise.all([
    page.waitForEvent("download", { timeout: UI_TIMEOUT }),
    button.click(),
  ]);
  const zip = await JSZip.loadAsync(readFileSync((await file.path())!));
  const names = Object.keys(zip.files);
  expect(names).toHaveLength(4);
  for (const name of names) {
    const out = await attachmentsOf(await zip.files[name]!.async("uint8array"));
    expect(out.files, name).toEqual({ "factur-x.xml": INVOICE_XML });
  }
});
