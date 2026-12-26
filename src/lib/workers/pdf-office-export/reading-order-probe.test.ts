// @native-canvas
/**
 * The start-up proof of `docxReadingOrder` (2026-12-26), and its controls. The
 * stand-in extractor runs here; the image's poppler answers in the daemon's
 * start-up probe and in `scripts/worker-docx-tables-proof.ts`.
 */
import { describe, expect, it } from "vitest";
import { flowStandIn } from "@/tests/poppler-flow-standin";
import type { PdfFlowText } from "../pdf-text/flow";
import { provesDocxReadingOrder } from "./capability";
import { scanPdfPages } from "./page-scan";
import {
  docxReadingOrderProbePdf,
  docxReadingOrderProbeText,
} from "./reading-order-probe";

const TIMEOUT_MS = 30_000;
/** The image's reader, its paragraphs put in another order or form. */
const reading = (edit: (paragraphs: string[][]) => string[][]) => ({
  scanPages: scanPdfPages,
  extractFlow: async (): Promise<PdfFlowText> => ({
    pageCount: docxReadingOrderProbeText().length,
    pages: docxReadingOrderProbeText().map((page, i) => ({
      pageNumber: i + 1,
      paragraphs: edit(page.map((p) => [p])),
    })),
  }),
});

describe("provesDocxReadingOrder", () => {
  it(
    "is true for this tree's reader",
    async () => {
      const deps = { extractFlow: flowStandIn, scanPages: scanPdfPages };
      const flow = await flowStandIn(await docxReadingOrderProbePdf());
      expect(
        flow.pages.map((p) => p.paragraphs.map((cells) => cells.join(" "))),
      ).toEqual(docxReadingOrderProbeText());
      await expect(provesDocxReadingOrder(deps)).resolves.toBe(true);
    },
    TIMEOUT_MS,
  );

  it.each<[string, boolean, (p: string[][]) => string[][]]>([
    ["POSITIVE CONTROL: the text as it stands", true, (p) => p],
    [
      "NEGATIVE: the numbers before the clauses",
      false,
      (p) => {
        const parts = p.map(([t]) => /^(\d\.\d) (.*)$/.exec(t!));
        return [
          ...parts.flatMap((m) => (m ? [[m[1]!]] : [])),
          ...p.map(([t], i) => [parts[i]?.[2] ?? t!]),
        ];
      },
    ],
    [
      "NEGATIVE: the address on one line",
      false,
      (p) =>
        p[0]![0] === "Harbour Office"
          ? [[p.slice(0, 3).join(" ")], ...p.slice(3)]
          : p,
    ],
    [
      "NEGATIVE: the essay a paragraph a line",
      false,
      (p) =>
        p[0]![0] === "Mina Berg"
          ? p.flatMap(([t]) => t!.split(/ (?=and|from|there)/).map((l) => [l]))
          : p,
    ],
    [
      "NEGATIVE: the essay's first four lines on one",
      false,
      (p) =>
        p[0]![0] === "Mina Berg"
          ? [[p.slice(0, 4).join(" ")], ...p.slice(4)]
          : p,
    ],
    [
      "NEGATIVE: the columns in slices",
      false,
      (p) => (p.length === 6 ? [0, 1, 3, 2, 4, 5].map((i) => p[i]!) : p),
    ],
  ])(
    "%s",
    async (_, proven, edit) => {
      await expect(provesDocxReadingOrder(reading(edit))).resolves.toBe(proven);
    },
    TIMEOUT_MS,
  );

  it("NEGATIVE: false without a reader", async () => {
    await expect(
      provesDocxReadingOrder({ scanPages: scanPdfPages }),
    ).resolves.toBe(false);
  });
});
