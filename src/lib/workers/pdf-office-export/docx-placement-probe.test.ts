// @native-canvas
/**
 * The start-up proof of `docxParagraphLayout` (2026-12-26), and its controls:
 * the engine of the day before, and a file short of one property at a time,
 * must each be answered `false` for that reason. The stand-in extractor runs
 * here; the image's poppler answers in the daemon's start-up probe and in
 * `scripts/worker-docx-tables-proof.ts`, which the container workflow runs.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { writeWithoutPlacement } from "@/tests/docx-without-placement";
import { flowStandIn } from "@/tests/poppler-flow-standin";
import { flowPageText } from "../pdf-text/flow";
import { provesDocxParagraphLayout } from "./capability";
import {
  docxPlacementProbePdf,
  docxPlacementProblem,
  misplacedPiece,
  wordStartOf,
} from "./docx-placement-probe";
import type { DocxStructure } from "./docx-structure";
import { PDF_TO_WORD_TOOL, runPdfOfficeExport } from "./engine";
import { scanPdfPages } from "./page-scan";

const DEPS = { extractFlow: flowStandIn, scanPages: scanPdfPages };
const TIMEOUT_MS = 30_000;

/** The probe's .docx with its `word/document.xml` changed. */
async function problemAfter(edit: (xml: string) => string) {
  const { pdf, pieces } = await docxPlacementProbePdf();
  const out = await runPdfOfficeExport(PDF_TO_WORD_TOOL, pdf, DEPS);
  if (!out.ok) throw new Error(`${out.kind}: ${out.message}`);
  const zip = await JSZip.loadAsync(out.output);
  const xml = await zip.file("word/document.xml")!.async("string");
  const changed = edit(xml);
  zip.file("word/document.xml", changed);
  return {
    changed: changed !== xml,
    problem: await docxPlacementProblem(
      await zip.generateAsync({ type: "uint8array" }),
      (await flowStandIn(pdf)).pages.map(flowPageText),
      pieces,
    ),
  };
}

describe("provesDocxParagraphLayout", () => {
  it(
    "is true for this tree's engine, and its check finds nothing",
    async () => {
      expect((await problemAfter((xml) => xml)).problem).toBeNull();
      await expect(provesDocxParagraphLayout(DEPS)).resolves.toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "NEGATIVE: false for the engine of the day before, and without a reader",
    async () => {
      await expect(
        provesDocxParagraphLayout(DEPS, (tool, pdf, deps) =>
          runPdfOfficeExport(tool, pdf, {
            ...deps,
            writeDocx: writeWithoutPlacement,
          }),
        ),
      ).resolves.toBe(false);
      await expect(
        provesDocxParagraphLayout({ ...DEPS, extractFlow: undefined }),
      ).resolves.toBe(false);
      await expect(
        provesDocxParagraphLayout({ ...DEPS, scanPages: undefined }),
      ).resolves.toBe(false);
    },
    TIMEOUT_MS,
  );

  it.each<[string, (xml: string) => string, RegExp]>([
    [
      "the margins of an ordinary page",
      // As wide a text area as before, moved to an inch from the edge.
      (x) =>
        x.replace(/w:right="(\d+)"(.*?)w:left="(\d+)"/, (_, r, m, l) => {
          const right = Number(r) + Number(l) - 1440;
          return `w:right="${right}"${m}w:left="1440"`;
        }),
      /^place: /,
    ],
    [
      "no centring",
      (x) => x.replace(/<w:jc w:val="center"\/>/g, ""),
      /^place: "Placement probe"/,
    ],
    [
      "no tab stops",
      (x) => x.replace(/<w:tabs>.*?<\/w:tabs>/g, ""),
      /^place: .* follows no tab stop$/,
    ],
    [
      "no first line set in",
      (x) => x.replace(/ w:firstLine="\d+"/g, ""),
      /^place: "The tide tables"/,
    ],
    [
      "a list's later lines under its marker",
      (x) =>
        x.replace(/ w:left="(\d+)" w:hanging="(\d+)"/g, (_, l, h) => {
          return ` w:left="${Number(l) - Number(h)}"`;
        }),
      /^hang$/,
    ],
    [
      "a ragged edge",
      (x) => x.replace(/<w:jc w:val="both"\/>/g, ""),
      /^justified$/,
    ],
    [
      "no white between paragraphs",
      (x) => x.replace(/w:(before|after)="\d+"/g, 'w:$1="0"'),
      /^space$/,
    ],
    // Each of these passed until the review of 2026-12-26.
    [
      "a list's words close to the marker",
      (x) => x.replace(/<w:spacing w:val="\d+"\/>/g, ""),
      /^marker$/,
    ],
    [
      "a justified paragraph half as wide",
      (x) => x.replace(/(<w:ind) (w:firstLine="\d+")/, '$1 w:right="4000" $2'),
      /^justified$/,
    ],
    [
      "lines twice as far apart",
      (x) => x.replace(/w:line="280"/g, 'w:line="560"'),
      /^lines$/,
    ],
    [
      "lines as close as Word sets them",
      (x) =>
        x.replace(
          /w:line="280" w:lineRule="atLeast"/g,
          'w:line="240" w:lineRule="auto"',
        ),
      /^lines$/,
    ],
    [
      "a title far down the page",
      (x) => x.replace('w:before="0"', 'w:before="2000"'),
      /^white: "Placement probe"/,
    ],
    [
      "no white above the lines in the middle",
      (x) => x.replace(/w:before="(3|4|5)\d\d"/g, 'w:before="0"'),
      /^white: "Harbour office"/,
    ],
    ["other words", (x) => x.replace("without charge", "for a fee"), /^text$/],
  ])(
    "NEGATIVE: %s",
    async (_name, edit, why) => {
      const { changed, problem } = await problemAfter(edit);
      expect(changed).toBe(true);
      expect(problem).toMatch(why);
    },
    TIMEOUT_MS,
  );

  it("reads a line's second half from its tab stop or from a paragraph of its own", () => {
    const of = (blocks: DocxStructure["blocks"]) => ({
      textLeft: 1000,
      textWidth: 10_000,
      blocks,
    });
    const p = (text: string, more: object = {}) => ({
      kind: "p" as const,
      runs: [{ text }],
      drawing: false,
      pageBreak: false,
      ...more,
    });
    const piece = { text: "date", x: 530, width: 20 };
    for (const blocks of [
      [p("name\tdate", { tabs: [{ kind: "right", pos: 10_000 }] })],
      [p("name"), p("date", { jc: "right" })],
      [p("name"), p("date", { indents: { left: 9600 } })],
    ] as DocxStructure["blocks"][]) {
      expect(wordStartOf(of(blocks), piece)).toBe(530);
      expect(misplacedPiece(of(blocks), [piece])).toBeNull();
    }
    expect(misplacedPiece(of([p("name\tdate")]), [piece])).toMatch(/tab stop/);
    expect(misplacedPiece(of([p("date")]), [piece])).toMatch(/50\.0 points/);
  });
});
