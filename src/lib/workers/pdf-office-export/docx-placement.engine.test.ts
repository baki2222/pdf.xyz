// @native-canvas
/**
 * PDF to Word keeps the place of each paragraph (audit wave 10, 2026-12-26),
 * asked of the .docx a visitor gets: the file is read back, the place Word
 * gives each paragraph's first word is worked out from its margins, indents,
 * side and tab stops, and compared with where the PDF draws that word.
 *
 * Until that day every paragraph began at the left margin of an ordinary
 * page. The same file without its placement (`docx-without-placement.ts`) is
 * the control of each test: it is what was delivered then, and it fails.
 *
 * The desktop Word measured the same files on 2026-12-26 (exported to PDF and
 * read back) and agrees with this model to within a point, but for two lines
 * it sets narrower than the PDF draws them: the Bengali ones, in its own font,
 * and a CV's, whose double spaces come out as one. Those keep their middle or
 * their right edge, not their start.
 */
import JSZip from "jszip";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { corpusDeps, wordCorpus } from "@/tests/docx-word-corpus";
import { writeWithoutPlacement } from "@/tests/docx-without-placement";
import { invoicePdf, letterPdf } from "@/tests/pdf-office-fixtures";
import { LETTER_BBOX } from "@/tests/poppler-samples";
import { flowStandIn } from "@/tests/poppler-flow-standin";
import { PLACEMENT_FIXTURES } from "@/tests/word-placement-fixtures";
import { flowPageText, flowText, type PdfFlowText } from "../pdf-text/flow";
import { parseBboxFlow } from "../pdf-text/parse";
import {
  docxLayoutProblems,
  docxPageTexts,
  docxStructureProblems,
  readDocxStructure,
  type DocxBodyBlock,
} from "./docx-structure";
import {
  PDF_TO_WORD_TOOL,
  runPdfOfficeExport,
  type PdfOfficeExportDeps,
} from "./engine";

const fixture = (name: string) => PLACEMENT_FIXTURES[name]!();

type Paragraph = Extract<DocxBodyBlock, { kind: "p" }>;

async function word(pdf: Uint8Array, extra: Partial<PdfOfficeExportDeps> = {}) {
  const run = await runPdfOfficeExport(
    PDF_TO_WORD_TOOL,
    pdf,
    corpusDeps(extra),
  );
  if (!run.ok) throw new Error(`${run.kind}: ${run.message}`);
  const structure = await readDocxStructure(run.output);
  const zip = await JSZip.loadAsync(run.output);
  const xml = await zip.file("word/document.xml")!.async("string");
  const [, pageWidth] = xml.match(/<w:pgSz w:w="(\d+)"/)!;
  const margin = (side: string) =>
    Number(xml.match(new RegExp(`<w:pgMar[^>]*w:${side}="(\\d+)"`))![1]);
  return {
    run,
    structure,
    xml,
    left: margin("left") / 20,
    area: (Number(pageWidth) - margin("left") - margin("right")) / 20,
  };
}

/** Where each cell of the PDF's paragraphs starts and ends, page by page. */
function cellsOf(flow: PdfFlowText) {
  return flow.pages.flatMap((page) =>
    page.paragraphs.flatMap((cells, i) =>
      page.tables?.[i]
        ? []
        : [
            cells.map((text, c) => {
              const words = page.pieces![i]![c]!;
              const first = words[0]!.box;
              const line = words.filter(
                (w) => Math.abs(w.box[3] - first[3]) < 3,
              );
              return {
                text,
                x: first[0],
                width: line[line.length - 1]!.box[2] - first[0],
              };
            }),
          ],
    ),
  );
}

/** How far Word starts each cell from where the PDF does, points. */
async function misses(pdf: Uint8Array, extra: Partial<PdfOfficeExportDeps>) {
  const got = await word(pdf, extra);
  const flow = await (extra.extractFlow ?? flowStandIn)(pdf);
  const paragraphs = got.structure.blocks.filter(
    (b): b is Paragraph => b.kind === "p" && b.runs.some((r) => r.text !== ""),
  );
  const cells = cellsOf(flow);
  // Health: the file and the PDF have the same paragraphs, in order.
  expect(paragraphs.map((p) => p.runs.map((r) => r.text).join(""))).toEqual(
    cells.map((c) => c.map((x) => x.text).join("\t")),
  );
  return paragraphs.flatMap((p, i) => {
    const { left = 0, right = 0, firstLine = 0, hanging = 0 } = p.indents ?? {};
    return cells[i]!.map(({ x, width }, c) => {
      let at = (left + firstLine - hanging) / 20;
      if (p.jc === "right") at = got.area - right / 20 - width;
      if (p.jc === "center")
        at = (left / 20 + got.area - right / 20 - width) / 2;
      if (c > 0) {
        const stop = p.tabs?.[c - 1];
        // Word's own stops, half an inch apart: never where the PDF has it.
        at = !stop ? 0 : stop.pos / 20 - (stop.kind === "right" ? width : 0);
      }
      return Math.abs(got.left + at - x);
    });
  });
}

const within = (xs: readonly number[]) => xs.filter((x) => x <= 3).length;

/**
 * For each page made for this: its starts, how many were within 3 points of
 * the PDF's until 2026-12-26, and how many are. The letter's sender is three
 * lines poppler's order joins into one; the book's odd pages have their own
 * margin, 20 points further in, which a Word section has only once.
 */
const PLACED: Record<string, [starts: number, before: number, now: number]> = {
  letter: [8, 6, 7],
  invoice: [8, 0, 8],
  cv: [14, 0, 14],
  form: [12, 6, 12],
  report: [18, 0, 18],
  book: [12, 0, 5],
  turned: [5, 3, 5],
  bengali: [4, 2, 4],
};

describe("a paragraph starts in Word where the PDF has it", () => {
  it("has a figure for every page made for it", () => {
    expect(Object.keys(PLACED).sort()).toEqual(
      Object.keys(PLACEMENT_FIXTURES).sort(),
    );
  });

  it.each(Object.entries(PLACED))(
    "%s",
    async (name, [starts, before, now]) => {
      const pdf = await fixture(name);
      const then = await misses(pdf, { writeDocx: writeWithoutPlacement });
      const today = await misses(pdf, {});
      expect(today).toHaveLength(starts);
      // The control: the file of the day before.
      expect(within(then)).toBeLessThanOrEqual(before);
      expect(within(today)).toBeGreaterThanOrEqual(now);
    },
    60_000,
  );

  it("on poppler's own boxes too, not only the stand-in's", async () => {
    const extractFlow = async () => flowText(parseBboxFlow(LETTER_BBOX));
    const pdf = await letterPdf();
    expect(
      within(
        await misses(pdf, { extractFlow, writeDocx: writeWithoutPlacement }),
      ),
    ).toBe(0);
    const today = await misses(pdf, { extractFlow });
    expect(within(today)).toBe(today.length);
  }, 60_000);

  it("the book's text is justified, the letter's is not", async () => {
    const sides = async (pdf: Uint8Array) =>
      (await word(pdf)).structure.blocks.filter(
        (b) => b.kind === "p" && b.jc === "both",
      ).length;
    expect(await sides(await fixture("book"))).toBe(11);
    expect(await sides(await fixture("letter"))).toBe(0);
  }, 60_000);

  it("a page that starts lower than the others does so in Word, first page or later", async () => {
    // Word drops a space above the first paragraph after a page break, so
    // there the white is an empty paragraph; on the first page it is a space.
    const { xml } = await word(await fixture("book"));
    const first = xml.match(/<w:spacing w:before="(\d+)"/)!;
    expect(Number(first[1])).toBeGreaterThan(400);

    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const top of [700, 500, 700]) {
      const page = doc.addPage([612, 792]);
      for (const y of [0, 14, 28, 42])
        page.drawText("Words of a page", { x: 72, y: top - y, size: 11, font });
    }
    const low = await word(await doc.save());
    const white = low.structure.blocks.filter(
      (b) => b.kind === "p" && b.runs.length === 0,
    ) as Paragraph[];
    expect(white.map((p) => p.spacing)).toEqual([
      {
        before: 0,
        after: 0,
        // 200 points, less what Word's first line has over its words.
        line: expect.closeTo(197 * 20, -1.5),
        lineRule: "exact",
      },
    ]);
    const at = low.structure.blocks.indexOf(white[0]!);
    expect(low.structure.blocks[at - 1]).toMatchObject({ pageBreak: true });
    expect(docxLayoutProblems(low.structure)).toEqual([]);
  }, 60_000);
});

describe("what placement may not touch", () => {
  it("no word, no order, and nothing Word could refuse or lay out badly", async () => {
    for (const [name, make] of Object.entries(PLACEMENT_FIXTURES)) {
      const pdf = await make();
      const { run, structure } = await word(pdf);
      expect(docxPageTexts(structure), name).toEqual(
        (await flowStandIn(pdf)).pages.map(flowPageText),
      );
      expect(await docxStructureProblems(run.output), name).toEqual([]);
      expect(docxLayoutProblems(structure), name).toEqual([]);
    }
  }, 120_000);

  it("only plain paragraph properties are written: no frame, no text box", async () => {
    let placed = 0;
    for (const { docx } of await wordCorpus()) {
      if (!docx) continue;
      const zip = await JSZip.loadAsync(docx);
      const xml = await zip.file("word/document.xml")!.async("string");
      expect(xml).not.toMatch(
        /<w:(?:framePr|cols|txbxContent)\b|<wp:anchor\b|<v:/,
      );
      if (/<w:ind /.test(xml)) placed += 1;
    }
    // Health: the corpus has pages this places.
    expect(placed).toBeGreaterThanOrEqual(5);
  }, 300_000);
});

describe("over the output limit the places go first", () => {
  it("the invoice keeps its fonts, table and bold, on ordinary margins, and the result says so", async () => {
    const pdf = await invoicePdf();
    const free = await word(pdf);
    const plain = await word(pdf, { writeDocx: writeWithoutPlacement });
    // Health: they cost bytes, and nothing is said while they are kept.
    expect(free.run.output.byteLength).toBeGreaterThan(
      plain.run.output.byteLength,
    );
    expect(free.run.coverage?.placementDroppedForSize).toBeUndefined();
    const out = await word(pdf, {
      limits: { maxOutputBytes: free.run.output.byteLength - 1 },
    });
    expect(out.run.coverage?.placementDroppedForSize).toBe(true);
    expect(out.run.coverage?.typefacesDroppedForSize).toBeUndefined();
    expect(out.left).toBe(72);
    expect(out.xml).not.toMatch(/<w:(?:ind|tabs)\b/);
    expect(out.structure.blocks.some((b) => b.kind === "tbl")).toBe(true);
    expect(out.xml).toContain("<w:rFonts ");
    expect(out.xml).toContain("<w:b/>");
    expect(docxPageTexts(out.structure)).toEqual(docxPageTexts(free.structure));
  }, 60_000);
});
