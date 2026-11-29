import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import {
  PDFArray,
  PDFDocument,
  PDFName,
  PDFString,
  StandardFonts,
  degrees,
} from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";
import { pdfPageTexts } from "./client-proof/artifacts";

/**
 * Audit redact-pdf#6 through the served page: page 2 of three is covered
 * with Whole pages, "Flatten only pages with boxes" is ticked, and the
 * DOWNLOAD is read with pdf.js — pages 1 and 3 keep their text, page 2 has
 * none.
 */

const WAIT_MS = 30_000;

async function threePages(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const n of [1, 2, 3]) {
    doc.addPage([595, 842]).drawText(`Clause ${n} stays searchable`, {
      x: 56,
      y: 760,
      size: 12,
      font,
    });
  }
  return Buffer.from(await doc.save());
}

test("redact: only the boxed page is flattened; the others keep their text", async ({
  page,
}) => {
  await page.goto("/tools/redact-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "contract.pdf",
    mimeType: "application/pdf",
    buffer: await threePages(),
  });
  await page.getByLabel("Whole pages").fill("2");
  await page.getByRole("button", { name: "Add whole pages" }).click();
  await page
    .getByRole("checkbox", { name: /Flatten only pages with boxes/ })
    .check();
  await page.getByRole("button", { name: /^redact pdf$/i }).click();
  await expect(page.getByText(/\(1 of 3 pages\)/)).toBeVisible({
    timeout: WAIT_MS,
  });
  const saved = page.waitForEvent("download", { timeout: WAIT_MS });
  await page
    .getByRole("button", { name: /download redacted pdf/i })
    .click({ timeout: WAIT_MS });
  const download = await saved;
  const texts = await pdfPageTexts(readFileSync((await download.path())!));
  expect(texts).toHaveLength(3);
  expect(texts[0]).toContain("Clause 1 stays searchable");
  expect(texts[1]!.trim()).toBe("");
  expect(texts[2]).toContain("Clause 3 stays searchable");
});

/*
 * Review finding 3 (2026-11-29), through the page: on a filled form, the
 * answers typed on the pages WITHOUT a box were wiped (/Annots and /AcroForm
 * dropped whole). They are now drawn into those pages, a turned page too.
 * What can't be drawn in (here a sticky note with no look) is named.
 */
test("redact: answers typed on the pages without a box are still on them", async ({
  page,
}) => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const n of [1, 2, 3]) {
    doc.addPage([595, 842]).drawText(`Clause ${n} stays searchable`, {
      x: 56,
      y: 760,
      size: 12,
      font,
    });
  }
  doc.getPage(2).setRotation(degrees(90));
  const form = doc.getForm();
  for (const n of [1, 2, 3]) {
    const field = form.createTextField(`answer${n}`);
    field.addToPage(doc.getPage(n - 1), {
      x: 56,
      y: 600,
      width: 300,
      height: 24,
    });
    field.setText(`Visible answer ${n}`);
  }
  // A sticky note with no look on page 2: it can't be drawn in, so it is
  // removed, and the result names it (verifier finding, 2026-11-29).
  const two = doc.getPage(1);
  two.node.set(
    PDFName.of("Annots"),
    doc.context.obj([
      ...(two.node.lookup(PDFName.of("Annots"), PDFArray)?.asArray() ?? []),
      doc.context.register(
        doc.context.obj({
          Type: "Annot",
          Subtype: "Text",
          Rect: [400, 500, 420, 520],
          Contents: PDFString.of("A note"),
        }),
      ),
    ]),
  );
  await page.goto("/tools/redact-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "form.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await doc.save()),
  });
  await page.getByLabel("Whole pages").fill("1");
  await page.getByRole("button", { name: "Add whole pages" }).click();
  await page
    .getByRole("checkbox", { name: /Flatten only pages with boxes/ })
    .check();
  await page.getByRole("button", { name: /^redact pdf$/i }).click();
  await expect(page.getByText(/\(1 of 3 pages\)/)).toBeVisible({
    timeout: WAIT_MS,
  });
  await expect(
    page.getByText(
      "Removed from the pages without a box, because it couldn't be drawn into the page: a sticky note on page 2.",
    ),
  ).toBeVisible({ timeout: WAIT_MS });
  const saved = page.waitForEvent("download", { timeout: WAIT_MS });
  await page
    .getByRole("button", { name: /download redacted pdf/i })
    .click({ timeout: WAIT_MS });
  const bytes = readFileSync((await (await saved).path())!);
  const texts = await pdfPageTexts(bytes);
  expect(texts[0]!.trim()).toBe("");
  expect(texts[1]).toContain("Visible answer 2");
  expect(texts[2]).toContain("Visible answer 3");
  const out = await PDFDocument.load(bytes);
  expect(out.getPage(2).getRotation().angle).toBe(90);
  expect(out.getForm().getFields()).toEqual([]);
});
