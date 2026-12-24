// @vitest-environment node
/**
 * `./docx-table-columns` (audit wave 9, pdf-to-word, 2026-12-23): how wide a
 * Word table's columns are, and which cells sit at the right. Until then the
 * last column was exactly as wide as its text, and Word cut the amounts of an
 * ordinary invoice in the middle.
 *
 * The numbers here are points on the PDF's page. What Word does with them was
 * read in desktop Word 16 through COM and from its own PDF export (invoice,
 * quarterly, long descriptions, a heading over two columns, two pages, a
 * landscape page of twelve figures and an A0 poster, each in Arial, Times New
 * Roman and Courier New): no figure cut. In the quarterly table, read from the
 * exported PDF, right edges were within 0.2 points of the source's.
 */
import { describe, expect, it } from "vitest";
import * as captures from "@/tests/poppler-samples";
import * as imageCaptures from "@/tests/poppler-samples-image";
import { flowText, type FlowPiece } from "../pdf-text/flow";
import { parseBboxFlow } from "../pdf-text/parse";
import { docxDocumentOf, docxPageOf, type DocxTableBlock } from "./docx-layout";
import { docxPackage } from "./docx-package";
import { docxLayoutProblems, readDocxStructure } from "./docx-structure";
import {
  CELL_MARGIN_PT,
  cellLines,
  isSideways,
  MIN_CELL_MARGIN_PT,
  MIN_LETTER_HALF_POINTS,
  scaledStyle,
  tableLayout,
  WIDTH_SLACK,
  wordWidth,
  type CellGeometry,
} from "./docx-table-columns";
import type { PdfPageScan } from "./page-scan";

const A4_TEXT = 451;

/** A cell of one word drawn from x0 to x1, 10 points tall. */
const cell = (
  column: number,
  text: string,
  x0: number,
  x1: number,
  words = [text],
): CellGeometry => ({
  column,
  text,
  lines: [
    {
      x0,
      x1,
      height: 10,
      width: x1 - x0,
      word: Math.max(...words.map((w) => (w.length / text.length) * (x1 - x0))),
    },
  ],
});
const spansOf = (rows: readonly (readonly CellGeometry[])[]) => {
  const out: [number, number][] = [];
  for (const row of rows)
    for (const c of row) {
      const at = (out[c.column] ??= [Infinity, -Infinity]);
      at[0] = Math.min(at[0], c.lines[0]!.x0);
      at[1] = Math.max(at[1], c.lines[0]!.x1);
    }
  return out;
};
const layoutOf = (rows: CellGeometry[][], width = A4_TEXT) =>
  tableLayout(spansOf(rows), rows, width);
const total = (columns: readonly number[]) =>
  columns.reduce((s, w) => s + w, 0);
/** Column k's text area on the PDF's page: its left and right, points. */
const placeOf = (
  layout: ReturnType<typeof tableLayout>,
  k: number,
  left: number,
) => {
  const before = total(layout.columns.slice(0, k)) / 20;
  return [
    left + before,
    left + before + (layout.columns[k]! - 2 * layout.cellMargin) / 20,
  ];
};

/** An invoice: a left-aligned column, then three right-aligned ones. */
const INVOICE = [
  [
    cell(0, "Item", 50, 80),
    cell(1, "Qty", 233, 250),
    cell(2, "Rate", 316, 340),
    cell(3, "Amount", 409, 450),
  ],
  [
    cell(0, "Consulting", 50, 102),
    cell(1, "10", 238, 250),
    cell(2, "120.00", 306, 340),
    cell(3, "1,200.00", 407, 450),
  ],
  [
    cell(0, "Hosting", 50, 87),
    cell(1, "1", 244, 250),
    cell(2, "9.50", 319, 340),
    cell(3, "12,863.00", 401, 450),
  ],
];

describe("tableLayout: where a column's boundary goes", () => {
  it("right-aligned columns end at their own right edge, one margin after it, and their cells are right-aligned", () => {
    const layout = layoutOf(INVOICE, 1000);
    expect(layout.right).toEqual([
      [false, true, true, true],
      [false, true, true, true],
      [false, true, true, true],
    ]);
    // The text of column 0 starts at 50; the others end at 250, 340, 450
    // (the last a slack wider: its widest text needs it).
    expect(placeOf(layout, 1, 50)[1]).toBeCloseTo(250, 0);
    expect(placeOf(layout, 2, 50)[1]).toBeCloseTo(340, 0);
    expect(placeOf(layout, 3, 50)[1]).toBeCloseTo(450, 0);
  });

  it("left-aligned columns start exactly where they did: the distance between two columns' starts, whole twips", () => {
    const rows = ["Region", "North", "South"].map((name, r) => [
      cell(0, name, 72, 100 + r),
      cell(1, "12", 200, 212 + r * 5),
      cell(2, "13", 280.25, 292 + r * 5),
      cell(3, "14", 360, 372 + r * 5),
    ]);
    const layout = layoutOf(rows);
    expect(layout.right.flat().some(Boolean)).toBe(false);
    expect(layout.columns.slice(0, 3)).toEqual([2560, 1605, 1595]);
  });

  it("between a left-aligned and a right-aligned column the boundary is the middle of the white", () => {
    const layout = layoutOf(INVOICE, 1000);
    // Column 0's text ends at 102, column 1's starts at 233.
    expect(layout.columns[0]! / 20).toBeCloseTo(
      (102 + 233) / 2 - (50 - CELL_MARGIN_PT),
      1,
    );
  });

  it("figures of one width, flush at both edges, are left-aligned as they were", () => {
    const layout = layoutOf([
      [cell(0, "A", 50, 60), cell(1, "120.00", 200, 234)],
      [cell(0, "B", 50, 60), cell(1, "140.00", 200, 234)],
      [cell(0, "C", 50, 60), cell(1, "420.00", 200, 234)],
    ]);
    expect(layout.right.flat().some(Boolean)).toBe(false);
  });

  it("a column that shares neither edge (centred) is laid out from its leftmost text", () => {
    const layout = layoutOf([
      [cell(0, "A", 50, 60), cell(1, "120", 200, 220), cell(2, "x", 300, 306)],
      [cell(0, "B", 50, 60), cell(1, "1", 207, 213), cell(2, "x", 300, 306)],
      [
        cell(0, "C", 50, 60),
        cell(1, "12000", 193, 227),
        cell(2, "x", 300, 306),
      ],
    ]);
    expect(layout.right.flat().some(Boolean)).toBe(false);
    expect(placeOf(layout, 1, 50)[0]).toBeCloseTo(193, 1);
  });

  it("a right edge a point apart is one edge (a program that kerned “Total” when it measured, not when it drew); half a digit apart is not", () => {
    const with_ = (x1: number) =>
      layoutOf([
        [cell(0, "A", 50, 60), cell(1, "Amount", 409, 450)],
        [cell(0, "B", 50, 60), cell(1, "1,200.00", 407, 450)],
        [cell(0, "C", 50, 60), cell(1, "Total", 427, x1)],
      ]);
    expect(with_(451.3).right.map((r) => r[1])).toEqual([true, true, true]);
    // The figures keep THEIR edge, not the one furthest right.
    expect(placeOf(with_(451.3), 1, 50)[1]).toBeCloseTo(450, 0);
    expect(with_(453).right.map((r) => r[1])).toEqual([false, false, false]);
  });

  it("a heading set its own way over right-aligned figures: they are right-aligned all the same, and it goes to the side it is nearer to", () => {
    const with_ = (x0: number, x1: number) =>
      layoutOf([
        [cell(0, "Item", 50, 70), cell(1, "Price", x0, x1)],
        [cell(0, "A", 50, 60), cell(1, "1,200.00", 257, 300)],
        [cell(0, "B", 50, 60), cell(1, "9.50", 279, 300)],
      ]);
    // Centred over them: nearer the figures' edge than the column's start.
    expect(with_(250, 290).right.map((r) => r[1])).toEqual([true, true, true]);
    // Far to the left of them: it stays at the left.
    expect(with_(180, 220).right.map((r) => r[1])).toEqual([false, true, true]);
  });

  it("two cells in one slot are one line of text with a tab between: the column holds Word's half-inch stop and is not right-aligned", () => {
    const rows = [
      [cell(0, "A", 50, 60), cell(1, "Q1", 200, 213), cell(1, "Q2", 220, 260)],
      [cell(0, "B", 50, 60), cell(1, "12", 201, 213), cell(1, "13", 248, 260)],
      [cell(0, "C", 50, 60), cell(1, "1", 207, 213), cell(1, "1", 254, 260)],
    ];
    const layout = layoutOf(rows);
    expect(layout.right.flat().some(Boolean)).toBe(false);
    // "Q1" is 13 wide, the stop is at 36, "Q2" is 40 wide.
    expect(layout.columns[1]! / 20).toBeCloseTo(
      (36 + 40) * (1 + WIDTH_SLACK) + 2 * CELL_MARGIN_PT,
      1,
    );
  });
});

describe("tableLayout: every column holds its widest line", () => {
  it("the last column is its widest text, both margins and the slack — not its own span", () => {
    const layout = layoutOf(INVOICE, 1000);
    const [x0, x1] = spansOf(INVOICE)[3]!;
    expect(layout.cellMargin).toBe(108);
    for (const [k, [left, right]] of spansOf(INVOICE).entries())
      expect(layout.columns[k]! / 20, `column ${k}`).toBeGreaterThanOrEqual(
        (right - left) * (1 + WIDTH_SLACK) + 2 * CELL_MARGIN_PT - 0.05,
      );
    // Control: the width the column had until 2026-12-23 is under it.
    expect(x1 - x0).toBeLessThan(layout.columns[3]! / 20 - 10);
  });

  it("a column whose neighbour starts too close is widened, and the ones after it keep their place while there is white to take", () => {
    const rows = [0, 1, 2].map((r) => [
      cell(0, "ABCDEFGH", 50, 100),
      cell(1, "x", 103, 109 + r),
      cell(2, "y", 200, 206 + r),
    ]);
    const layout = layoutOf(rows);
    expect(layout.columns[0]! / 20).toBeGreaterThanOrEqual(50 * 1.02 + 10.75);
    expect(placeOf(layout, 2, 50)[0]).toBeCloseTo(200, 1);
  });

  it("the width is the font Word uses where that is known: a condensed font set in Arial is measured in Arial, at the half point its size is rounded to", () => {
    const piece = (text: string, x0: number, x1: number): FlowPiece => ({
      text,
      box: [x0, 100, x1, 110],
    });
    const arial = { typeface: "Arial", halfPoints: 20 };
    // 1,200.00: six digits of .556 em and two marks of .278, at 10 points.
    expect(wordWidth("1,200.00", arial)).toBeCloseTo(38.92, 1);
    expect(wordWidth("1,200.00", { ...arial, halfPoints: 21 })).toBeCloseTo(
      40.87,
      1,
    );
    const [line] = cellLines([piece("1,200.00", 400, 431)], [arial]);
    expect(line!.x1 - line!.x0).toBe(31);
    expect(line!.width).toBeCloseTo(38.92, 1);
    // A family it has no advances for: the PDF's own width.
    expect(wordWidth("1,200.00", { ...arial, typeface: "Georgia" })).toBeNull();
    expect(
      cellLines([piece("1,200.00", 400, 431)], [{ typeface: "Georgia" }])[0]!
        .width,
    ).toBe(31);
    // No name and no size is Word's own default (Aptos 12, read in Word),
    // measured in Arial; a letter those faces cannot draw is the PDF's width.
    expect(wordWidth("12", null)).toBeCloseTo(13.34, 2);
    expect(wordWidth("মোট", null)).toBeNull();
  });

  it("a sign or a Latin letter the standard fonts' tables lack does not leave its figure unmeasured (Word 16 cut “−1,190,190.12” in a condensed font)", () => {
    const arial = { typeface: "Arial", halfPoints: 20 };
    const digits = wordWidth("1,190,190.12", arial)!;
    // Arial's own "−" is 0.584 em, its "₹" 0.556: a little over, not an em.
    for (const text of ["−1,190,190.12", "₹1,190,190.12"]) {
      const width = wordWidth(text, arial)!;
      expect(width, text).toBeGreaterThanOrEqual(digits + 5.84);
      expect(width, text).toBeLessThan(digits + 8);
    }
    // "₩" and "₨" are the wide ones: 0.944 and 1.164 em.
    expect(wordWidth("₩", arial)!).toBeGreaterThan(9.44);
    expect(wordWidth("₨", arial)!).toBeGreaterThan(11.64);
    // A narrow no-break space between groups; an accent; a stroke; a letter
    // with neither ("ə", 0.556 em).
    expect(wordWidth("1\u202f190", arial)).toBeCloseTo(
      wordWidth("1 190", arial)!,
      5,
    );
    expect(wordWidth("Kč", arial)).toBeCloseTo(wordWidth("Kc", arial)!, 5);
    expect(wordWidth("zł", arial)).toBeCloseTo(wordWidth("zl", arial)!, 5);
    expect(wordWidth("ə", arial)!).toBeGreaterThan(5.56);
    // Other scripts' letters and digits stay the PDF's own width.
    for (const text of ["руб", "১২৩", "合计", "✓"])
      expect(wordWidth(text, arial), text).toBeNull();
    const [line] = cellLines(
      [{ text: "−1,190,190.12", box: [400, 100, 449, 110] }],
      [arial],
    );
    expect(line!.width).toBeGreaterThan(digits + 5.84);
  });

  it("in a table printed sideways a word is as long as its box is tall (Word 16 cut every amount of one in Calibri)", () => {
    // As poppler gives them: 10 points across, their length down the page.
    const word = (text: string, x0: number, length: number): FlowPiece => ({
      text,
      box: [x0, 260, x0 + 10, 260 + length],
    });
    const calibri = [{ typeface: "Calibri", halfPoints: 20 }];
    const amount = word("1,243.50", 721.5, 35.5);
    const pieces = [amount, word("10", 703.5, 10.1), word("Pump", 685.5, 23.7)];
    expect(isSideways(pieces)).toBe(true);
    const [line] = cellLines([amount], calibri, true);
    expect(line).toMatchObject({ width: 35.5, word: 35.5, height: 10 });
    // Controls: upright words, narrow ones among them, and none long enough.
    const upright = (text: string, width: number): FlowPiece => ({
      text,
      box: [100, 100, 100 + width, 112],
    });
    expect(
      isSideways([upright("ill", 7), upright("Pump", 24), upright("Hose", 21)]),
    ).toBe(false);
    expect(isSideways([upright("1", 5), upright("I", 3)])).toBe(false);
    expect(cellLines([amount], calibri)[0]!.width).toBe(10);
  });

  it("a wrapped cell is as wide as its widest line, and its words are read line by line", () => {
    const w = (text: string, x0: number, x1: number, y: number): FlowPiece => ({
      text,
      box: [x0, y, x1, y + 10],
    });
    const lines = cellLines(
      [
        w("Replacement", 160, 215, 100),
        w(" pump", 218, 243, 100),
        w(" assembly", 160, 202, 112),
        w(" for", 205, 218, 112),
      ],
      undefined,
    );
    expect(lines.map((l) => [l.x0, l.x1])).toEqual([
      [160, 243],
      [160, 218],
    ]);
    // A one-word line, then a line that starts further right than it.
    expect(
      cellLines([w("A", 100, 106, 100), w(" word", 120, 140, 112)], undefined),
    ).toHaveLength(2);
  });
});

describe("tableLayout: what gives way when the table is too wide", () => {
  const FULL = [
    [
      cell(0, "Item", 36, 56),
      cell(1, "Text", 100, 120),
      cell(2, "Sum", 541, 559),
    ],
    [
      cell(0, "A-100", 36, 63),
      cell(1, "one two three four five six seven", 100, 400, [
        "one",
        "three",
        "seven",
      ]),
      cell(2, "10,250.00", 515, 559),
    ],
    [
      cell(0, "B-200", 36, 63),
      cell(1, "x", 100, 105),
      cell(2, "9.00", 540, 559),
    ],
  ];

  it("1: the white between the columns — every line still fits, the table is the text area", () => {
    const layout = layoutOf(FULL);
    expect(total(layout.columns)).toBeLessThanOrEqual(A4_TEXT * 20);
    expect(total(layout.columns)).toBeGreaterThan(A4_TEXT * 20 - 3);
    expect(layout.scale).toBe(1);
    expect(layout.columns[1]! / 20).toBeGreaterThanOrEqual(300 * 1.02 + 10.7);
    expect(layout.columns[2]! / 20).toBeGreaterThanOrEqual(44 * 1.02 + 10.7);
  });

  it("3: then lines of words wrap; a figure keeps its whole width", () => {
    const layout = layoutOf(FULL, 300);
    expect(total(layout.columns)).toBeLessThanOrEqual(6000);
    expect(layout.scale).toBe(1);
    expect(layout.columns[1]! / 20).toBeLessThan(300);
    expect(layout.columns[2]! / 20).toBeGreaterThanOrEqual(44 * 1.02 + 10.7);
    // A figure written with a space in it does not wrap at the space.
    const spaced = layoutOf(
      [0, 1, 2].map((r) => [
        cell(0, "a long line of words here", 0, 300, ["words"]),
        cell(1, "1 200 000", 350, 400 - r, ["1", "200", "000"]),
      ]),
      200,
    );
    expect(spaced.columns[1]! / 20).toBeGreaterThanOrEqual(50 * 1.02 + 10.7);
  });

  it("3: one figure with its currency does not wrap either, inside its digits or before the “kr”; a line of words does", () => {
    const with_ = (amount: string) => {
      const parts = amount.split(" ");
      return layoutOf(
        [0, 1, 2].map((r) => [
          cell(0, "a long line of words here", 0, 300, ["words"]),
          cell(1, amount, 350, 430 - r, parts),
        ]),
        200,
      ).columns[1]!;
    };
    const whole = (80 * 1.02 + 2 * CELL_MARGIN_PT) * 20 - 1;
    for (const amount of [
      "1 234 567,89 kr",
      "1 234 567,89 zł",
      "1 234 567,89 Kč",
      "1 234 567,89 Euro",
      "CHF 1 234 567.89",
      "EUR 1,234,567.89",
      "US$ 1,234,567.89",
      "Rs. 12,34,567.00",
      "EUR 1 234 567,89 CR",
      "1 234,50 m²",
      "১,২৩৪.৫০ টাকা",
      "+33 1 42 68 53 00",
      "09:00 - 17:00",
    ])
      expect(with_(amount), amount).toBeGreaterThanOrEqual(whole);
    // Controls: words, and a figure inside a phrase, still wrap.
    for (const text of ["one two three four", "Invoice 12 of March 2026"])
      expect(with_(text), text).toBeLessThan(whole);
    // A short word beside a plain number is a label, not a currency: it
    // wraps, and the table's letters keep their size.
    for (const text of [
      "Jan 2026",
      "Jan 5, 2026",
      "Jan 5 2026",
      "Week 14",
      "Room 112",
      "No. 4",
      "Unit 1.1",
    ])
      expect(with_(text), text).toBeLessThan(whole);
    // A list of numbers is several figures.
    for (const text of [
      "12, 21, 30, 39, 48",
      "12; 21; 30",
      "pp. 12, 14, 18-22",
      "12 21 30 39 48 57 66 75",
    ])
      expect(with_(text), text).toBeLessThan(whole);
  });

  it("3: a year's “Jan 2026” headings, or a column of page numbers, wrap instead of making every letter smaller", () => {
    const arial = { typeface: "Arial", halfPoints: 16 };
    const set = (column: number, text: string, x0: number) => {
      const words = text.split(" ");
      const at = cell(column, text, x0, x0 + wordWidth(text, arial)!);
      at.lines[0]!.word = Math.max(...words.map((w) => wordWidth(w, arial)!));
      return at;
    };
    // An A4 page of 8 points: a row name and twelve months.
    const year = (heading: string) =>
      [heading, "1,137", "2,292", "3,447"].map((text, r) => [
        set(0, r === 0 ? "Account" : "Rent and rates", 40),
        ...Array.from({ length: 12 }, (_, k) => set(k + 1, text, 130 + k * 36)),
      ]);
    expect(layoutOf(year("Jan 2026")).scale).toBe(1);
    // Control: twelve amounts that long do not fit, and do not wrap.
    expect(layoutOf(year("12,345.67")).scale).toBeLessThan(1);
    const pages = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => from + i * 9).join(", ");
    const lists = ["Pumps", "Filters", "Hoses"].map((topic, r) => [
      set(0, topic, 40),
      ...[0, 1, 2].map((k) => set(k + 1, pages(12 + r + k, 12), 200 + k * 200)),
    ]);
    const layout = layoutOf(lists);
    expect(layout.scale).toBe(1);
    expect(total(layout.columns)).toBeLessThanOrEqual(A4_TEXT * 20);
  });

  it("2: the cells' margins give way before words do, when that alone keeps every line whole", () => {
    // A year's table of an A4 page: a label and twelve months, 7.5 points.
    const year = (label: number) =>
      [0, 1, 2].map((r) => [
        cell(0, "Cost of goods sold", 57, 57 + label, ["Cost", "goods"]),
        ...Array.from({ length: 12 }, (_, k) =>
          cell(k + 1, "15,177", 160 + k * 32 + r, 183 + k * 32),
        ),
      ]);
    const layout = layoutOf(year(62));
    expect(layout.scale).toBe(1);
    expect(total(layout.columns)).toBeLessThanOrEqual(A4_TEXT * 20);
    expect(layout.cellMargin).toBeLessThan(CELL_MARGIN_PT * 20);
    expect(layout.cellMargin).toBeGreaterThanOrEqual(MIN_CELL_MARGIN_PT * 20);
    // The label keeps its one line (rounding takes a few twips of its slack).
    expect(layout.columns[0]! - 2 * layout.cellMargin).toBeGreaterThanOrEqual(
      62 * 1.01 * 20,
    );
    // Where it would not be enough, the margins are not spent on it: the label wraps.
    const wrapped = layoutOf(year(140));
    expect(wrapped.cellMargin).toBeGreaterThan(80);
    expect(wrapped.scale).toBe(1);
    expect(wrapped.columns[0]! / 20).toBeLessThan(140);
  });

  it("4: then the letters, all by one factor, so that no figure is cut", () => {
    const months = Array.from({ length: 12 }, (_, k) => k);
    const rows = [0, 1, 2].map(() =>
      months.map((k) => cell(k, "12,345.67", k * 60, k * 60 + 45)),
    );
    const layout = layoutOf(rows);
    expect(total(layout.columns)).toBeLessThanOrEqual(A4_TEXT * 20);
    expect(layout.scale).toBeLessThan(1);
    expect(layout.scale).toBeGreaterThan(0.6);
    // Margins take at most a quarter by then.
    expect(2 * 12 * layout.cellMargin).toBeLessThanOrEqual(A4_TEXT * 5 + 12);
    for (const w of layout.columns)
      expect(w).toBeGreaterThanOrEqual(
        Math.floor(45 * layout.scale * 20) + 2 * layout.cellMargin,
      );
    // The size goes down in whole half points, never up, and a run that
    // named none gets one; a table that fits keeps every style as it is.
    expect(scaledStyle({ bold: true, halfPoints: 20 }, 0.79)).toEqual({
      bold: true,
      halfPoints: 15,
    });
    expect(scaledStyle(null, 0.5)).toEqual({ halfPoints: 12 });
    expect(scaledStyle({ halfPoints: 6 }, 0.5)).toEqual({ halfPoints: 6 });
    expect(scaledStyle({ halfPoints: 20 }, 0.1)).toEqual({
      halfPoints: MIN_LETTER_HALF_POINTS,
    });
    expect(scaledStyle(null, 1)).toBeNull();
  });

  it("a slot with a tab in it keeps room for what stands after the tab stop, which does not shrink", () => {
    // LibreOffice did not draw "13,100.10" at all where it did not fit after
    // the stop (rendered in the worker image, 2026-12-23).
    const rows = [0, 1, 2].map(() => [
      cell(0, "Sales income", 36, 90, ["income"]),
      cell(0, "13,100.10", 95, 134),
      ...Array.from({ length: 11 }, (_, k) =>
        cell(k + 1, "14,107.11", 160 + k * 60, 199 + k * 60),
      ),
    ]);
    const layout = layoutOf(rows);
    expect(total(layout.columns)).toBeLessThanOrEqual(A4_TEXT * 20);
    expect(layout.scale).toBeLessThan(1);
    const inside = (layout.columns[0]! - 2 * layout.cellMargin) / 20;
    expect(inside).toBeGreaterThanOrEqual(36 + 39 * layout.scale);
    expect((layout.columns[1]! - 2 * layout.cellMargin) / 20).toBeLessThan(
      inside - 35,
    );
  });

  it("63 columns, and a page of seven points, still come out as whole twips inside the text area", () => {
    const rows = [0, 1, 2].map(() =>
      Array.from({ length: 63 }, (_, k) =>
        cell(k, "12,345.67", k * 60, k * 60 + 45),
      ),
    );
    for (const width of [A4_TEXT, 40, 6]) {
      const { columns, cellMargin } = layoutOf(rows, width);
      expect(columns.every((w) => Number.isInteger(w) && w >= 1)).toBe(true);
      expect(total(columns)).toBeLessThanOrEqual(width * 20);
      expect(cellMargin).toBeGreaterThanOrEqual(0);
    }
  });
});

/** A scan of one page of this size, with nothing on it but its words. */
const pageOf = (width: number, height: number): PdfPageScan => ({
  pageCount: 1,
  pages: [
    {
      pageNumber: 1,
      width,
      height,
      items: [],
      picturesTooLarge: 0,
      picturesUndecoded: 0,
      picturesUnverified: false,
      flattened: false,
    },
  ],
  undecodedImages: 0,
  tooLargeImages: 0,
});

describe("a page docxPageOf scales down", () => {
  /** An A0 poster's table: words of 40 points across 2,000 points. */
  const word = (t: string, x0: number, x1: number, y: number) =>
    `<word xMin="${x0}" yMin="${y}" xMax="${x1}" yMax="${y + 40}">${t}</word>`;
  const rows = [
    ["Description", "Qty", "Amount"],
    ["Consulting", "10", "1,200.00"],
    ["Hosting", "1", "12,863.50"],
  ];
  const xhtml = `<doc><page width="2384" height="3370"><flow><block>${rows
    .map(
      (row, r) =>
        `<line>${row
          .map((t, c) =>
            c === 0
              ? word(t, 200, 200 + 21 * t.length, 300 + r * 64)
              : word(
                  t,
                  [0, 1300, 2184][c]! - 20 * t.length,
                  [0, 1300, 2184][c]!,
                  300 + r * 64,
                ),
          )
          .join("")}</line>`,
    )
    .join("")}</block></flow></page></doc>`;

  it("its table stays inside the smaller page, and every figure keeps its size and fits", async () => {
    const page = docxPageOf(2384, 3370);
    expect(page.width).toBeLessThan(1200); // control: it was scaled down
    const doc = docxDocumentOf(
      flowText(parseBboxFlow(xhtml)),
      pageOf(2384, 3370),
    );
    const table = doc.pages[0]!.find(
      (b): b is DocxTableBlock => b.kind === "table",
    )!;
    const area = (page.width - 2 * page.margin) * 20;
    expect(total(table.columns)).toBeLessThanOrEqual(area);
    expect(table.columns[2]! / 20).toBeGreaterThanOrEqual(180 * 1.02 + 10.7);
    const read = await readDocxStructure((await docxPackage(doc)).bytes);
    expect(docxLayoutProblems(read)).toEqual([]);
  });
});

describe("a table printed sideways, through docxDocumentOf", () => {
  // The words poppler 22.12 gave for an invoice in Calibri 10 on a page with
  // /Rotate 90 (worker image, 2026-12-23): text, left, top, bottom; each is 10
  // points across. Drawn here at twice that size, so that their length is
  // more than Word's default font would need and only the page can say it.
  const WORDS: [string, number, number, number][] = [
    ["Hose", 685.5, 72, 92.4],
    ["Filter", 703.5, 72, 93],
    ["Pump", 721.5, 72, 95.7],
    ["Item", 739.5, 72, 90.8],
    ["1", 685.5, 194.9, 200],
    ["3", 703.5, 194.9, 200],
    ["10", 721.5, 189.9, 200],
    ["Qty", 739.5, 185.4, 200],
    ["12,863.00", 685.5, 260, 300.5],
    ["420.00", 703.5, 260, 287.9],
    ["1,243.50", 721.5, 260, 295.4],
    ["Amount", 739.5, 260, 292.9],
  ];
  const xhtml = `<doc><page width="1190" height="1684">${WORDS.map(
    ([text, x0, y0, y1]) => {
      const box = `xMin="${2 * x0}" yMin="${2 * y0}" xMax="${2 * x0 + 20}" yMax="${2 * y1}"`;
      return `<flow><block ${box}><line ${box}><word ${box}>${text}</word></line></block></flow>`;
    },
  ).join("")}</page></doc>`;

  it("its columns are as wide as its amounts are long", () => {
    const doc = docxDocumentOf(
      flowText(parseBboxFlow(xhtml)),
      pageOf(1190, 1684),
    );
    const table = doc.pages[0]!.find(
      (b): b is DocxTableBlock => b.kind === "table",
    )!;
    const texts = table.rows.map((row) =>
      row.slots.map((slot) =>
        (slot ?? []).flatMap((cell) => cell.map((run) => run.text)).join(""),
      ),
    );
    const length = new Map(WORDS.map(([t, , y0, y1]) => [t, 2 * (y1 - y0)]));
    let checked = 0;
    for (const row of texts)
      row.forEach((text, k) => {
        if (!length.has(text)) return;
        checked += 1;
        expect(table.columns[k]! / 20, text).toBeGreaterThanOrEqual(
          length.get(text)! + 2 * CELL_MARGIN_PT,
        );
      });
    // The names are a line of their own above the table: they stand apart.
    expect(checked).toBe(WORDS.length - 4);
  });
});

/** Every table of every capture, with the page it is on. */
const CAPTURES = Object.entries<unknown>({
  ...captures,
  ...imageCaptures,
}).filter(
  (e): e is [string, string] =>
    typeof e[1] === "string" && /_BBOX$/.test(e[0]) && e[1].includes("<word"),
);

describe("the tables of every poppler capture", () => {
  it("no figure is cut, no table passes the margin, and columns that are left-aligned throughout start where they did", async () => {
    let tables = 0;
    let unmoved = 0;
    let rightAligned = 0;
    for (const [name, xhtml] of CAPTURES) {
      const flow = flowText(parseBboxFlow(xhtml));
      const doc = docxDocumentOf(flow, pageOf(612, 792));
      const { bytes } = await docxPackage(doc);
      expect(
        docxLayoutProblems(await readDocxStructure(bytes)),
        `${name}: its layout`,
      ).toEqual([]);
      const written = doc.pages
        .flat()
        .filter((b): b is DocxTableBlock => b.kind === "table");
      const spans = flow.pages.flatMap((p) => [
        ...new Map(
          (p.tables ?? []).flatMap((r) =>
            r ? [[r.table, r.spans] as const] : [],
          ),
        ).values(),
      ]);
      expect(spans.length, name).toBe(written.length);
      written.forEach((table, t) => {
        tables += 1;
        if (table.rows.some((r) => r.right)) {
          rightAligned += 1;
          return;
        }
        const starts = spans[t]!.map((s) => s[0]);
        const before = starts
          .slice(1)
          .map((x, k) => Math.round((x - starts[k]!) * 20));
        // Moved only where a column needed the room, or the page did.
        const now = table.columns.slice(0, -1);
        if (now.every((w, k) => w === before[k])) unmoved += 1;
        else
          expect(
            now.some((w, k) => w > before[k]!) || total(table.columns) > 9340,
            `${name}, table ${t + 1}`,
          ).toBe(true);
      });
    }
    // Counted 2026-12-23. The corpus's own size, so it cannot shrink unseen.
    expect({
      captures: CAPTURES.length,
      tables,
      rightAligned,
      unmoved,
    }).toEqual({ captures: 61, tables: 54, rightAligned: 35, unmoved: 17 });
  });
});
