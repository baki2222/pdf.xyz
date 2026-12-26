// @vitest-environment node
// @native-canvas
/**
 * The same file through the engine here and through the engine in its own
 * process gives the same answer: every part of the file, every count, and
 * every refusal word for word.
 *
 * Word and Extract Tables need poppler's `-bbox-layout`, so where only
 * another pdftotext is found their cases are skipped, and say so. All four
 * run in the worker image (`pnpm worker:isolation-proof`).
 */
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { plainChild, removePlainChildren } from "@/tests/isolate/plain";
import {
  findPopplerPdfToText,
  quarterlyTablePdf,
  rc4EncryptedPdf,
  twoColumnReportPdf,
} from "@/tests/pdf-office-fixtures";
import {
  runPdfOfficeExport,
  type PdfOfficeExportTool,
} from "../pdf-office-export/engine";
import { pdfOfficeExportDeps } from "../pdf-office-export/native";
import { runTableExtract } from "../table-extract/engine";
import { tableExtractDeps } from "../table-extract/native";
import { statementProofPdf } from "../table-extract/statement-proof";
import { isolatedPdfOfficeExportDeps, isolatedTableExtractDeps } from "./deps";
import { ISOLATED_ENTRY, startIsolation, stopIsolation } from "./runner";
import { comparable } from "./same-answers";

const POPPLER = findPopplerPdfToText();
const env = {
  ...process.env,
  ...(POPPLER ? { PDFXYZ_PDF_TEXT_BIN: POPPLER } : {}),
};

// On the plain JavaScript file, as in the image.
afterAll(removePlainChildren);
beforeAll(async () => {
  const entry = plainChild(ISOLATED_ENTRY);
  expect(await startIsolation({ keepSpare: true, entry })).toBe(true);
}, 60_000);
afterAll(() => stopIsolation());

async function bothOffice(tool: PdfOfficeExportTool, bytes: Uint8Array) {
  const plain = pdfOfficeExportDeps(env);
  const isolated = isolatedPdfOfficeExportDeps(env);
  return [
    await comparable(await runPdfOfficeExport(tool, bytes, plain)),
    await comparable(await isolated.isolated!(tool, bytes, isolated)),
  ];
}

const FILES: Record<string, () => Promise<Uint8Array>> = {
  "a table": quarterlyTablePdf,
  "a report in columns": twoColumnReportPdf,
  "a page with no text": async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    return doc.save();
  },
  "a file that needs a password": async () =>
    rc4EncryptedPdf({
      userPassword: "SENTINEL-PW",
      ownerPassword: "SENTINEL-OWNER",
    }),
  "a file that is not a PDF": async () =>
    new TextEncoder().encode("%PDF-1.7 and nothing more"),
};

describe.runIf(POPPLER)("the same answer in a process of its own", () => {
  for (const [name, make] of Object.entries(FILES))
    it.each([
      "pdf-to-word",
      "pdf-to-excel",
      "pdf-to-powerpoint",
      "extract-tables",
    ])(
      `%s of ${name}`,
      async (tool) => {
        const bytes = await make();
        if (tool === "extract-tables") {
          const isolated = isolatedTableExtractDeps(env);
          expect(
            await comparable(await isolated.isolated!(bytes, isolated)),
          ).toEqual(
            await comparable(
              await runTableExtract(bytes, tableExtractDeps(env)),
            ),
          );
          return;
        }
        const [here, there] = await bothOffice(
          tool as PdfOfficeExportTool,
          bytes,
        );
        expect(there).toEqual(here);
      },
      60_000,
    );
});

describe.skipIf(!POPPLER)("Extract Tables' settings reach the child", () => {
  // With a setting dropped on the way, both sides still make a ZIP: the
  // control is that the two settings and none give three different files.
  it("combine and bank statement, each on the same page", async () => {
    const bytes = await statementProofPdf();
    const isolated = isolatedTableExtractDeps(env);
    const seen = new Set<string>();
    for (const options of [{}, { combine: true }, { statement: true }]) {
      const there = await comparable(
        await isolated.isolated!(bytes, isolated, undefined, options),
      );
      expect(there).toEqual(
        await comparable(
          await runTableExtract(
            bytes,
            tableExtractDeps(env),
            undefined,
            options,
          ),
        ),
      );
      seen.add(JSON.stringify(there));
    }
    expect(seen.size).toBe(3);
  }, 60_000);
});

describe("the limit on the upload's size is asked before a child is started", () => {
  it("with the engine's own sentence", async () => {
    const small = {
      ...process.env,
      PDFXYZ_PDF_TEXT_MAX_INPUT_BYTES: "1000000",
    };
    const bytes = new Uint8Array(1_000_001);
    const office = isolatedPdfOfficeExportDeps(small);
    const tables = isolatedTableExtractDeps(small);
    expect(await office.isolated!("pdf-to-excel", bytes, office)).toEqual(
      await runPdfOfficeExport("pdf-to-excel", bytes, {
        extract: async () => Promise.reject(new Error("never read")),
        limits: { maxInputBytes: 1_000_000 },
      }),
    );
    expect(await tables.isolated!(bytes, tables)).toMatchObject({
      kind: "too_large",
      limitBytes: 1_000_000,
    });
  });
});
