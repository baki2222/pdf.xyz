/**
 * What the start-up proof (`./statement-capability`) and the deployment proof
 * (`scripts/worker-prove-tools.ts`) send Bank Statement to Excel, and how both
 * judge the ZIP that comes back (2026-12-26).
 *
 * One page with the four things an image from before the setting does not do:
 * a payment over two printed lines, a decimal comma with the minus after it,
 * a date in figures whose order another date settles, and a running balance to
 * follow. That image ignores `statement` and returns a valid ZIP of
 * `table-1.csv`, so "is it a ZIP" would pass on it; this reads the cells.
 */
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import {
  COMBINED_CSV_NAME,
  STATEMENT_SHEET_NAME,
} from "@/lib/jobs/extract-tables-options";
import type { JobResults } from "@/lib/jobs/results";
import { readWorkbookSheets } from "../ooxml/workbook-read";
import type { Verdict } from "./options-proof";

/** Left edge of each column, or for the last two the right edge. */
const COLUMNS = [50, 140, 400, 520] as const;
const PRINTED: readonly (readonly string[])[] = [
  ["Date", "Details", "Amount", "Balance"],
  ["02.01.2026", "Salary", "2.000,00", "2.000,00"],
  ["03.01.2026", "Rent Mill Lane", "1.234,56-", "765,44"],
  ["", "flat 14"],
  ["16.01.2026", "Refund bookshop", "19,99", "785,43"],
];

/** The transactions sheet's stored cells, written out by hand. */
const STORED: readonly (readonly string[])[] = [
  ["Date", "Details", "Amount", "Balance"],
  ["46024", "Salary", "2000.00", "2000.00"],
  ["46025", "Rent Mill Lane flat 14", "-1234.56", "765.44"],
  ["46038", "Refund bookshop", "19.99", "785.43"],
];

export async function statementProofPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await embedDrawingFont(doc, PRINTED.flat(), "sans");
  const page = doc.addPage([595, 842]);
  PRINTED.forEach((row, r) =>
    row.forEach((text, c) => {
      if (!text) return;
      const width = font.widthOfTextAtSize(text, 10);
      const x = c > 1 ? COLUMNS[c]! - width : COLUMNS[c]!;
      page.drawText(text, { x, y: 740 - 16 * r, size: 10, font });
    }),
  );
  return doc.save();
}

export async function statementVerdict(
  bytes: Uint8Array,
  results: Pick<JobResults, "tables"> | undefined,
): Promise<Verdict> {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files).sort();
  const book = await zip.file("tables.xlsx")?.async("uint8array");
  if (!book || !names.includes(COMBINED_CSV_NAME))
    return { ok: false, detail: `the ZIP holds ${names.join(", ")}` };
  const sheet = (await readWorkbookSheets(book))[0];
  const stored = sheet?.sheet.rows.map((row) => row.cells.map((c) => c.value));
  if (sheet?.name !== STATEMENT_SHEET_NAME)
    return { ok: false, detail: `the first sheet is "${sheet?.name}"` };
  if (JSON.stringify(stored) !== JSON.stringify(STORED))
    return { ok: false, detail: `the sheet holds ${JSON.stringify(stored)}` };
  const found = results?.tables?.statement;
  if (found?.payments !== 3 || found.balanceWrong !== 0)
    return { ok: false, detail: `the record says ${JSON.stringify(found)}` };
  // Two balances follow from the one before; the first has none before it.
  if (found.balanceChecked !== 2)
    return { ok: false, detail: `${found.balanceChecked} balances checked` };
  return {
    ok: true,
    detail: "3 payments, one over two lines, amounts and dates as values",
  };
}
