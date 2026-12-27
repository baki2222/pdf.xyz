// @vitest-environment node
// @native-canvas
/**
 * Tables with drawn lines through the whole PDF to Word engine (2026-12-27):
 * the page's drawing, poppler's words, the writer, and the engine's own check
 * before delivery, every file read back with `./docx-structure`.
 */
import { describe, expect, it } from "vitest";
import {
  drawnPdf,
  strokedGrid,
  words,
  type DrawnPage,
} from "@/tests/drawn-page";
import { flowStandIn } from "@/tests/poppler-flow-standin";
import JSZip from "jszip";
import {
  docxLayoutProblems,
  docxPageTexts,
  docxStructureProblems,
  readDocxStructure,
  type DocxBodyBlock,
  type DocxStructure,
} from "./docx-structure";
import {
  PDF_TO_WORD_TOOL,
  runPdfOfficeExport,
  type PdfOfficeExportDeps,
} from "./engine";
import { PageScanUnreadableError, scanPdfPages } from "./page-scan";
import { AttemptAbortedError } from "../attempt-abort";
import type { PageRules } from "../pdf-text/ruled";

type Tbl = Extract<DocxBodyBlock, { kind: "tbl" }>;

async function word(
  page: DrawnPage | Uint8Array,
  deps: Partial<PdfOfficeExportDeps> = {},
) {
  const pdf = page instanceof Uint8Array ? page : await drawnPdf(page);
  const run = await runPdfOfficeExport(PDF_TO_WORD_TOOL, pdf, {
    extractFlow: flowStandIn,
    scanPages: scanPdfPages,
    ...deps,
  });
  if (!run.ok) throw new Error(`${run.kind}: ${run.message}`);
  const structure = await readDocxStructure(run.output);
  expect(await docxStructureProblems(run.output)).toEqual([]);
  expect(docxLayoutProblems(structure)).toEqual([]);
  const zip = await JSZip.loadAsync(run.output);
  return {
    run,
    xml: await zip.file("word/document.xml")!.async("string"),
    structure,
    tables: structure.blocks.filter((b): b is Tbl => b.kind === "tbl"),
    text: docxPageTexts(structure).join("\n"),
  };
}
/** The engine as it was: an extractor that reads no drawn table. */
const wordsAlone = {
  extractFlow: async (pdf: Uint8Array) => {
    const { pageCount, pages } = await flowStandIn(pdf);
    return { pageCount, pages };
  },
};
const cellLines = ({ blocks }: Tbl["rows"][number]["cells"][number]) =>
  blocks.map((b) =>
    b.kind === "p" ? b.runs.map((r) => r.text).join("") : "TABLE",
  );
const rowsOf = (t: Tbl) => t.rows.map((r) => r.cells.map(cellLines));
const sorted = (text: string) => text.split(/\s+/).filter(Boolean).sort();

const XS = [100, 200, 300, 400];
const YS = [600, 630, 660, 690];
const FORM = [
  words(106, 676, "1 Name"),
  words(106, 664, "Anna Petrova"),
  words(306, 676, "2 Town"),
  words(306, 664, "Northport"),
  words(106, 646, "3 Kind"),
  words(206, 646, "4 Wages"),
  words(306, 646, "12,300"),
  words(206, 616, "5 Tax"),
  words(306, 616, "2,100"),
].join("\n");
/** The first row's cell is over two columns, the first column's over two rows. */
const FORM_LINES = [
  "1 w 0 0 1 RG",
  "100 690 m 400 690 l S 100 660 m 400 660 l S 100 600 m 400 600 l S",
  "200 630 m 400 630 l S",
  "100 600 m 100 690 l S 200 600 m 200 660 l S 300 600 m 300 690 l S",
  "2 w 1 0 0 RG 400 600 m 400 690 l S",
].join("\n");

describe("PDF to Word, a table the page draws", () => {
  it("has its merged cells, its paragraphs, its widths, heights and lines", async () => {
    const { tables } = await word({ content: `${FORM_LINES}\n${FORM}` });
    expect(tables).toHaveLength(1);
    const [table] = tables;
    expect(rowsOf(table!)).toEqual([
      [
        ["1 Name", "Anna Petrova"],
        ["2 Town", "Northport"],
      ],
      [["3 Kind"], ["4 Wages"], ["12,300"]],
      [[""], ["5 Tax"], ["2,100"]],
    ]);
    expect(table!.rows.map((r) => r.cells.map((c) => c.span))).toEqual([
      [2, 1],
      [1, 1, 1],
      [1, 1, 1],
    ]);
    expect(table!.rows.map((r) => r.cells[0]!.merge)).toEqual([
      undefined,
      "start",
      "on",
    ]);
    expect(table!.gridCols).toEqual([2000, 2000, 2000]);
    expect(table!.borders!.top).toEqual({
      val: "single",
      sz: 8,
      color: "0000FF",
    });
    // Only the cells at the thick red line say a side of their own.
    expect(table!.rows.map((r) => r.cells.map((c) => c.borders))).toEqual(
      [2, 3, 3].map((n) =>
        Array.from({ length: n }, (_, k) =>
          k === n - 1
            ? { right: { val: "single", sz: 16, color: "FF0000" } }
            : undefined,
        ),
      ),
    );
    // 30 points, less Word's own line and upper margin.
    for (const r of table!.rows) expect(r.height).toBeLessThanOrEqual(580);
  });

  it("was no table by its words alone, and has not one word more or less", async () => {
    const page = { content: `${FORM_LINES}\n${FORM}` };
    const before = await word(page, wordsAlone);
    const after = await word(page);
    expect(before.tables).toHaveLength(0);
    expect(sorted(after.text)).toEqual(sorted(before.text));
  });

  it("leaves out a side the page does not draw", async () => {
    // A slot's two sides at the left are missing: the table is open there.
    const lines = strokedGrid(XS, YS).replace(/^100 600 m 100 690 l S$/m, "");
    expect(lines).not.toBe(strokedGrid(XS, YS));
    const { tables } = await word({
      content: `${lines}\n${FORM.replace("1 Name", "Name")}`,
    });
    expect(tables[0]!.rows.map((r) => r.cells[0]!.borders)).toEqual(
      [0, 1, 2].map(() => ({ left: { val: "nil", sz: 0, color: "" } })),
    );
  });

  it("comes from the rebuilt copy's own reading, when the file had to be rebuilt", async () => {
    const pdf = await drawnPdf({ content: `${FORM_LINES}\n${FORM}` });
    const damaged = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    // The damaged file's own words must not come back with the tables.
    const old = await drawnPdf({ content: words(100, 700, "Other words") });
    const { tables, text } = await word(damaged, {
      extractFlow: (bytes) =>
        flowStandIn(bytes.length === damaged.length ? old.slice() : bytes),
      scanPages: async (bytes, options) => {
        if (bytes.length === damaged.length)
          throw new PageScanUnreadableError("damaged");
        return scanPdfPages(bytes, options);
      },
      repairPdf: async () => pdf.slice(),
    });
    expect(tables).toHaveLength(1);
    expect(text).toContain("Anna Petrova");
    expect(text).not.toContain("Other");
  });

  /** Each cell with a short word at its left. */
  const filledGrid = (xs: number[], ys: number[]) =>
    [
      strokedGrid(xs, ys),
      ...ys
        .slice(1)
        .flatMap((y, r) =>
          xs.slice(1).map((_, c) => words(xs[c]! + 6, y - 18, `r${r}c${c}`)),
        ),
    ].join("\n");
  /** Where its first line stands, points from the left of the page. */
  const startOf = (s: DocxStructure, t: Tbl) =>
    (s.textLeft! + t.indent! - t.cellMargins!.left!) / 20;

  it("goes as far right as it is drawn, not as its words do", async () => {
    // Until the review of 2026-12-27 the page's margin was moved out to the
    // table's end (132 points), and all other text ran as far as the table.
    const content = filledGrid(
      [100, 200, 300, 480],
      [500, 530, 560, 590, 620, 650, 680],
    );
    for (const [cropBox, left] of [
      [undefined, 100],
      // The same on a page of which 60 points at the left are cut away.
      [[60, 0, 612, 792] as const, 40],
    ] as const) {
      const { tables, structure } = await word({
        content,
        ...(cropBox ? { cropBox } : {}),
      });
      expect(tables[0]!.gridCols).toEqual([2000, 2000, 3600]);
      expect(startOf(structure, tables[0]!)).toBeCloseTo(left, 0);
      expect(structure.textRight! / 20).toBeGreaterThan(200);
    }
  });

  it("stands out into both margins, and leaves the other text its own", async () => {
    const prose = [
      "The ferry leaves the harbour every morning at seven and comes back",
      "at noon, when the tide is at its lowest and the boats can be washed",
      "on the stones of the pier. Nobody on the island owns a car, and the",
      "narrow road from the pier to the village is walked by all who live",
      "there, with a cart for whatever is too heavy to carry.",
    ]
      .map((line, k) => words(130, 480 - 12 * k, line))
      .join("\n");
    const table = filledGrid([40, 220, 400, 572], [520, 560, 600, 640]);
    const { tables, structure } = await word({ content: `${table}\n${prose}` });
    const plain = await word({ content: prose });
    expect(startOf(structure, tables[0]!)).toBeCloseTo(40, 0);
    expect(tables[0]!.gridCols).toEqual([3600, 3600, 3440]);
    expect(structure.textRight).toBe(plain.structure.textRight);
  });

  it("a little past ragged lines it shows how far they may go", async () => {
    const line = "The ferry leaves the harbour every morning at seven and";
    const prose = (["", " so", " back", " on"] as const)
      .flatMap((end) => [end, end, end])
      .map((end, k) => words(100, 480 - 12 * k, line + end))
      .join("\n");
    const right = async (end: number) =>
      612 -
      (
        await word({
          content: `${filledGrid([100, 200, 300, end], [520, 560, 600])}\n${prose}`,
        })
      ).structure.textRight! /
        20;
    const own =
      612 - (await word({ content: prose })).structure.textRight! / 20;
    expect(await right(Math.round(own) + 20)).toBeCloseTo(own + 20, 0);
    expect(await right(Math.round(own) + 60)).toBeCloseTo(own, 0);
  });

  it("keeps 18 points of the page free on both sides", async () => {
    const { tables, structure } = await word({
      content: filledGrid([4, 200, 400, 608], [520, 560, 600]),
    });
    const width = tables[0]!.gridCols.reduce((a, b) => a + b, 0) / 20;
    expect(startOf(structure, tables[0]!)).toBeCloseTo(18, 1);
    expect(width).toBeCloseTo(612 - 36, 1);
  });

  it("keeps the narrow cut of a face that has one, so that its words fit", async () => {
    // Read as "Aptos" until 2026-12-27, Excel's own dates were cut in two.
    const faces = async (name: string) => {
      const { xml } = await word({
        content: `${FORM_LINES}\n${FORM}`,
        baseFont: name,
      });
      return [
        ...new Set([...xml.matchAll(/w:ascii="([^"]+)"/g)].map((m) => m[1])),
      ];
    };
    expect(await faces("AptosNarrow")).toEqual(["Aptos Narrow"]);
    expect(await faces("ArialNarrow-Bold")).toEqual(["Arial Narrow"]);
    expect(await faces("Aptos")).toEqual(["Aptos"]);
    // A narrow cut that is no family of its own.
    expect(await faces("VerdanaNarrow")).toEqual(["Verdana"]);
  });

  it("a page of rows as high as their text stays one page high", async () => {
    // 60 rows of 12 points, half of their cells empty: 720 of 792 points.
    const ys = Array.from({ length: 61 }, (_, k) => 36 + 12 * k);
    const { tables, structure } = await word({
      content: [
        strokedGrid(XS, ys),
        ...ys.slice(1).map((y, r) => words(106, y - 9.5, `row ${r}`, 9)),
      ].join("\n"),
    });
    const [table] = tables;
    expect(table!.rows).toHaveLength(60);
    const xml = structure.blocks.filter((b) => b.kind === "tbl");
    expect(xml).toHaveLength(1);
    for (const row of table!.rows) expect(row.height).toBeLessThanOrEqual(240);
  });

  it("writes a cell's own lines, turned words and thin borders as they are", async () => {
    const full = "and the ferry leaves the harbour at day";
    const edge = (y: number) => `100 ${y} m 400 ${y} l S`;
    const { xml, tables } = await word({
      content: [
        "0.05 w",
        ...[690, 600, 560].map((y) => edge(y)),
        ...[100, 290, 400].map((x) => `${x} 560 m ${x} 690 l S`),
        ...[0, 1, 2, 3].map((k) => words(106, 670 - 14 * k, full)),
        words(106, 590, "Anna"),
        words(296, 590, "x"),
        "BT /F 10 Tf 0 1 -1 0 370 610 Tm (Fire safety) Tj ET",
      ].join("\n"),
    });
    expect(tables).toHaveLength(1);
    const paragraph =
      /<w:pPr><w:spacing [^>]*w:line="(\d+)"[^>]*\/><w:jc w:val="both"\/>/;
    expect(Number(paragraph.exec(xml)?.[1])).toBeGreaterThan(280);
    expect(xml).toContain('<w:textDirection w:val="btLr"/>');
    // The thinnest line Word has is a quarter of a point.
    expect(tables[0]!.borders!.top!.sz).toBe(2);
  });

  it("gives empty cells letters that fit their rows", async () => {
    const { xml } = await word({
      content: `${strokedGrid(XS, [600, 609, 618, 660])}\n${words(106, 640, "Name", 8)}\n${words(206, 640, "Town", 8)}\n${words(306, 640, "Age", 8)}`,
    });
    const sizes = [
      ...xml.matchAll(
        /<w:rPr><w:sz w:val="(\d+)"\/><w:szCs[^>]*\/><\/w:rPr><\/w:pPr>/g,
      ),
    ];
    expect(sizes).toHaveLength(6);
    for (const [, size] of sizes) expect(Number(size)).toBeLessThanOrEqual(12);
  });

  it("begins on the page where it is drawn, not where its words do", async () => {
    // White rows over and under the words, as an empty form has them.
    const { xml } = await word({
      content: `${strokedGrid(XS, [12, 200, 400, 600, 780])}\n${words(106, 500, "Name")}\n${words(206, 500, "Town")}\n${words(306, 500, "Age")}\n${words(106, 300, "x")}`,
    });
    const margin = (side: string) =>
      Number(new RegExp(`<w:pgMar [^>]*w:${side}="(\\d+)"`).exec(xml)![1]) / 20;
    expect(margin("top")).toBeLessThanOrEqual(18);
    expect(margin("bottom")).toBeLessThanOrEqual(18);
  });

  it("is made lower with a page larger than Word has", async () => {
    const { tables } = await word({
      mediaBox: [0, 0, 1200, 3168],
      content: `${strokedGrid([200, 500, 800], [1000, 1400, 1800])}\n${words(220, 1700, "Name", 30)}\n${words(520, 1300, "Town", 30)}`,
    });
    // Word's highest page is 1,584 points: half as high as this one.
    for (const { height } of tables[0]!.rows) {
      expect(height!).toBeLessThanOrEqual(200 * 20);
      expect(height!).toBeGreaterThan(150 * 20);
    }
  });

  it("takes the place it has on the page, its merged cells too", async () => {
    // Four lines in the cell over the two lower rows: 48 points in 60.
    const merged = [58, 46, 34, 22].map((y, k) =>
      words(106, 590 + y, `line ${"abcd"[k]} of the text`),
    );
    const { xml } = await word({
      content: [
        FORM_LINES,
        FORM.replace("(3 Kind)", "( )"),
        ...merged,
        words(100, 720, "Above the table"),
        words(100, 560, "Under the table, and a good deal of text after it"),
      ].join("\n"),
    });
    const before = [...xml.split("</w:tbl>")[1]!.matchAll(/w:before="(\d+)"/g)];
    // Its letters start 30 points under the last line of the table.
    expect(Number(before[0]![1])).toBeGreaterThan(550);
    expect(Number(before[0]![1])).toBeLessThan(700);
  });

  it("takes no more room than it is drawn in: a cell over two rows makes none of them higher", async () => {
    // 40 lines beside a row of 30 points and one of 520, on a page they fill.
    const ys = [150, 670, 700];
    const { xml, tables } = await word({
      content: [
        strokedGrid([200, 300, 400], ys),
        "100 150 m 100 700 l S 100 150 m 200 150 l S 100 700 m 200 700 l S",
        ...Array.from({ length: 40 }, (_, k) =>
          words(106, 688 - 13 * k, `line ${k} of it`),
        ),
        words(206, 680, "One"),
        words(306, 680, "Two"),
        words(206, 400, "Three"),
        words(306, 400, "Four"),
        words(100, 110, "Under the table"),
      ].join("\n"),
    });
    expect(tables[0]!.rows.map((r) => r.cells[0]!.merge)).toEqual([
      "start",
      "on",
    ]);
    const under = /w:before="(\d+)"/.exec(xml.split("</w:tbl>")[1]!)!;
    expect(Number(under[1])).toBeGreaterThan(500);
  });

  it("is asked for once, by the number of the page that draws it", async () => {
    let asked = 0;
    const { tables } = await word(
      { content: `${FORM_LINES}\n${FORM}` },
      {
        extractFlow: async (pdf) => {
          const flow = await flowStandIn(pdf);
          return {
            ...flow,
            readTables: (rules) => {
              asked += 1;
              expect([...rules.keys()]).toEqual([1]);
              return flow.readTables!(rules);
            },
          };
        },
      },
    );
    expect([asked, tables.length]).toEqual([1, 1]);
  });
});

describe("PDF to Word, when something is wrong with a drawn table", () => {
  const page = { content: `${FORM_LINES}\n${FORM}` };

  it.each([
    [
      "reading it fails",
      () => {
        throw new TypeError("a fault in the reading");
      },
    ],
    [
      "the file would fail the check before delivery",
      async (
        rules: ReadonlyMap<number, PageRules>,
        flow: Awaited<ReturnType<typeof flowStandIn>>,
      ) => {
        const read = await flow.readTables!(rules);
        // A row whose cell stands in a column the table does not have.
        return {
          ...read,
          pages: read.pages.map((p) => ({
            ...p,
            tables: p.tables!.map((row) =>
              row?.ruled?.row === 1 ? { ...row, col: [0, 0, 2] } : row,
            ),
          })),
        };
      },
    ],
  ])("%s: the file is the one the words alone make", async (_, broken) => {
    let asked = 0;
    const { xml } = await word(page, {
      extractFlow: async (pdf) => {
        const flow = await flowStandIn(pdf);
        return {
          ...flow,
          readTables: async (rules) => {
            asked += 1;
            return broken(rules, flow);
          },
        };
      },
    });
    expect(asked).toBe(1);
    expect(xml).toBe((await word(page, wordsAlone)).xml);
    // The control: unbroken, it is another file.
    expect(xml).not.toBe((await word(page)).xml);
  });

  it("an attempt that was stopped stays stopped", async () => {
    await expect(
      word(page, {
        extractFlow: async (pdf) => ({
          ...(await flowStandIn(pdf)),
          readTables: () => Promise.reject(new AttemptAbortedError()),
        }),
      }),
    ).rejects.toThrow(AttemptAbortedError);
  });
});

describe("PDF to Word, the colours of a drawn table's cells", () => {
  /** What fills the first row, under white words; the lines stand over it. */
  const headed = (fill: string) => ({
    content: [
      fill,
      `0 G ${strokedGrid(XS, YS)}`,
      `1 g ${words(106, 676, "Name")} ${words(206, 676, "Town")} ${words(306, 676, "Wages")} 0 g`,
      ...[0, 1].flatMap((r) =>
        XS.slice(1).map((_, c) =>
          words(XS[c]! + 6, 646 - 30 * r, `r${r}c${c}`),
        ),
      ),
    ].join("\n"),
  });
  const DARK = "0 .2 .4 rg 100 660 300 30 re f";
  const fills = (t: Tbl) => t.rows.map((r) => r.cells.map((c) => c.fill));
  const NONE = [undefined, undefined, undefined];
  /** The colours the words of a row are written in, "auto" for Word's own. */
  const inks = (t: Tbl, row: number) =>
    t.rows[row]!.cells.flatMap((c) =>
      c.blocks.flatMap((b) =>
        b.kind === "p" ? b.runs.map((r) => r.color ?? "auto") : [],
      ),
    );

  it("keeps white words on their dark heading", async () => {
    const { tables } = await word(headed(DARK));
    expect(fills(tables[0]!)).toEqual([
      ["003366", "003366", "003366"],
      NONE,
      NONE,
    ]);
    expect(inks(tables[0]!, 0)).toEqual(["FFFFFF", "FFFFFF", "FFFFFF"]);
    expect(inks(tables[0]!, 1)).toEqual(["auto", "auto", "auto"]);
  });

  it("never writes white words on a white cell", async () => {
    // Half of each cell is dark, so the cell has no colour. The words on that
    // half bring it with them (until later on 2026-12-27: Word's own colour).
    const halves = XS.slice(1)
      .map((_, c) => `0 .2 .4 rg ${XS[c]} 660 50 30 re f`)
      .join("\n");
    const { tables } = await word(headed(halves));
    expect(fills(tables[0]!)).toEqual([NONE, NONE, NONE]);
    const runs = tables[0]!.rows[0]!.cells.flatMap((c) =>
      c.blocks.flatMap((b) => (b.kind === "p" ? b.runs : [])),
    );
    expect(runs.map((r) => [r.color, r.shade])).toEqual(
      XS.slice(1).map(() => ["FFFFFF", "003366"]),
    );
    // Dark to the middle of each word: there is no one colour to bring.
    const cut = XS.slice(1)
      .map((_, c) => `0 .2 .4 rg ${XS[c]} 660 18 30 re f`)
      .join("\n");
    const half = await word(headed(cut));
    expect(inks(half.tables[0]!, 0)).toEqual(["auto", "auto", "auto"]);
    // White words on white paper are not seen in the PDF either. Until later
    // on 2026-12-27 they were written in white; now in a colour that is seen.
    const paper = await word(headed("1 g 100 660 300 30 re f"));
    expect(fills(paper.tables[0]!)).toEqual([NONE, NONE, NONE]);
    expect(inks(paper.tables[0]!, 0)).toEqual(["auto", "auto", "auto"]);
  });

  it("fills every row of a merged cell", async () => {
    const { tables } = await word({
      content: `.9 .95 1 rg 100 600 100 60 re f 0 g\n${FORM_LINES}\n${FORM}`,
    });
    const own = tables[0]!.rows.map((r) => [
      r.cells[0]!.merge,
      r.cells[0]!.fill,
    ]);
    expect(own).toEqual([
      [undefined, undefined],
      ["start", "E6F2FF"],
      ["on", "E6F2FF"],
    ]);
  });
});

describe("PDF to Word, a page whose lines are no table", () => {
  const prose = (x: number, top: number, n: number) =>
    Array.from({ length: n }, (_, k) =>
      words(x, top - 12 * k, "one two three four five six", 8),
    ).join("\n");
  const pages: [string, string, boolean][] = [
    [
      "a frame around two columns",
      `${strokedGrid([90, 250, 410], [400, 670, 690])}\n${prose(100, 650, 14)}\n${prose(260, 650, 14)}\n${words(100, 676, "Left")}\n${words(260, 676, "Right")}`,
      true,
    ],
    [
      "a chart",
      `${strokedGrid(XS, YS)}\n0 0 1 rg 130 600 30 75 re f 230 600 30 45 re f\n${words(106, 676, "High")}\n${words(106, 646, "Low")}\n${words(206, 676, "Low")}`,
      true,
    ],
    [
      "an empty grid with a caption",
      `${strokedGrid(XS, YS)}\n${words(100, 580, "Nothing in it")}`,
      true,
    ],
    [
      "rules between rows only",
      `${YS.map((y) => `100 ${y} m 400 ${y} l S`).join("\n")}\n${FORM}`,
      false,
    ],
  ];
  it.each(pages)(
    "%s: the file is the one it was",
    async (_, content, lined) => {
      const pdf = await drawnPdf({ content });
      // The page reader did see lines, so it was the finder that refused.
      const scan = await scanPdfPages(pdf.slice(), { picturesOnly: true });
      expect(scan.pages[0]!.rules !== undefined).toBe(lined);
      expect((await word(pdf)).xml).toBe((await word(pdf, wordsAlone)).xml);
    },
  );
});

describe("PDF to Word, a drawn table over the size limit", () => {
  // Lines of many colours cost the most: 30 rows, each of its own.
  const ys = Array.from({ length: 31 }, (_, k) => 720 - 20 * k);
  const content = [
    "0 .2 .4 rg 100 700 300 20 re f 0 g",
    ...ys.map(
      (y, k) => `${(k % 10) / 10} ${(k % 7) / 10} 0 RG 100 ${y} m 400 ${y} l S`,
    ),
    ...XS.map((x) => `0 G ${x} ${ys.at(-1)} m ${x} ${ys[0]} l S`),
    ...ys
      .slice(1)
      .flatMap((y, r) =>
        XS.slice(1).map((_, c) => words(XS[c]! + 6, y + 6, `r${r}c${c}`)),
      ),
  ].join("\n");
  const limited = async (maxOutputBytes: number) =>
    word({ content }, { limits: { maxOutputBytes } });

  it("loses its own lines first, then all that was added for it, never a word", async () => {
    // Until the review of 2026-12-27 the places and the typefaces of the
    // whole document went before the table did, and did not come back when
    // the table went as well.
    const free = await word({ content });
    const inks = (t: Tbl) =>
      t.rows.flatMap((r) => r.cells.flatMap((c) => (c.borders ? [1] : [])));
    expect(inks(free.tables[0]!).length).toBeGreaterThan(50);
    const seen: string[] = [];
    let size = free.run.output.byteLength;
    for (let k = 0; k < 8 && !seen.includes("tabs"); k++) {
      const { run, tables, text, xml } = await limited(size - 1);
      expect(run.output.byteLength).toBeLessThan(size);
      expect(sorted(text)).toEqual(sorted(free.text));
      const [table] = tables;
      const step = !table
        ? "tabs"
        : table.rows[0]!.height === undefined
          ? "words"
          : "plain";
      if (step === "plain") {
        expect(inks(table!)).toEqual([]);
        expect(table!.rows).toHaveLength(30);
        expect(table!.borders!.top!.color).toBe("BFBFBF");
        // The colours of its cells stay: white words may stand on them.
        expect(table!.rows[0]!.cells.map((c) => c.fill)).toEqual([
          "003366",
          "003366",
          "003366",
        ]);
      } else {
        const without = await word(
          { content },
          { ...wordsAlone, limits: { maxOutputBytes: size - 1 } },
        );
        expect(xml).toBe(without.xml);
      }
      size = run.output.byteLength;
      if (seen.at(-1) !== step) seen.push(step);
    }
    expect(seen).toEqual(["plain", "words", "tabs"]);
  });

  it("says so when a table came as lines of text", async () => {
    // No table by its words alone, so all of it is lost with its lines.
    const form = { content: `${FORM_LINES}\n${FORM}` };
    const whole = await word(form);
    expect(whole.run.coverage.tablesAsTextForSize).toBe(0);
    let after = whole;
    for (let k = 0; k < 6 && after.tables.length > 0; k++)
      after = await word(form, {
        limits: { maxOutputBytes: after.run.output.byteLength - 1 },
      });
    expect(after.xml).toBe((await word(form, wordsAlone)).xml);
    expect(after.run.coverage.tablesAsTextForSize).toBe(1);
  });
});
