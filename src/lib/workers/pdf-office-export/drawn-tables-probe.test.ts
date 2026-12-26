// @vitest-environment node
// @native-canvas
/**
 * The start-up proof of `docxDrawnTables` (2026-12-27), and its controls: a
 * worker that reads no lines, one that loses the colours, and one that takes
 * the ruled prose for a table must each be answered `false` for that reason.
 * The stand-in extractor runs here; the image's poppler answers in the
 * daemon's start-up probe and in `scripts/worker-docx-tables-proof.ts`.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { flowStandIn } from "@/tests/poppler-flow-standin";
import type { DrawnLine, PageRules } from "../pdf-text/ruled";
import { provesDocxDrawnTables } from "./capability";
import {
  docxDrawnTablesProbePdf,
  docxDrawnTablesProblem,
} from "./drawn-tables-probe";
import {
  PDF_TO_WORD_TOOL,
  runPdfOfficeExport,
  type PdfOfficeExportDeps,
} from "./engine";
import { scanPdfPages } from "./page-scan";

const DEPS = { extractFlow: flowStandIn, scanPages: scanPdfPages };
const TIMEOUT_MS = 30_000;

/** The image's page reader, with the lines it read changed. */
const readingLines = (
  edit: (rules: PageRules) => PageRules | undefined,
): PdfOfficeExportDeps => ({
  ...DEPS,
  scanPages: async (bytes, options) => {
    const scan = await scanPdfPages(bytes, options);
    return {
      ...scan,
      pages: scan.pages.map(({ rules, ...page }) => {
        // Health: there was something to change.
        expect(rules?.lines.length).toBeGreaterThan(7);
        const now = edit(rules!);
        return now ? { ...page, rules: now } : page;
      }),
    };
  },
});

async function wordOf(deps: PdfOfficeExportDeps): Promise<Uint8Array> {
  const run = await runPdfOfficeExport(
    PDF_TO_WORD_TOOL,
    await docxDrawnTablesProbePdf(),
    deps,
  );
  if (!run.ok) throw new Error(`${run.kind}: ${run.message}`);
  return run.output;
}

/** An upright line over the height of the prose, `x` from the left. */
const upright = (x: number): DrawnLine => ({
  box: [x, 230, x, 312],
  width: 1,
  color: "336699",
  op: 0,
});

describe("provesDocxDrawnTables", () => {
  it(
    "is true for this tree's engine, and its check finds nothing",
    async () => {
      expect(await docxDrawnTablesProblem(await wordOf(DEPS))).toBeNull();
      await expect(provesDocxDrawnTables(DEPS)).resolves.toBe(true);
    },
    TIMEOUT_MS,
  );

  it.each<[string, string, PdfOfficeExportDeps]>([
    [
      "the page's lines are not read",
      "no table",
      readingLines(() => undefined),
    ],
    [
      "an extractor from before the key, which reads no table with them",
      "no table",
      {
        ...DEPS,
        extractFlow: async (pdf) => {
          const { pageCount, pages } = await flowStandIn(pdf);
          return { pageCount, pages };
        },
      },
    ],
    [
      "the colours behind the words are lost",
      "shade",
      readingLines((rules) => ({ ...rules, marks: [] })),
    ],
    [
      "the ruled prose is a table too",
      "prose",
      readingLines((rules) => ({
        ...rules,
        lines: [
          ...rules.lines,
          ...[54, 312, 558].map(upright),
          // The rules there are dropped by the reader: they cross nothing.
          ...[230, 254, 312].map((y) => ({
            ...upright(54),
            box: [54, y, 558, y] as const,
          })),
        ],
      })),
    ],
  ])(
    "NEGATIVE: %s",
    async (_, why, deps) => {
      expect(await docxDrawnTablesProblem(await wordOf(deps))).toBe(why);
      await expect(provesDocxDrawnTables(deps)).resolves.toBe(false);
    },
    TIMEOUT_MS,
  );

  it.each<[string, string, (xml: string) => string]>([
    [
      "a heading that is not merged",
      "structure",
      (x) => x.replace('<w:gridSpan w:val="3"/>', ""),
    ],
    [
      "a cell with another word",
      "cells",
      (x) => x.replace(">Closed<", ">Shut<"),
    ],
    [
      "lines of another colour",
      "lines",
      (x) => x.replaceAll('w:color="336699"', 'w:color="BFBFBF"'),
    ],
    [
      "dark words on the dark heading",
      "shade",
      (x) => x.replaceAll('<w:color w:val="FFFFFF"/>', ""),
    ],
    ["a word lost under it", "text", (x) => x.replace("Nobody", "")],
  ])(
    "NEGATIVE: %s",
    async (_, why, edit) => {
      const zip = await JSZip.loadAsync(await wordOf(DEPS));
      const xml = await zip.file("word/document.xml")!.async("string");
      expect(edit(xml)).not.toBe(xml);
      zip.file("word/document.xml", edit(xml));
      expect(
        await docxDrawnTablesProblem(
          await zip.generateAsync({ type: "uint8array" }),
        ),
      ).toBe(why);
    },
    TIMEOUT_MS,
  );

  it("NEGATIVE: false without a reader", async () => {
    for (const absent of ["extractFlow", "scanPages"] as const)
      await expect(
        provesDocxDrawnTables({ ...DEPS, [absent]: undefined }),
      ).resolves.toBe(false);
  });
});
