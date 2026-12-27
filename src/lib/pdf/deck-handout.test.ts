// @vitest-environment node
// @native-canvas
/**
 * PowerPoint to PDF's handout (audit powerpoint-to-pdf#3, 2026-12-27): the
 * places of the slides and of the ruled lines, read from the plan and again
 * from the SAVED file with pdf.js, so a plan nothing draws cannot pass.
 */
import {
  PDFArray,
  PDFDocument,
  PDFName,
  type PDFRawStream,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
} from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { nUpPdf } from "./n-up";
import {
  HANDOUT_FILE_MAX_BYTES,
  handoutLayout,
  makeDeckHandout,
} from "./deck-handout";
import {
  HANDOUT_COUNTS,
  HANDOUT_PAPERS,
  type DeckHandout,
  type HandoutCount,
} from "./deck-handout-options";
import { HANDOUT_FAILED } from "@/lib/workers/office-conversion/slide-export";

const WIDE = { width: 960, height: 540 };
const FOUR_THREE = { width: 720, height: 540 };
const SHAPES = { "16:9": WIDE, "4:3": FOUR_THREE };
const PAPER = { a4: [595.28, 841.89], letter: [612, 792] } as const;

const choice = (over: Partial<DeckHandout> = {}): DeckHandout => ({
  perSheet: 6,
  paper: "a4",
  rtl: false,
  ...over,
});

/** `count` slides, "S<n>" at the same spot of each, title, language, a link. */
async function deck(
  count: number,
  slide = WIDE,
  extra: { width: number; height: number }[] = [],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [i, s] of [
    ...Array.from({ length: count }, () => slide),
    ...extra,
  ].entries())
    doc
      .addPage([s.width, s.height])
      .drawText(`S${i + 1}`, { x: 0, y: s.height / 2, size: 40, font });
  doc.setTitle("Week 3");
  doc.catalog.set(PDFName.of("Lang"), PDFString.of("ar-EG"));
  return doc.save();
}

/** Each sheet's size, and its slide labels as [n, x, y] from the bottom. */
async function read(bytes: Uint8Array) {
  const doc = await getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const sheets = [];
  for (let p = 1; p <= doc.numPages; p += 1) {
    const page = await doc.getPage(p);
    const [, , width, height] = page.view as number[];
    const { items } = await page.getTextContent();
    sheets.push({
      width: width!,
      height: height!,
      slides: items.flatMap((item) =>
        "str" in item && /^S\d+$/.test(item.str)
          ? [
              {
                n: Number(item.str.slice(1)),
                x: item.transform[4] as number,
                y: item.transform[5] as number,
              },
            ]
          : [],
      ),
    });
  }
  await doc.loadingTask.destroy();
  return sheets;
}

async function made(count: number, options: DeckHandout, slide = WIDE) {
  const result = await makeDeckHandout(
    await deck(count, slide),
    "Week 3.pdf",
    options,
  );
  if (!result.ok) throw new Error(result.note);
  return { ...result, read: await read(result.output) };
}

/** Where a slide is drawn in its place: as large as fits, in the middle. */
function drawn(
  slide: { width: number; height: number },
  cell: { x: number; y: number; width: number; height: number },
) {
  const scale = Math.min(cell.width / slide.width, cell.height / slide.height);
  const width = slide.width * scale;
  const height = slide.height * scale;
  return {
    x: cell.x + (cell.width - width) / 2,
    y: cell.y + (cell.height - height) / 2,
    width,
    height,
  };
}

describe("handoutLayout", () => {
  // Read off paper by hand, not from the code: columns, rows, sheet shape.
  const GRID: Record<
    keyof typeof SHAPES,
    Record<HandoutCount, [number, number, "portrait" | "landscape"]>
  > = {
    "16:9": {
      1: [1, 1, "landscape"],
      2: [1, 2, "portrait"],
      3: [1, 3, "portrait"],
      4: [2, 2, "landscape"],
      6: [2, 3, "portrait"],
      9: [3, 3, "landscape"],
    },
    "4:3": {
      1: [1, 1, "landscape"],
      2: [1, 2, "portrait"],
      3: [1, 3, "portrait"],
      4: [2, 2, "landscape"],
      6: [2, 3, "portrait"],
      9: [3, 3, "landscape"],
    },
  };

  for (const shape of ["16:9", "4:3"] as const)
    for (const paper of HANDOUT_PAPERS)
      for (const perSheet of HANDOUT_COUNTS)
        it(`${perSheet} to a sheet, ${shape}, ${paper}: grid, sheet, nothing overlaps or leaves the paper`, () => {
          const slide = SHAPES[shape];
          const { size, cells } = handoutLayout(
            slide,
            choice({ perSheet, paper }),
          );
          const [cols, rows, orientation] = GRID[shape][perSheet];
          const [short, long] = PAPER[paper];
          expect([size.width, size.height]).toEqual(
            orientation === "portrait"
              ? [expect.closeTo(short, 1), expect.closeTo(long, 1)]
              : [expect.closeTo(long, 1), expect.closeTo(short, 1)],
          );
          const at = cells.map((cell) => drawn(slide, cell));
          expect(at).toHaveLength(perSheet);
          expect(new Set(at.map((b) => Math.round(b.x))).size).toBe(cols);
          expect(new Set(at.map((b) => Math.round(b.y))).size).toBe(rows);
          // Across, then down.
          at.forEach((b, i) => {
            expect(Math.round(b.x)).toBe(Math.round(at[i % cols]!.x));
            if (i % cols > 0) expect(b.x).toBeGreaterThan(at[i - 1]!.x);
            if (i >= cols) expect(b.y).toBeLessThan(at[i - cols]!.y);
          });
          // Half an inch of paper all round, for the printer and a punch.
          for (const [i, b] of at.entries()) {
            expect(b.x).toBeGreaterThanOrEqual(35.9);
            expect(b.y).toBeGreaterThanOrEqual(35.9);
            expect(b.x + b.width).toBeLessThanOrEqual(size.width - 35.9);
            expect(b.y + b.height).toBeLessThanOrEqual(size.height - 35.9);
            for (const other of at.slice(i + 1))
              expect(
                b.x + b.width < other.x ||
                  other.x + other.width < b.x ||
                  b.y + b.height < other.y ||
                  other.y + other.height < b.y,
              ).toBe(true);
          }
        });

  it("only the 3 to a sheet has lines: beside each slide, never on it, wide enough to write in", () => {
    for (const slide of [...Object.values(SHAPES), { width: 400, height: 700 }])
      for (const paper of HANDOUT_PAPERS)
        for (const rtl of [false, true]) {
          const { size, cells, lines } = handoutLayout(
            slide,
            choice({ perSheet: 3, paper, rtl }),
          );
          expect(lines).toHaveLength(3);
          lines.forEach((rows, i) => {
            const at = drawn(slide, cells[i]!);
            expect(rows.length).toBeGreaterThanOrEqual(7);
            for (const [k, line] of rows.entries()) {
              expect(line.x2 - line.x1).toBeGreaterThan(200);
              expect(line.x1).toBeGreaterThanOrEqual(35.9);
              expect(line.x2).toBeLessThanOrEqual(size.width - 35.9);
              if (rtl) expect(line.x2).toBeLessThan(at.x);
              else expect(line.x1).toBeGreaterThan(at.x + at.width);
              // Level with their own slide's third of the sheet.
              expect(line.y).toBeGreaterThanOrEqual(cells[i]!.y - 0.1);
              expect(line.y).toBeLessThan(cells[i]!.y + cells[i]!.height);
              // 8 mm apart or a little more: handwriting.
              if (k > 0) {
                const step = rows[k - 1]!.y - line.y;
                expect(step).toBeGreaterThanOrEqual(22.6);
                expect(step).toBeLessThanOrEqual(28.4);
              }
            }
            // The first line starts beside the top of the slide, or above it.
            expect(rows[0]!.y).toBeGreaterThanOrEqual(at.y + at.height - 30);
          });
        }
    for (const perSheet of HANDOUT_COUNTS)
      if (perSheet !== 3)
        expect(
          handoutLayout(WIDE, choice({ perSheet })).lines,
          `${perSheet}`,
        ).toEqual([]);
  });

  it("right to left mirrors the columns, and only them", () => {
    const ltr = handoutLayout(WIDE, choice({ perSheet: 6 }));
    const rtl = handoutLayout(WIDE, choice({ perSheet: 6, rtl: true }));
    ltr.cells.forEach((cell, i) => {
      expect(rtl.cells[i]!.y).toBeCloseTo(cell.y);
      expect(rtl.cells[i]!.x).toBeCloseTo(ltr.size.width - cell.x - cell.width);
    });
    expect(rtl.cells[0]!.x).toBeGreaterThan(rtl.cells[1]!.x);
  });
});

describe("makeDeckHandout, read back from the saved file", () => {
  it("1 to 25 slides: every slide once, in order, on as few sheets as it takes", async () => {
    for (const perSheet of HANDOUT_COUNTS)
      for (const count of [1, 2, 3, 4, 7, 9, 10, 25]) {
        const result = await made(count, choice({ perSheet }));
        const where = `${count} slides, ${perSheet} to a sheet`;
        const full = Math.floor(count / perSheet);
        const left = count - full * perSheet;
        expect(
          result.read.map((s) => s.slides.length),
          where,
        ).toEqual([
          ...Array.from({ length: full }, () => perSheet),
          ...(left ? [left] : []),
        ]);
        expect(
          result.read.flatMap((s) => s.slides.map((l) => l.n)),
          where,
        ).toEqual(Array.from({ length: count }, (_, i) => i + 1));
        expect([result.slides, result.sheets]).toEqual([
          count,
          result.read.length,
        ]);
      }
  });

  it("draws each slide in the place the plan gives, text still text", async () => {
    for (const slide of Object.values(SHAPES))
      for (const perSheet of HANDOUT_COUNTS) {
        const options = choice({ perSheet, rtl: perSheet === 4 });
        const { cells, size } = handoutLayout(slide, options);
        const [sheet] = (await made(perSheet, options, slide)).read;
        expect(sheet!.width).toBeCloseTo(size.width, 1);
        for (const label of sheet!.slides) {
          const at = drawn(slide, cells[label.n - 1]!);
          expect(label.x).toBeCloseTo(at.x, 1);
          expect(label.y).toBeCloseTo(at.y + at.height / 2, 1);
        }
      }
  });

  it("rules lines beside the slides that are there, and a border round each", async () => {
    const { lines } = handoutLayout(WIDE, choice({ perSheet: 3 }));
    const drawnOn = async (count: number, perSheet: HandoutCount) => {
      const { output } = await made(count, choice({ perSheet }));
      const doc = await PDFDocument.load(output);
      // pdf-lib writes a stroked line as `x y m x y l S`, and the border
      // as a closed path.
      return doc.getPages().map((page) => {
        const contents = page.node.lookup(PDFName.of("Contents"));
        const streams =
          contents instanceof PDFArray
            ? contents.asArray().map((ref) => doc.context.lookup(ref))
            : [contents];
        const text = streams
          .map((s) =>
            new TextDecoder().decode(
              decodePDFRawStream(s as PDFRawStream).decode(),
            ),
          )
          .join("\n");
        return {
          lines: (text.match(/ m\s[^\n]* l\sS/g) ?? []).length,
          borders: (text.match(/\bh\s+S/g) ?? []).length,
        };
      });
    };
    const perSlide = lines[0]!.length;
    expect(await drawnOn(4, 3)).toEqual([
      { lines: 3 * perSlide, borders: 3 },
      { lines: perSlide, borders: 1 },
    ]);
    expect(await drawnOn(4, 4)).toEqual([{ lines: 0, borders: 4 }]);
  });

  it("keeps the title and the language, and names the file after the deck", async () => {
    const result = await made(3, choice());
    const doc = await PDFDocument.load(result.output);
    expect(doc.getTitle()).toBe("Week 3");
    expect(String(doc.catalog.get(PDFName.of("Lang")))).toContain("ar-EG");
    expect(result.artifact).toEqual({
      filename: "Week 3-handout.pdf",
      contentType: "application/pdf",
    });
  });

  it("drops links, as the panel says", async () => {
    const source = await PDFDocument.load(await deck(2));
    const link = source.context.register(
      source.context.obj({
        Type: "Annot",
        Subtype: "Link",
        Rect: [0, 0, 50, 50],
        A: { S: "URI", URI: PDFString.of("https://example.com/") },
      }),
    );
    source
      .getPage(0)
      .node.set(PDFName.of("Annots"), source.context.obj([link]));
    const links = (doc: PDFDocument) =>
      doc
        .getPages()
        .flatMap(
          (p) =>
            p.node.lookupMaybe(PDFName.of("Annots"), PDFArray)?.asArray() ?? [],
        ).length;
    const bytes = await source.save();
    expect(links(await PDFDocument.load(bytes)), "control").toBe(1);
    const result = await makeDeckHandout(bytes, "a.pdf", choice());
    expect(result.ok && links(await PDFDocument.load(result.output))).toBe(0);
  });

  it("200 slides fit on 34 sheets", async () => {
    const result = await made(200, choice());
    expect(result.sheets).toBe(34);
    expect(result.read.at(-1)!.slides.map((s) => s.n)).toEqual([199, 200]);
  });
});

describe("when no handout can be made", () => {
  it("a PDF with notes pages after the slides is left alone, and says so", async () => {
    const withNotes = await deck(2, WIDE, [
      { width: 595, height: 842 },
      { width: 595, height: 842 },
    ]);
    const result = await makeDeckHandout(withNotes, "a.pdf", choice());
    expect(result.ok).toBe(false);
    expect(!result.ok && result.note).toMatch(/notes pages/);
    // Control: the same four pages at one size are slides.
    expect((await makeDeckHandout(await deck(4), "a.pdf", choice())).ok).toBe(
      true,
    );
  });

  it("a file it cannot read, and one past the browser's limit, never throw", async () => {
    const broken = await makeDeckHandout(
      new TextEncoder().encode("%PDF-1.7 nothing"),
      "a.pdf",
      choice(),
    );
    expect(broken).toEqual({ ok: false, note: HANDOUT_FAILED });
    const huge = { byteLength: HANDOUT_FILE_MAX_BYTES + 1 } as Uint8Array;
    const refused = await makeDeckHandout(huge, "a.pdf", choice());
    expect(!refused.ok && refused.note).toMatch(/too large/);
  });
});

it("the sheet maker still draws what it drew (its own tests hold the rest)", async () => {
  const sheet = await nUpPdf(await deck(3), {
    perSheet: 2,
    sheet: "a4",
    orientation: "auto",
    order: "across",
    margin: "small",
    borders: false,
    rtl: false,
  });
  expect(sheet).toMatchObject({
    sheets: 2,
    sourcePages: 3,
    orientation: "portrait",
    grid: { cols: 1, rows: 2 },
  });
});
