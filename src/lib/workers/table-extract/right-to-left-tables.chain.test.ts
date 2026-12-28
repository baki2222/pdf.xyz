/**
 * Extract Tables and PDF to Excel on pages in Arabic, Hebrew, Persian and Urdu
 * (2026-12-27): from poppler's recorded answers, through the worker's own deps,
 * to the CSV and the workbook. The day before, the rightmost column came last,
 * the letters of each word stood back to front, and no figure was a number.
 */
import { describe, expect, it } from "vitest";
import { bboxPages, type BboxLine, drawnWord } from "@/tests/bbox-page";
import {
  partsOf,
  recordedPoppler,
  recordedSheets,
  recordedTables,
} from "@/tests/left-to-right-table-pins";
import {
  rightToLeftPage,
  rightToLeftPages,
  type RightToLeftPage,
} from "@/tests/right-to-left-pages";
import { parseSheetNumber } from "../ooxml/sheet-cells";
import { readXlsxSheet } from "../ooxml/sheet-read";
import {
  PDF_TO_EXCEL_TOOL,
  runPdfOfficeExport,
} from "../pdf-office-export/engine";
import {
  nativePdfOfficeExportDeps,
  resolveNativePdfTextExtractor,
} from "../pdf-text/native";
import { parseCsv, readTablePreview } from "../table-extract-preview";
import { openStatementZip } from "../statement-files";

/** Signs of direction, and the tatweel poppler never prints. */
const HIDDEN = /[\u0000\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
/** Marks beside a number's own signs, or round the whole of it. */
const MARKED_NUMBER =
  /\u200f[-+/#$€£₪%\u066a±\u2212]\u200f|\u200e[^\p{L}\s\u200e]{2,40}\u200e/gu;
const SHEET = "xl/worksheets/sheet1.xml";
const FROM_RIGHT = /<sheetView rightToLeft="1" workbookViewId="0"\/>/;

/** The first heading of each recorded table, and how many it has. */
const HEADINGS: Record<string, number> = {
  رقم: 4,
  "מס'": 4,
  نمبر: 4,
  ردیف: 4,
  الصنف: 3,
  מוצר: 3,
  چیز: 3,
};
/** The table as it was typed: four rows in each of them. */
function typedTable({ typed }: RightToLeftPage): string[][] {
  const start = typed.findIndex((text) => text in HEADINGS);
  if (start < 0) return [];
  const columns = HEADINGS[typed[start]!]!;
  return Array.from({ length: 4 }, (_, r) =>
    typed.slice(start + r * columns, start + (r + 1) * columns),
  );
}
/**
 * Cells whose letters are drawn over each other, so that nothing says which
 * comes first (`../pdf-text/reading-recordings.test.ts` lists them too). They
 * are in their place with their letters in another order; one that comes out
 * right must leave this list.
 */
const OVERLAP: Record<string, readonly string[]> = {
  "chrome-persian-invoice": [
    "شرح",
    "خدمات طراحی UI/UX",
    "میزبانی ۱۲ ماهه",
    "پشتیبانی ۲۴/۷",
  ],
};
const lettersOf = (text: string) =>
  [...text.replace(/\s/g, "")].sort().join("");
/** `read` with each of those cells as typed, if it holds the same letters. */
const asTyped = (name: string, read: string[][], typed: string[][]) =>
  read.map((row, r) =>
    row.map((cell, c) => {
      const want = typed[r]?.[c] ?? "";
      if (!OVERLAP[name]?.includes(want)) return cell;
      expect(cell, "comes out right now: take it off the list").not.toBe(want);
      return lettersOf(cell) === lettersOf(want) ? want : cell;
    }),
  );
const withTable = rightToLeftPages().filter((p) => typedTable(p).length > 0);

const sheetOf = async (xlsx: Uint8Array) =>
  (await readXlsxSheet(xlsx)).rows.map(({ cells }) => {
    const row: string[] = [];
    for (const { column, value } of cells) row[column] = value;
    return Array.from(row, (value) => value ?? "");
  });
const stored = (text: string) => parseSheetNumber(text)?.value ?? text;

describe("a table that reads from the right", () => {
  it("HEALTH: recorded from three programs in four languages", () => {
    expect(withTable.length).toBeGreaterThanOrEqual(8);
    expect(new Set(withTable.map((p) => p.madeBy)).size).toBe(3);
    expect(new Set(withTable.map((p) => p.language)).size).toBe(4);
  });

  it.each(withTable.map((p) => p.name))(
    "%s: its rightmost column is the first of the CSV, the preview and the workbook",
    async (name) => {
      const page = rightToLeftPage(name);
      const table = typedTable(page);
      const { run, parts } = await recordedTables(page.xhtml);
      if (!run.ok) throw new Error(run.kind);
      const rows = parseCsv(parts!["table-1.csv"]!);
      const start = rows.findIndex((row) => row[0] === table[0]![0]);
      expect(asTyped(name, rows.slice(start, start + 4), table)).toEqual(table);
      expect(parts![`tables.xlsx/${SHEET}`]).toMatch(FROM_RIGHT);
      const { tables } = await readTablePreview(run.output);
      expect(tables[0]).toMatchObject({ rightToLeft: true });
      expect(tables[0]!.rows[0]).toEqual(rows[0]);
    },
  );

  it.each(withTable.map((p) => p.name))(
    "%s: and of PDF to Excel's sheet, its figures numbers",
    async (name) => {
      const page = rightToLeftPage(name);
      const table = typedTable(page);
      const { run, parts, asked } = await recordedSheets({
        layout: page.layout,
        bbox: page.xhtml,
      });
      if (!run.ok) throw new Error(run.kind);
      const rows = await sheetOf(run.output);
      const start = rows.findIndex((row) => row[0] === table[0]![0]);
      expect(asTyped(name, rows.slice(start, start + 4), table)).toEqual(
        table.map((row) => row.map(stored)),
      );
      expect(parts![SHEET]).toMatch(FROM_RIGHT);
      expect(asked).toEqual(["layout", "bbox"]);
    },
  );

  it.each(rightToLeftPages().map((p) => p.name))(
    "%s: no sign of direction reaches a cell",
    async (name) => {
      const { xhtml, layout } = rightToLeftPage(name);
      expect(layout, "CONTROL: poppler's own text has them").toMatch(HIDDEN);
      const sheets = await recordedSheets({ layout, bbox: xhtml });
      const tables = await recordedTables(xhtml);
      expect(sheets.parts).not.toBeNull();
      for (const [part, text] of Object.entries(tables.parts ?? {}))
        expect(HIDDEN.test(text), part).toBe(false);
      // Until 2026-12-28 none was in PDF to Excel's either. Now a number that
      // Excel would draw otherwise than the page has them, in text alone.
      for (const [part, text] of Object.entries(sheets.parts!)) {
        const rest = text.replace(MARKED_NUMBER, "");
        expect(HIDDEN.test(rest), part).toBe(false);
      }
    },
  );

  it("the lines around the table are in PDF to Excel's sheet as typed", async () => {
    const page = rightToLeftPage("chrome-hebrew-invoice");
    const { run } = await recordedSheets({
      layout: page.layout,
      bbox: page.xhtml,
    });
    if (!run.ok) throw new Error(run.kind);
    const lines = (await sheetOf(run.output)).map((row) => row.join(" "));
    for (const typed of page.typed.slice(0, 5)) expect(lines).toContain(typed);
  });
});

/** Three columns, each cell by its left edge: the first is at the right. */
const line = (...cells: string[]): BboxLine =>
  cells.map((text, c) => [[450, 300, 100][c]!, text] as const);
const word = drawnWord;
const HEAD = line(word("פריט"), word("כמות"), word("מחיר"));
const FIRST = [
  HEAD,
  line(word("כיסא"), "4", "49.90"),
  line(word("שולחן"), "1", "219.00"),
  line(word("מנורה"), "2", "25.00"),
];
/** The table goes on, and this page has no letter on it. */
const FIGURES = [
  line("7001", "3", "12.50"),
  line("7002", "5", "80.00"),
  line("7003", "6", "7.25"),
];
const ENGLISH = [
  [
    [72, "Item"],
    [250, "Count"],
    [450, "Price"],
  ],
  [
    [72, "Chair"],
    [250, "4"],
    [450, "49.90"],
  ],
  [
    [72, "Table"],
    [250, "1"],
    [450, "219.00"],
  ],
  [
    [72, "Lamp"],
    [250, "2"],
    [450, "25.00"],
  ],
] as const satisfies readonly BboxLine[];
/** `-layout` text for them; of a turned page only its letters are looked at. */
const LAYOUT_HEBREW = "\u202bפריט\u202c   \u202bכמות\u202c\n";
const LAYOUT_ENGLISH =
  "Item     Count     Price\nChair    4         49.90\nTable    1         219.00\n";

describe("a table over pages", () => {
  it("a page of figures alone goes on from the side of the page before", async () => {
    const xhtml = bboxPages(FIRST, FIGURES);
    const { parts } = await recordedTables(xhtml, { combine: true });
    const rows = parseCsv(parts!["tables.csv"]!).filter((row) => row[0]);
    expect(rows.slice(-6)).toEqual([
      ["כיסא", "4", "49.90"],
      ["שולחן", "1", "219.00"],
      ["מנורה", "2", "25.00"],
      ["7001", "3", "12.50"],
      ["7002", "5", "80.00"],
      ["7003", "6", "7.25"],
    ]);
    expect(parts![`tables.xlsx/${SHEET}`]).toMatch(FROM_RIGHT);
    const { run } = await recordedSheets({
      layout: `${LAYOUT_HEBREW}\f7003 6 7.25\n\f`,
      bbox: xhtml,
    });
    if (!run.ok) throw new Error(run.kind);
    expect((await sheetOf(run.output)).at(-1)).toEqual(["7003", "6", "7.25"]);
  });

  it("figures after an English page keep their side", async () => {
    const { parts } = await recordedTables(bboxPages(ENGLISH, FIGURES, FIRST));
    expect(parseCsv(parts!["table-2.csv"]!)[0]).toEqual(["12.50", "3", "7001"]);
  });

  it("each sheet opens from its own page's side, one sheet from that of most rows", async () => {
    const tables = await recordedTables(bboxPages(ENGLISH, FIRST));
    const sheet = (n: number) =>
      tables.parts![`tables.xlsx/xl/worksheets/sheet${n}.xml`]!;
    expect(sheet(1)).not.toContain("sheetView");
    expect(sheet(2)).toMatch(FROM_RIGHT);
    expect(parseCsv(tables.parts!["table-1.csv"]!)[0]![0]).toBe("Item");

    const both = {
      layout: `${LAYOUT_ENGLISH}\f${LAYOUT_HEBREW}\f`,
      bbox: bboxPages(ENGLISH, FIRST),
    };
    const paged = await recordedSheets(both, true);
    expect(paged.parts![SHEET]).not.toContain("sheetView");
    expect(paged.parts!["xl/worksheets/sheet2.xml"]).toMatch(FROM_RIGHT);
    expect((await recordedSheets(both)).parts![SHEET]).toMatch(FROM_RIGHT);
    const mostlyEnglish = await recordedSheets({
      layout: `${LAYOUT_ENGLISH}\f${LAYOUT_ENGLISH}\f${LAYOUT_HEBREW}\f`,
      bbox: bboxPages(ENGLISH, ENGLISH, FIRST),
    });
    expect(mostlyEnglish.parts![SHEET]).not.toContain("sheetView");
  });
});

describe("what is not turned", () => {
  it("an English table with a Hebrew name keeps its columns, and loses the signs", async () => {
    const lines = ENGLISH.map((cells, r) =>
      r === 2
        ? ([[72, `\u202b${word("דוד")}\u202c`], ...cells.slice(1)] as BboxLine)
        : cells,
    );
    const { parts } = await recordedTables(bboxPages(lines));
    const rows = parseCsv(parts!["table-1.csv"]!);
    expect(rows[0]).toEqual(["Item", "Count", "Price"]);
    expect(rows[2]).toEqual(["דוד", "1", "219.00"]);
    expect(parts![`tables.xlsx/${SHEET}`]).not.toContain("sheetView");
  });

  it("an English page and a page of figures in a Hebrew document lose their signs of direction too", async () => {
    const marked = (lines: readonly BboxLine[]) =>
      lines.map((cells) =>
        cells.map(([x, text]) => [x, `\u200e${text}\u200f`] as const),
      );
    const xhtml = bboxPages(FIRST, marked(FIGURES), marked(ENGLISH));
    const pages = [
      LAYOUT_HEBREW,
      "7001   3   12.50\n",
      LAYOUT_ENGLISH.replaceAll("Chair", "\u202aChair\u202c"),
    ];
    expect(xhtml).toMatch(HIDDEN);
    const sheets = await recordedSheets(
      { layout: pages.map((page) => `${page}\f`).join(""), bbox: xhtml },
      true,
    );
    const tables = await recordedTables(xhtml);
    expect(sheets.parts!["xl/worksheets/sheet3.xml"]).toContain("Chair");
    expect(tables.parts!["table-3.csv"]).toContain("Chair");
    for (const parts of [sheets.parts!, tables.parts!])
      for (const [part, text] of Object.entries(parts))
        expect(HIDDEN.test(text), part).toBe(false);
  });

  it("PowerPoint's text, which only says why a job failed, is read once, as before", async () => {
    const { layout, xhtml } = rightToLeftPage("chrome-hebrew-invoice");
    const { asked, seams } = recordedPoppler({ layout, bbox: xhtml });
    const { extract } = nativePdfOfficeExportDeps({}, seams);
    expect((await extract!(new Uint8Array([1]))).text).toMatch(HIDDEN);
    expect(asked).toEqual(["layout"]);
  });

  it("the text the AI tools read is as before", async () => {
    const { layout, xhtml } = rightToLeftPage("chrome-hebrew-invoice");
    const { asked, seams } = recordedPoppler({ layout, bbox: xhtml });
    const read = resolveNativePdfTextExtractor({}, seams)!;
    const { text } = await read(new Uint8Array([1]));
    // Poppler's own words in its own order, signs of direction and all.
    const words = (all: string) => all.split(/\s+/).filter(Boolean);
    expect(words(text)).toEqual(words(layout));
    expect(asked).toEqual(["layout"]);
  });

  it("without the reader of its own, PDF to Excel still reads the page", async () => {
    const { seams } = recordedPoppler({ layout: LAYOUT_ENGLISH });
    const { extract } = nativePdfOfficeExportDeps({}, seams);
    const run = await runPdfOfficeExport(
      PDF_TO_EXCEL_TOOL,
      new Uint8Array([1]),
      { extract: extract! },
    );
    if (!run.ok) throw new Error(run.kind);
    expect((await partsOf(run.output))[SHEET]).toContain("Chair");
  });
});

describe("a bank statement that reads from the right", () => {
  it("has its dates first and opens from the right", async () => {
    const row = (...cells: string[]): BboxLine =>
      cells.map((text, c) => [[480, 330, 200, 80][c]!, text] as const);
    const xhtml = bboxPages([
      row(word("תאריך"), word("תיאור"), word("חובה"), word("יתרה")),
      row("2026-01-05", word("שכירות"), "100.00", "900.00"),
      row("2026-01-09", word("חשמל"), "50.00", "850.00"),
      row("2026-01-12", word("מים"), "25.00", "825.00"),
    ]);
    const { run, parts } = await recordedTables(xhtml, { statement: true });
    if (!run.ok) throw new Error(run.kind);
    expect(run.findings.statement).toMatchObject({ payments: 3 });
    expect(parseCsv(parts!["tables.csv"]!)[1]).toEqual([
      "2026-01-05",
      "שכירות",
      "100.00",
      "900.00",
    ]);
    expect(parts![`tables.xlsx/${SHEET}`]).toMatch(FROM_RIGHT);
    const { preview } = await openStatementZip(run.output, "Transactions");
    expect(preview.rightToLeft).toBe(true);
  });
});
