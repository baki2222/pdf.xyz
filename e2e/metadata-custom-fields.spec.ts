import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFString,
} from "pdf-lib";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Audit wave 2, edit-pdf-metadata#4, through the SERVED page and read from
 * the downloaded PDF with pdf-lib: a file's /Company and /SourceModified are
 * listed under Other fields; Company is edited, SourceModified removed and a
 * Department added; the saved Info dictionary holds exactly those custom
 * keys beside the standard ones it had.
 */

const RESULT_TIMEOUT = 30_000;
const UI_TIMEOUT = 15_000;
const STANDARD = new Set([
  "Title",
  "Author",
  "Subject",
  "Keywords",
  "Creator",
  "Producer",
  "CreationDate",
  "ModDate",
]);

async function companyPdf(): Promise<Buffer> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage([200, 200]);
  doc.setTitle("Quarterly report");
  const info = doc.context.lookup(doc.context.trailerInfo.Info) as PDFDict;
  info.set(PDFName.of("Company"), PDFString.of("Acme Ltd"));
  info.set(PDFName.of("SourceModified"), PDFHexString.fromText("D:20240101"));
  return Buffer.from(await doc.save());
}

async function infoOf(bytes: Buffer): Promise<Map<string, string>> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const info = doc.context.lookup(doc.context.trailerInfo.Info) as PDFDict;
  const out = new Map<string, string>();
  for (const [key, value] of info.entries())
    out.set(
      key.decodeText(),
      value instanceof PDFString || value instanceof PDFHexString
        ? value.decodeText()
        : value.toString(),
    );
  return out;
}

test("Edit PDF Metadata lists, edits, removes and adds custom fields in the saved PDF", async ({
  page,
}) => {
  await page.goto("/tools/edit-pdf-metadata");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "report.pdf",
    mimeType: "application/pdf",
    buffer: await companyPdf(),
  });
  const name1 = page.getByLabel("Field 1 name");
  await expect(name1).toHaveValue("Company", { timeout: UI_TIMEOUT });
  await expect(page.getByLabel("Field 1 value")).toHaveValue("Acme Ltd", {
    timeout: UI_TIMEOUT,
  });
  await expect(page.getByLabel("Field 2 name")).toHaveValue("SourceModified", {
    timeout: UI_TIMEOUT,
  });

  await page.getByLabel("Field 1 value").fill("Beta Inc");
  await page
    .getByRole("button", { name: "Remove field SourceModified" })
    .click();
  await page.getByRole("button", { name: "Add a field" }).click();
  await page.getByLabel("Field 2 name").fill("Department");
  await page.getByLabel("Field 2 value").fill("Legal");

  await page.getByRole("button", { name: "Save metadata" }).click();
  await expect(page.getByText("Metadata saved", { exact: true })).toBeVisible({
    timeout: RESULT_TIMEOUT,
  });
  const download = page.waitForEvent("download", { timeout: RESULT_TIMEOUT });
  await page.getByRole("button", { name: /^download pdf$/i }).click();
  const info = await infoOf(await readFile(await (await download).path()));
  expect([...info.keys()].filter((k) => !STANDARD.has(k))).toEqual([
    "Company",
    "Department",
  ]);
  expect(info.get("Company")).toBe("Beta Inc");
  expect(info.get("Department")).toBe("Legal");
  expect(info.get("Title")).toBe("Quarterly report");
});

/**
 * Review of lane w4: a file that already held a field whose name the editor
 * would refuse for a NEW field (/Société, as pdf-lib writes it) could not
 * have even its Title changed, because the editor sends every field it read.
 * Fields read from the file now pass through as they are.
 */
test("Edit PDF Metadata saves a Title change on a file whose own field names it would not accept as new ones", async ({
  page,
}) => {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage([200, 200]);
  doc.setTitle("Old title");
  const docInfo = doc.context.lookup(doc.context.trailerInfo.Info) as PDFDict;
  docInfo.set(PDFName.of("Société"), PDFString.of("Acme SA"));
  docInfo.set(PDFName.of("Rev(2)"), PDFString.of("b"));
  await page.goto("/tools/edit-pdf-metadata");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "societe.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await doc.save()),
  });
  await expect(page.getByLabel("Field 1 name")).toHaveValue("Société", {
    timeout: UI_TIMEOUT,
  });
  await page.getByLabel("Title", { exact: true }).fill("New title");
  await page.getByRole("button", { name: "Save metadata" }).click();
  await expect(page.getByText("Metadata saved", { exact: true })).toBeVisible({
    timeout: RESULT_TIMEOUT,
  });
  const download = page.waitForEvent("download", { timeout: RESULT_TIMEOUT });
  await page.getByRole("button", { name: /^download pdf$/i }).click();
  const info = await infoOf(await readFile(await (await download).path()));
  expect(info.get("Title")).toBe("New title");
  expect(info.get("Société")).toBe("Acme SA");
  expect(info.get("Rev(2)")).toBe("b");
});

/**
 * Verify of lane w4: changing the VALUE of a field the file already held,
 * when its name has a bracket (/Rev(2)), was refused with an error about a
 * name the user never typed. Read from the downloaded PDF.
 */
test("Edit PDF Metadata saves a new value for a field whose own name it would not accept as a new one", async ({
  page,
}) => {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage([200, 200]);
  doc.setTitle("Old title");
  const docInfo = doc.context.lookup(doc.context.trailerInfo.Info) as PDFDict;
  docInfo.set(PDFName.of("Rev(2)"), PDFString.of("b"));
  await page.goto("/tools/edit-pdf-metadata");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles({
    name: "rev.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from(await doc.save()),
  });
  await expect(page.getByLabel("Field 1 name")).toHaveValue("Rev(2)", {
    timeout: UI_TIMEOUT,
  });
  await page.getByLabel("Field 1 value").fill("c");
  await page.getByRole("button", { name: "Save metadata" }).click();
  await expect(page.getByText("Metadata saved", { exact: true })).toBeVisible({
    timeout: RESULT_TIMEOUT,
  });
  const download = page.waitForEvent("download", { timeout: RESULT_TIMEOUT });
  await page.getByRole("button", { name: /^download pdf$/i }).click();
  const info = await infoOf(await readFile(await (await download).path()));
  expect(info.get("Rev(2)")).toBe("c");
  expect(info.get("Title")).toBe("Old title");
});
