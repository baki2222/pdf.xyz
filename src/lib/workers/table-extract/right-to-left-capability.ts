/**
 * Do THIS worker image's Extract Tables and PDF to Excel read a page of Arabic
 * in order (2026-12-27, heartbeat keys `tablesRightToLeft` and
 * `excelRightToLeft`)? The page is the one PDF to Word is asked with
 * (`docxRightToLeftProbePdf`): a sentence, and a table of two columns whose
 * first is the rightmost. Each tool runs it as a real job, in the executor's
 * order, on the deps the image's jobs run on, and its workbook is read back.
 *
 * An image before these keys puts the last column first, its words back to
 * front and signs of direction in every cell, so no figure is a number.
 */
import JSZip from "jszip";
import { proveThroughExecutorOrder } from "../capability-chain";
import { readXlsxSheet } from "../ooxml/sheet-read";
import type { ProbeGates } from "../pdf-office-export/capability";
import type { PdfOfficeExportDeps } from "../pdf-office-export/engine";
import {
  DOCX_RIGHT_TO_LEFT_PROBE,
  docxRightToLeftProbePdf,
} from "../pdf-office-export/right-to-left-probe";
import { createProcessorRegistry } from "../processor";
import type { TableExtractDeps } from "./engine";

const { sentence, rows: ROWS } = DOCX_RIGHT_TO_LEFT_PROBE;
/** The probe's table as a workbook holds it: its amounts are numbers. */
const CELLS = ROWS.map((row, r) =>
  row.map((text, c) =>
    r > 0 && c === 1
      ? { type: "number", value: text.replace(",", "") }
      : { type: "text", value: text },
  ),
);

/**
 * Why the first sheet of `xlsx` is NOT the probe's table, or null when it is:
 *   1. "side": it does not open from the right;
 *   2. "cells": the table's rows are not in it, first column first, its
 *      amounts numbers. A sign of direction in a cell makes it another text;
 *   3. "text": with `sentence`, that line is not in it word for word.
 */
export async function rightToLeftSheetProblem(
  xlsx: Uint8Array,
  withSentence: boolean,
): Promise<string | null> {
  const zip = await JSZip.loadAsync(xlsx);
  const xml = await zip.file("xl/worksheets/sheet1.xml")?.async("string");
  if (!/<sheetView\b[^>]{0,200}\brightToLeft="1"/.test(xml ?? ""))
    return "side";
  const { rows } = await readXlsxSheet(xlsx);
  const read = rows.map(({ cells }) =>
    cells.map(({ type, value }) => ({ type, value })),
  );
  const first = read.findIndex((row) => row[0]?.value === ROWS[0][0]);
  const table = first < 0 ? [] : read.slice(first, first + CELLS.length);
  if (JSON.stringify(table) !== JSON.stringify(CELLS)) return "cells";
  return withSentence && !read.some((row) => row[0]?.value === sentence)
    ? "text"
    : null;
}

async function workbookOf(
  tool: "extract-tables" | "pdf-to-excel",
  deps: Parameters<typeof createProcessorRegistry>[0],
  gates: ProbeGates,
): Promise<Uint8Array | null> {
  const artifact = await proveThroughExecutorOrder({
    tool,
    input: {
      bytes: await docxRightToLeftProbePdf(),
      filename: "probe.pdf",
      contentType: "application/pdf",
    },
    registry: createProcessorRegistry(deps),
    ...gates,
  });
  return artifact?.bytes ?? null;
}

/** Heartbeat `excelRightToLeft`. */
export async function provesExcelRightToLeft(
  deps: PdfOfficeExportDeps,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    const xlsx = await workbookOf(
      "pdf-to-excel",
      { pdfOfficeExport: deps },
      gates,
    );
    return !!xlsx && (await rightToLeftSheetProblem(xlsx, true)) === null;
  } catch {
    return false;
  }
}

/** Heartbeat `tablesRightToLeft`. */
export async function provesTablesRightToLeft(
  deps: TableExtractDeps,
  gates: ProbeGates = {},
): Promise<boolean> {
  try {
    const bytes = await workbookOf(
      "extract-tables",
      { tableExtract: deps },
      gates,
    );
    if (!bytes) return false;
    const zip = await JSZip.loadAsync(bytes);
    const xlsx = await zip.file("tables.xlsx")!.async("uint8array");
    return (await rightToLeftSheetProblem(xlsx, false)) === null;
  } catch {
    return false;
  }
}
