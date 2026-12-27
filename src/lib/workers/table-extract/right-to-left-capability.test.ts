// @vitest-environment node
// @native-canvas
/**
 * The start-up proofs `tablesRightToLeft` and `excelRightToLeft` (2026-12-27)
 * and their controls. Poppler is not here: its two answers are made from the
 * signs as the probe's page draws them (`@/tests/drawn-right-to-left`), and go through
 * the worker's own readers. The image's poppler answers in the daemon's
 * start-up proof and in `scripts/worker-docx-tables-proof.ts`.
 */
import { describe, expect, it } from "vitest";
import { drawnAnswers } from "@/tests/drawn-right-to-left";
import { recordedPoppler } from "@/tests/left-to-right-table-pins";
import { buildWorkbook } from "../ooxml/workbook-write";
import {
  DOCX_RIGHT_TO_LEFT_PROBE,
  docxRightToLeftProbePdf,
} from "../pdf-office-export/right-to-left-probe";
import {
  nativePdfOfficeExportDeps,
  nativeTableExtractDeps,
} from "../pdf-text/native";
import { parseBboxLayout } from "../pdf-text/parse";
import {
  provesExcelRightToLeft,
  provesTablesRightToLeft,
  rightToLeftSheetProblem,
} from "./right-to-left-capability";

const TIMEOUT_MS = 30_000;
const answers = async () => drawnAnswers(await docxRightToLeftProbePdf());
const tesseractPages = async () => new Set<number>();
const LINES = DOCX_RIGHT_TO_LEFT_PROBE.rows.map((row) => [...row]);

describe("provesTablesRightToLeft", () => {
  it(
    "is true for this tree's reader, false for one that gives the page as drawn",
    async () => {
      const both = await answers();
      const deps = nativeTableExtractDeps({}, recordedPoppler(both).seams);
      expect(await provesTablesRightToLeft({ ...deps, tesseractPages })).toBe(
        true,
      );
      expect(
        await provesTablesRightToLeft({
          tesseractPages,
          extractLayout: async () => parseBboxLayout(both.bbox),
        }),
      ).toBe(false);
      expect(await provesTablesRightToLeft({})).toBe(false);
    },
    TIMEOUT_MS,
  );
});

describe("provesExcelRightToLeft", () => {
  it(
    "is true for this tree's reader, false for one without its own reader of such pages",
    async () => {
      const both = await answers();
      const deps = nativePdfOfficeExportDeps({}, recordedPoppler(both).seams);
      expect(await provesExcelRightToLeft(deps)).toBe(true);
      expect(
        await provesExcelRightToLeft({ ...deps, extractSheets: undefined }),
      ).toBe(false);
      expect(await provesExcelRightToLeft({})).toBe(false);
    },
    TIMEOUT_MS,
  );
});

describe("rightToLeftSheetProblem", () => {
  const { sentence } = DOCX_RIGHT_TO_LEFT_PROBE;
  const problem = async (rows: string[][], rightToLeft = true, whole = true) =>
    rightToLeftSheetProblem(
      await buildWorkbook([{ name: "s", rows, rightToLeft }]),
      whole,
    );
  it("finds nothing wrong with the page as it reads", async () => {
    expect(await problem([[sentence], ...LINES])).toBeNull();
    expect(await problem(LINES, true, false)).toBeNull();
  });
  it.each<[string, string, string[][], boolean]>([
    ["a sheet that opens from the left", "side", [[sentence], ...LINES], false],
    [
      "the last column first",
      "cells",
      [[sentence], ...LINES.map((row) => [...row].reverse())],
      true,
    ],
    [
      "signs of direction around an amount, which is then no number",
      "cells",
      [
        [sentence],
        ...LINES.map(([name, amount]) => [name!, `\u202b${amount}\u202c`]),
      ],
      true,
    ],
    ["another sentence", "text", [[`${sentence} 1`], ...LINES], true],
  ])("NEGATIVE: %s", async (_, why, rows, rightToLeft) => {
    expect(await problem(rows, rightToLeft)).toBe(why);
  });
});
