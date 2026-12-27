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
/** The same row, its words in Arial of `size` points. */
const set = (r: DrawnRow, size = 8): DrawnRow => ({
  ...r,
  styles: r.pieces.map((ps) =>
    ps.map(() => ({ typeface: "Arial", halfPoints: 2 * size })),
  ),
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
      [set(row([0, text(6, 4, "a")])), set(row([1, text(106, 34, "b")]))],
      WIDE,
    );
    // Its baseline is 11.8 points down; Word's is 7.44 under the line of 1.
    expect(drawn.marginTop).toBe(67);
    expect(drawn.heights).toEqual([600 - 67 - 20, 800 - 67 - 20]);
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
      { sides: false },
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

it("a table keeps a point of white beside text that touches its lines", () => {
  const { cellMargin } = drawnTableLayout(
    gridOf([0, 100, 200], [0, 30, 60]),
    [set(row([0, text(0, 4, "a")])), row()],
    WIDE,
  );
  expect(cellMargin).toBe(20);
});

describe("a row is no higher than it is drawn", () => {
  const ONE = gridOf([0, 100, 200], [0, 12, 40]);

  it("the white over the words gives way before their lines", () => {
    // 10 points of Arial take 11.5: until 2026-12-27 the 2 points over the
    // text stayed, and a page of such rows became two.
    const { drawn, height } = drawnTableLayout(
      ONE,
      [set(row([0, text(6, 3, "a")]), 9.5), row()],
      WIDE,
    );
    expect(height).toBeCloseTo(40, 6);
    expect(drawn.marginTop).toBeLessThanOrEqual(1);
    expect(drawn.cells[0]![0]!.paragraphs).toBeUndefined();
  });

  it("by the cell with the most text, whatever row it is in", () => {
    // The first row's text stands 4 points down, the second's fills its row.
    const { height } = drawnTableLayout(
      gridOf([0, 100, 200], [0, 30, 42]),
      [
        set(row([0, text(6, 8, "a")], [1, text(106, 8, "a")]), 9),
        set(row([0, text(6, 34, "b")], [1, text(106, 34, "b")]), 9),
      ],
      WIDE,
    );
    expect(height).toBeCloseTo(42, 6);
  });

  it("then the lines, down to 0.8 of Word's own, and then the row grows", () => {
    const at = (size: number) =>
      drawnTableLayout(
        ONE,
        [set(row([0, text(6, 1, "a")]), size), row()],
        WIDE,
      );
    const tight = at(11);
    expect(tight.height).toBeCloseTo(40, 6);
    const line = tight.drawn.cells[0]![0]!.paragraphs![0]!.line;
    expect(line).toBe(Math.floor((240 * 11) / (11 * 1.15)));
    const cut = at(16);
    expect(cut.drawn.cells[0]![0]!.paragraphs![0]!.line).toBe(192);
    expect(cut.height).toBeCloseTo(40 + 16 * 1.15 * 0.8 + 1 - 12, 6);
  });

  it("an empty cell's letters fit it, and are the table's where they can", () => {
    // Word's own 12 points made every such row 17 high.
    const { drawn } = drawnTableLayout(
      gridOf([0, 100, 200], [0, 9, 60]),
      [row(), set(row([0, text(6, 20, "a")]), 8)],
      WIDE,
    );
    const [low, high] = drawn.cells.map((r) => r[1]!.halfPoints!);
    expect(low! * 0.5 * 1.4).toBeLessThanOrEqual(8);
    expect(low).toBeGreaterThan(8);
    expect(high).toBe(16);
    expect(drawn.cells[1]![0]!.halfPoints).toBeUndefined();
  });

  it("nor are the hidden parts of a merged cell", () => {
    const { drawn } = drawnTableLayout(
      gridOf(
        [0, 100, 200],
        [0, 9, 60],
        [cell(0, 0, 2), cell(0, 1), cell(1, 1)],
      ),
      [set(row([0, text(6, 20, "a", "b")])), row()],
      WIDE,
    );
    expect(drawn.cells.map((r) => r[0]!.halfPoints)).toEqual([undefined, 2]);
  });

  it("and lower on a page made smaller, never past Word's highest", () => {
    const of = (ys: number[], down?: number) =>
      drawnTableLayout(
        gridOf([0, 100, 200], ys),
        [set(row([0, text(6, 4, "a")])), row()],
        WIDE,
        { down },
      ).drawn;
    const half = of([0, 60, 100], 0.5);
    expect(half.heights[0]! + half.marginTop + 20).toBe(600);
    expect(Math.max(...of([0, 60, 2_000]).heights)).toBe(31_680);
  });
});

describe("the text of a drawn cell", () => {
  const paragraphs = (...pieces: FlowPiece[]) =>
    drawnTableLayout(
      gridOf([0, 200, 400], [0, 300, 340]),
      [set(row([0, pieces]), 8), row()],
      WIDE,
    ).drawn.cells[0]![0]!.paragraphs;
  /** One paragraph, its lines `step` apart. */
  const lines = (step: number, ...texts: string[]) =>
    texts.flatMap((t, k) =>
      text(6, 6 + step * k, t).map((p, w) =>
        w === 0 && k > 0 ? { ...p, text: ` ${p.text}` } : p,
      ),
    );

  it("keeps the pitch of its lines", () => {
    expect(paragraphs(...lines(9.2, "ab cd", "ef gh", "ij"))).toBeUndefined();
    const [wide, ...others] = paragraphs(...lines(18.4, "ab", "cd", "ef"))!;
    expect(others).toEqual([]);
    expect(wide!.line).toBe(480);
    expect(paragraphs(...lines(8.28, "ab", "cd", "ef"))![0]!.line).toBe(216);
  });

  it("keeps the space between its paragraphs", () => {
    const [first, second] = paragraphs(
      ...text(6, 6, "ab"),
      ...text(6, 31.2, "cd").map((p) => ({ ...p, text: "\ncd" })),
    )!;
    expect(first!.before).toBe(0);
    // 25.2 points from line to line, of which Word's own takes 9.2.
    expect(second!.before).toBe(320);
  });

  it("is set to both edges when three full lines are", () => {
    const full = "a".repeat(20);
    const both = (...texts: string[]) =>
      paragraphs(...lines(9.2, ...texts))?.[0]!.both;
    expect(both(full, full, full, "ab")).toBe(true);
    expect(both(full, full, "ab")).toBeUndefined();
    expect(both(full, full, `${full}a`, "ab")).toBeUndefined();
  });

  it("stands as low as drawn, beside one that stands higher", () => {
    const { drawn } = drawnTableLayout(
      gridOf([0, 100, 200], [0, 100, 140]),
      [set(row([0, text(6, 4, "a")], [1, text(106, 24, "b")])), row()],
      WIDE,
    );
    const [a, b] = drawn.cells[0]!;
    expect(a!.paragraphs).toBeUndefined();
    expect(b!.paragraphs![0]!.before).toBe(400);
  });
});

describe("turned words in a drawn cell", () => {
  /** Turned words: 10 wide, 5 points up the page for each letter. */
  const turned = (x: number, foot: number, up: boolean, line: string) => {
    let at = foot;
    return line.split(" ").map((word, w): FlowPiece => {
      const long = 5 * word.length;
      const [y0, y1] = up ? [at - long, at] : [at, at + long];
      at += (up ? -1 : 1) * (long + 5);
      return { text: w > 0 ? ` ${word}` : word, box: [x, y0, x + 10, y1] };
    });
  };
  const GRID = gridOf([0, 60, 78, 96], [0, 80, 100]);
  const of = (a: FlowPiece[], b: FlowPiece[]) =>
    drawnTableLayout(
      GRID,
      [
        set(row([1, a], [2, b])),
        set(row([0, text(6, 85, "Anna")], [1, text(66, 85, "x")])),
      ],
      WIDE,
    );

  it("are turned in Word, and its columns stay as wide", () => {
    // Until 2026-12-27 each stood upright, and all letters were made smaller.
    const layout = of(
      turned(64, 76, true, "Fire safety"),
      turned(82, 4, false, "Fire safety"),
    );
    expect(layout.scale).toBe(1);
    expect(layout.columns).toEqual([1200, 360, 360]);
    const [, up, down] = layout.drawn.cells[0]!;
    expect([up!.turned, down!.turned]).toEqual(["btLr", "tbRl"]);
    // Each from its own start, in the middle across.
    expect([up!.align, up!.vertical]).toEqual([undefined, "center"]);
    expect([down!.align, down!.vertical]).toEqual([undefined, "center"]);
  });

  it("in the middle or at the far end, when they stand there", () => {
    const { drawn } = of(
      turned(64, 55, true, "Safety"),
      turned(82, 34, true, "Safety"),
    );
    expect(drawn.cells[0]!.slice(1).map((c) => c.align)).toEqual([
      "center",
      "right",
    ]);
  });
});
