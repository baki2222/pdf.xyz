/**
 * How Word is told of a table the PDF draws (`./docx-drawn-table`,
 * 2026-12-27): the widths, what gives way so that no word is cut, the
 * heights, and where a cell's text stands.
 */
import { describe, expect, it } from "vitest";
import type { FlowPiece } from "../pdf-text/flow";
import type { CellSide, RuledCell, RuledGrid } from "../pdf-text/ruled";
import { drawnTableLayout, type DrawnRow } from "./docx-drawn-table";

const LINE: CellSide = { width: 1, color: "000000" };
const cell = (
  row: number,
  col: number,
  rows = 1,
  cols = 1,
  sides: Partial<RuledCell> = {},
): RuledCell => ({
  row,
  col,
  rows,
  cols,
  top: LINE,
  left: LINE,
  bottom: LINE,
  right: LINE,
  ...sides,
});
const gridOf = (
  xs: number[],
  ys: number[],
  cells = ys.slice(1).flatMap((_, r) => xs.slice(1).map((_, c) => cell(r, c))),
): RuledGrid => ({ xs, ys, cells });

/** Text whose letters are 5 points wide, a line for each string. */
const text = (x: number, y: number, ...lines: string[]): FlowPiece[] =>
  lines.flatMap((line, k) => {
    let at = x;
    return line.split(" ").map((word, w): FlowPiece => {
      const x0 = at;
      at += 5 * (word.length + 1);
      return {
        text: w > 0 ? ` ${word}` : k > 0 ? `\n${word}` : word,
        box: [x0, y + 12 * k, x0 + 5 * word.length, y + 12 * k + 10],
      };
    });
  });
const row = (...cells: [number, FlowPiece[]][]): DrawnRow => ({
  col: cells.map(([col]) => col),
  pieces: cells.map(([, pieces]) => pieces),
});
const WIDE = () => 1_000;
const total = (columns: readonly number[]) =>
  columns.reduce((s, w) => s + w, 0);

describe("a drawn table's columns", () => {
  const GRID = gridOf([100, 140, 300], [100, 120, 140]);
  const rows = (first: string) => [
    row([0, text(106, 105, first)], [1, text(146, 105, "one two")]),
    row([1, text(146, 125, "three")]),
  ];

  it("are as wide as drawn, with the white the text has, up to Word's own", () => {
    const layout = drawnTableLayout(GRID, rows("abc"), WIDE);
    expect(layout.columns).toEqual([800, 3200]);
    expect(layout.cellMargin).toBe(108);
    expect(layout.scale).toBe(1);
    const tight = drawnTableLayout(
      GRID,
      [row([0, text(102, 105, "a")], [1, text(143, 105, "b")]), row()],
      WIDE,
    );
    expect(tight.cellMargin).toBe(40);
  });

  it("are made smaller together where the page has less room", () => {
    const layout = drawnTableLayout(GRID, rows("a"), () => 100);
    expect(layout.columns).toEqual([400, 1600]);
  });

  it("give a word that would be cut the white at the sides first", () => {
    const layout = drawnTableLayout(GRID, rows("abcde"), WIDE);
    expect(layout.columns).toEqual([800, 3200]);
    // As much of it as the word leaves: not the least at once.
    expect(layout.cellMargin).toBeLessThan(108);
    expect(layout.cellMargin).toBeGreaterThan(60);
    expect(layout.scale).toBe(1);
  });

  it("then the room another column has, and the table stays as wide", () => {
    const layout = drawnTableLayout(GRID, rows("abcdefgh"), WIDE);
    expect(layout.columns[0]).toBeGreaterThanOrEqual(20 * 40 * 1.04 + 80);
    expect(total(layout.columns)).toBe(4000);
    expect(layout.cellMargin).toBe(40);
    expect(layout.scale).toBe(1);
  });

  it("then smaller letters, when no column has room", () => {
    const long = "a".repeat(40);
    const layout = drawnTableLayout(
      GRID,
      [
        row([0, text(102, 105, long)], [1, text(146, 105, long)]),
        row([1, text(146, 125, "b")]),
      ],
      WIDE,
    );
    expect(total(layout.columns)).toBe(4000);
    expect(layout.scale).toBeLessThan(0.5);
    // Its words still fit, at that size.
    for (const w of layout.columns)
      expect(w).toBeGreaterThanOrEqual(20 * 200 * 1.04 * layout.scale + 79);
  });

  it("widen the last column under a merged cell, never the ones beside it", () => {
    const grid = gridOf(
      [100, 120, 140, 300],
      [100, 120, 140],
      [cell(0, 0, 1, 2), cell(0, 2), cell(1, 0), cell(1, 1), cell(1, 2)],
    );
    const layout = drawnTableLayout(
      grid,
      [row([0, text(102, 105, "abcdefghij")]), row([2, text(146, 125, "x")])],
      WIDE,
    );
    expect(layout.columns[0]! + layout.columns[1]!).toBeGreaterThanOrEqual(
      20 * 50 * 1.04 + 80,
    );
    expect(total(layout.columns)).toBe(4000);
  });
});

describe("a drawn table's rows and cells", () => {
  it("are at least as high as drawn: Word adds the upper margin and the line", () => {
    const { drawn } = drawnTableLayout(
      gridOf([0, 100, 200], [0, 30, 70]),
      [row([0, text(6, 4, "a")]), row([1, text(106, 34, "b")])],
      WIDE,
    );
    expect(drawn.marginTop).toBe(80);
    expect(drawn.heights).toEqual([600 - 80 - 20, 800 - 80 - 20]);
  });

  it("go on under their start, with their span, and say each side", () => {
    const { drawn } = drawnTableLayout(
      gridOf(
        [0, 100, 200],
        [0, 30, 70],
        [cell(0, 0, 2, 1, { left: null }), cell(0, 1), cell(1, 1)],
      ),
      [row([0, text(6, 4, "a")]), row([1, text(106, 34, "b")])],
      WIDE,
    );
    expect(
      drawn.cells.map((r) => r.map((c) => [c.col, c.cols, c.merge])),
    ).toEqual([
      [
        [0, 1, "start"],
        [1, 1, undefined],
      ],
      [
        [0, 1, "on"],
        [1, 1, undefined],
      ],
    ]);
    expect(drawn.cells[0]![0]!.sides).toMatchObject({ left: null, top: LINE });
  });

  it("say no side when the file must be small", () => {
    const { drawn } = drawnTableLayout(
      gridOf([0, 100, 200], [0, 30, 70]),
      [row([0, text(6, 4, "a")]), row()],
      WIDE,
      false,
    );
    expect(drawn.cells.flat().some((c) => "sides" in c)).toBe(false);
  });

  const GRID = gridOf([0, 100, 200], [0, 40, 80]);
  const first = (...rows: DrawnRow[]) =>
    drawnTableLayout(GRID, rows, WIDE).drawn.cells.map((r) => r[0]!);
  const beside = text(106, 5, "x");

  it("stand in the middle or at the right only when every line does", () => {
    const align = (...pieces: FlowPiece[]) =>
      first(row([0, pieces], [1, beside]), row())[0]!.align;
    expect(align(...text(40, 5, "abcd"))).toBe("center");
    expect(align(...text(75, 5, "abcd"))).toBe("right");
    expect(align(...text(6, 5, "abcd"))).toBeUndefined();
    expect(
      align(...text(40, 5, "abcd"), ...text(6, 17, "abcd")),
    ).toBeUndefined();
    expect(
      align(...text(75, 5, "abcd"), ...text(71, 17, "abcd")),
    ).toBeUndefined();
  });

  it("read a heading as wide as its column by the cells under it", () => {
    const heading = text(6, 5, "a".repeat(18) + "x".slice(1));
    const under = (x: number) =>
      first(row([0, heading], [1, beside]), row([0, text(x, 45, "abcd")])).map(
        (c) => c.align,
      );
    expect(under(40)).toEqual(["center", "center"]);
    expect(under(6)).toEqual([undefined, undefined]);
  });

  it("stand in the middle or at the foot of a high row, not beside a shorter text", () => {
    const vertical = (y: number, other = text(106, 2, "x")) =>
      first(row([0, text(6, y, "abcd")], [1, other]), row())[0]!.vertical;
    expect(vertical(15)).toBe("center");
    expect(vertical(27)).toBe("bottom");
    expect(vertical(3)).toBeUndefined();
    const tall = (other: FlowPiece[]) =>
      first(
        row([0, text(6, 9, "ab", "cd")], [1, other]),
        row([0, text(6, 42, "ab")]),
      )[0]!.vertical;
    expect(tall(text(106, 2, "x"))).toBe("center");
    expect(tall(text(106, 9, "x"))).toBeUndefined();
  });
});
