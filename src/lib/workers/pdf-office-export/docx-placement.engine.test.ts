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
import { drawRasterImage, embedRasterImage } from "@/lib/pdf/raster-image";
import { writeWithoutPlacement } from "@/tests/docx-without-placement";
import {
  columnHeadingsPdf,
  invoicePdf,
  letterPdf,
  newsletterPdf,
} from "@/tests/pdf-office-fixtures";
import {
  HEADINGS_BBOX,
  LETTER_BBOX,
  NEWSLETTER_BBOX,
} from "@/tests/poppler-samples";
import { flowStandIn } from "@/tests/poppler-flow-standin";
import {
  PLACEMENT_FIXTURES,
  PLACEMENT_TRAPS,
} from "@/tests/word-placement-fixtures";
import { flowPageText, flowText, type PdfFlowText } from "../pdf-text/flow";
import { parseBboxFlow } from "../pdf-text/parse";
import {
  docxLayoutProblems,
  docxPageTexts,
  docxStructureProblems,
  readDocxStructure,
  type DocxBodyBlock,
} from "./docx-structure";
import { encodePngImage } from "./png-encode";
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
 * lines, each a paragraph (until later that day they were joined into one,
 * and the letter had 8 starts, 7 of them right); the book's odd pages have their own
 * margin, 20 points further in, which a Word section has only once. (It had 12
 * starts until later that day: on each odd page a paragraph told from the one
 * above it by its indent alone was joined to it.)
 */
const PLACED: Record<string, [starts: number, before: number, now: number]> = {
  letter: [10, 6, 10],
  invoice: [8, 0, 8],
  cv: [14, 0, 14],
  form: [12, 6, 12],
  report: [18, 0, 18],
  book: [14, 0, 5],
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
    expect(await sides(await fixture("book"))).toBe(13);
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
    // The white IS the paragraph the page starts with; a page that starts as
    // high as the others has one of a point (2026-12-26; until the review the
    // break was a paragraph of its own at the foot of the page before).
    expect(white.map((p) => p.breakBefore)).toEqual([true, true]);
    expect(white[1]!.spacing).toMatchObject({ line: 20, lineRule: "exact" });
    expect(white.slice(0, 1).map((p) => p.spacing)).toEqual([
      {
        before: 0,
        after: 0,
        // 200 points, less what Word's first line has over its words.
        line: expect.closeTo(197 * 20, -1.5),
        lineRule: "exact",
      },
    ]);
    expect(docxLayoutProblems(low.structure)).toEqual([]);
  }, 60_000);
});

describe("pages that came out badly in Word in the first drafts (2026-12-26)", () => {
  /** The margins of the .docx, points. */
  const marginsIn = (xml: string) => {
    const at = (side: string) =>
      Number(xml.match(new RegExp(`<w:pgMar[^>]*w:${side}="(\\d+)"`))![1]) / 20;
    return { top: at("top"), right: at("right"), left: at("left") };
  };

  it("no page break stands at the foot of a page, where a full one leaves a blank page behind it", async () => {
    for (const [name, make] of Object.entries(PLACEMENT_TRAPS)) {
      const pdf = await make();
      const { xml, structure } = await word(pdf);
      const pages = (await PDFDocument.load(pdf)).getPageCount();
      expect(xml, name).not.toContain("<w:br");
      const starts = structure.blocks.flatMap((b, k) =>
        b.kind === "p" && b.breakBefore ? [k] : [],
      );
      expect(starts, name).toHaveLength(pages - 1);
      // Nobody's text: Word would copy the break to the paragraph after it.
      for (const k of starts)
        expect((structure.blocks[k] as Paragraph).runs, name).toEqual([]);
    }
  }, 120_000);

  it("a long page of figures keeps the prose's own top margin, and its picture leaves room for its line", async () => {
    const { xml } = await word(await PLACEMENT_TRAPS.figurePages!());
    expect(marginsIn(xml).top).toBeGreaterThan(70);
    expect(marginsIn(xml).top).toBeLessThan(80);
    // Drawn 600 points tall; there is room for it now.
    const tall = [...xml.matchAll(/<wp:extent cx="\d+" cy="(\d+)"/g)].map(
      (m) => Number(m[1]) / 12_700,
    );
    expect(tall).toHaveLength(4);
    for (const h of tall) expect(h).toBeCloseTo(600, 0);
    const [, h] = xml.match(/<w:pgSz [^>]*w:h="(\d+)"/)!;
    const [, foot] = xml.match(/<w:pgMar[^>]*w:bottom="(\d+)"/)!;
    const room = (Number(h) - Number(foot)) / 20 - marginsIn(xml).top;
    expect(600 + 5).toBeLessThan(room);
  }, 60_000);

  it("a picture as tall as the page is scaled to leave room for its line", async () => {
    const doc = await PDFDocument.load(await fixture("letter"));
    const rgb = Uint8Array.from({ length: 20 * 90 * 3 }, (_, i) => i % 251);
    const picture = await embedRasterImage(
      doc,
      encodePngImage(20, 90, "rgb8", rgb),
      "png",
    );
    await drawRasterImage(doc.addPage([595, 842]), picture, {
      x: 200,
      y: 20,
      width: 180,
      height: 800,
    });
    const { xml } = await word(await doc.save());
    const [, h] = xml.match(/<w:pgSz [^>]*w:h="(\d+)"/)!;
    const [, foot] = xml.match(/<w:pgMar[^>]*w:bottom="(\d+)"/)!;
    const room = (Number(h) - Number(foot)) / 20 - marginsIn(xml).top;
    const [, cy] = xml.match(/<wp:extent cx="\d+" cy="(\d+)"/)!;
    // Word sets a line's own height under the picture (read in desktop Word:
    // a picture of exactly the room went to the next page).
    expect(Number(cy) / 12_700).toBeLessThanOrEqual(room - 4.9);
    expect(Number(cy) / 12_700).toBeGreaterThan(room - 6);
  }, 60_000);

  it("a justified note in the margin is not squeezed", async () => {
    const pdf = await PLACEMENT_TRAPS.marginNote!();
    // poppler gives the note as one paragraph, before the text beside it; the
    // stand-in reads across the page, so its parts are put together here.
    const flow = await flowStandIn(pdf);
    let notes = 0;
    const pages = flow.pages.map((page) => {
      const isNote = (i: number) => page.pieces![i]![0]![0]!.box[0] < 150;
      const at = page.paragraphs.map((_, i) => i);
      const lines = at.filter(isNote);
      if (lines.length === 0) return page;
      notes += 1;
      expect(lines.length).toBeGreaterThan(0);
      const order = at.filter((i) => !isNote(i));
      const boxes = lines.map((i) => page.boxes![i]!);
      return {
        pageNumber: page.pageNumber,
        paragraphs: [
          [lines.map((i) => page.paragraphs[i]![0]!).join(" ")],
          ...order.map((i) => page.paragraphs[i]!),
        ],
        pieces: [
          [
            lines.flatMap((i, k) =>
              page.pieces![i]![0]!.map((w, j) =>
                j === 0 && k > 0 ? { ...w, text: ` ${w.text}` } : w,
              ),
            ),
          ],
          ...order.map((i) => page.pieces![i]!),
        ],
        boxes: [
          [
            Math.min(...boxes.map((b) => b[0])),
            Math.min(...boxes.map((b) => b[1])),
            Math.max(...boxes.map((b) => b[2])),
            Math.max(...boxes.map((b) => b[3])),
          ] as const,
          ...order.map((i) => page.boxes![i]!),
        ],
      };
    });
    expect(notes).toBe(1);
    const { structure, area } = await word(pdf, {
      extractFlow: async () => ({ ...flow, pages }) as PdfFlowText,
    });
    const paragraphs = structure.blocks.filter(
      (b): b is Paragraph => b.kind === "p" && b.runs.length > 0,
    );
    expect(paragraphs.some((p) => p.spacing?.line === 220)).toBe(true);
    expect(paragraphs.length).toBeGreaterThan(40);
    for (const p of paragraphs) {
      const { left = 0, right = 0 } = p.indents ?? {};
      expect(area - (left + right) / 20).toBeGreaterThan(58);
    }
  }, 60_000);

  it("a price list on one page does not make the prose of the others narrow", async () => {
    const { xml } = await word(await PLACEMENT_TRAPS.priceList!());
    expect(marginsIn(xml).right).toBeLessThanOrEqual(73);
  }, 60_000);

  it("ragged text has the room of its longest line on every page", async () => {
    const pdf = await PLACEMENT_TRAPS.raggedReport!();
    const { left, area } = await word(pdf);
    const ends = (await flowStandIn(pdf)).pages.flatMap((page) =>
      page.pieces!.flat(2).map((w) => w.box[2]),
    );
    expect(left + area).toBeGreaterThanOrEqual(Math.max(...ends) - 0.05);
  }, 60_000);

  it("a stamp up the margin is not the text's left edge, and gets a plain line", async () => {
    const pdf = await PLACEMENT_TRAPS.stamped!();
    // Health: the stand-in gives it the boxes the worker image's poppler
    // does, the words one above the other (19.7 to 35.9 across there).
    const flow = (await flowStandIn(pdf)).pages[0]!;
    const stamp = flow.pieces!.flat(2).filter((w) => w.box[0] < 60);
    expect(stamp).toHaveLength(5);
    for (const { box } of stamp) expect(box[2] - box[0]).toBeCloseTo(18, 1);
    expect(stamp[0]!.box[3]).toBeCloseTo(842 - 280, 0);
    expect(stamp[1]!.box[3]).toBeLessThan(stamp[0]!.box[1]);

    const { structure, left } = await word(pdf);
    expect(left).toBeCloseTo(108, 0);
    const paragraphs = structure.blocks.filter(
      (b): b is Paragraph => b.kind === "p" && b.runs.length > 0,
    );
    const at = paragraphs.findIndex((p) =>
      p.runs.some((r) => r.text.startsWith("arXiv")),
    );
    expect(at).toBeGreaterThanOrEqual(0);
    expect(paragraphs[at]!.indents).toBeUndefined();
    expect(paragraphs[at]!.spacing?.before ?? 0).toBeLessThanOrEqual(120);
    for (const [k, p] of paragraphs.entries())
      if (k !== at) expect(p.indents?.left ?? 0).toBe(0);
  }, 60_000);

  it("ragged text beside a table that stands out further keeps its own width", async () => {
    const { structure, left, area } = await word(
      await PLACEMENT_TRAPS.outstandingTable!(),
    );
    expect(left + area).toBeCloseTo(560, 0);
    const prose = structure.blocks.filter(
      (b): b is Paragraph =>
        b.kind === "p" && b.runs.map((r) => r.text).join("").length > 100,
    );
    expect(prose.length).toBeGreaterThan(10);
    for (const p of prose) {
      const edge = left + area - (p.indents?.right ?? 0) / 20;
      expect(edge).toBeGreaterThan(505);
      expect(edge).toBeLessThanOrEqual(523 + 3.3);
    }
    expect(structure.blocks.some((b) => b.kind === "tbl")).toBe(true);
  }, 60_000);

  it("a table at the right edge of the text keeps its figures there", async () => {
    const pdf = await invoicePdf();
    const { structure, left, area } = await word(pdf);
    const flow = await flowStandIn(pdf);
    const page = flow.pages[0]!;
    const edge = Math.max(
      ...page.tables!.flatMap((row, i) =>
        row ? page.pieces![i]!.flat().map((w) => w.box[2]) : [],
      ),
    );
    // Health: the figures ARE at the edge of the text area.
    expect(Math.abs(left + area - edge)).toBeLessThan(2);
    const table = structure.blocks.find((b) => b.kind === "tbl");
    if (table?.kind !== "tbl") throw new Error("no table");
    const width = table.gridCols.reduce((s, w) => s + w, 0);
    const margin = table.cellMargins!.left!;
    expect(margin).toBe(108);
    const end = left + ((table.indent ?? 0) + width - 2 * margin) / 20;
    expect(Math.abs(end - edge)).toBeLessThan(2);
  }, 60_000);

  it.each([
    ["Open issues", newsletterPdf, NEWSLETTER_BBOX],
    ["Summary", columnHeadingsPdf, HEADINGS_BBOX],
  ] as const)(
    "on poppler's boxes the right column's heading %s starts where its text does",
    async (heading, make, bbox) => {
      const extractFlow = async () => flowText(parseBboxFlow(bbox));
      const { structure } = await word(await make(), { extractFlow });
      const paragraphs = structure.blocks.filter(
        (b): b is Paragraph => b.kind === "p" && b.runs.length > 0,
      );
      const at = paragraphs.findIndex((p) =>
        p.runs
          .map((r) => r.text)
          .join("")
          .startsWith(heading),
      );
      expect(at).toBeGreaterThan(0);
      const lefts = paragraphs
        .slice(at - 1, at + 2)
        .map((p) => p.indents?.left ?? 0);
      expect(lefts).toHaveLength(3);
      expect(new Set(lefts).size).toBe(1);
    },
    60_000,
  );

  it("a list marker's wider space is in the file, and only there", async () => {
    const { structure } = await word(await fixture("cv"));
    const items = structure.blocks.filter(
      (b): b is Paragraph => b.kind === "p" && b.runs[0]?.text === "\u2022",
    );
    expect(items.length).toBeGreaterThanOrEqual(4);
    for (const { runs } of items) {
      // 12 points from marker to words, the marker and its space take 6.9.
      expect(runs[1]).toMatchObject({
        text: " ",
        spacing: expect.closeTo((12 - 0.628 * 11) * 20, -1.4),
      });
      expect(runs.slice(2).every((r) => r.spacing === undefined)).toBe(true);
    }
  }, 60_000);
});

describe("what placement may not touch", () => {
  it("no word, no order, and nothing Word could refuse or lay out badly", async () => {
    for (const [name, make] of [
      ...Object.entries(PLACEMENT_FIXTURES),
      ...Object.entries(PLACEMENT_TRAPS),
    ]) {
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
