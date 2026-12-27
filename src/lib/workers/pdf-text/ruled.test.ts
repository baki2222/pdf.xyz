/**
 * The grids a page draws, and the drawings that are none (2026-12-27). Every
 * refusal has its near neighbour beside it: the same page, one thing changed,
 * that IS a table. Without it a finder that finds nothing would pass.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { FlowBlock, FlowPage } from "./parse";
import { atOnce } from "../breathe";
import { flowPageText, flowText } from "./flow";
import { DOCUMENT_WORK, ruledFlowSteps } from "./ruled-flow";
import {
  PAGE_WORK,
  ruledTables,
  rulesOfGrids,
  type DrawnLine,
  type DrawnMark,
  type PageRules,
  type RuledTable,
  type WordRow,
} from "./ruled";

const INK = { width: 1, color: "000000", op: 1 };
const level = (y: number, x0: number, x1: number): DrawnLine => ({
  ...INK,
  box: [x0, y - 0.5, x1, y + 0.5],
});
const upright = (x: number, y0: number, y1: number): DrawnLine => ({
  ...INK,
  box: [x - 0.5, y0, x + 0.5, y1],
});
/** Every line of a grid, from end to end. */
const gridLines = (xs: readonly number[], ys: readonly number[]) => [
  ...ys.map((y) => level(y, xs[0]!, xs.at(-1)!)),
  ...xs.map((x) => upright(x, ys[0]!, ys.at(-1)!)),
];

/** Letters 5 points wide and 10 high, a block of lines 12 apart. */
function block(x: number, y: number, ...lines: string[]): FlowBlock {
  return {
    flow: 0,
    lines: lines.map((text, k) => {
      const yMin = y + 12 * k;
      let at = x;
      const words = text.split(" ").map((t) => {
        const xMin = at;
        at += 5 * (t.length + 1);
        return {
          text: t,
          xMin,
          xMax: xMin + 5 * t.length,
          yMin,
          yMax: yMin + 10,
        };
      });
      return {
        xMin: x,
        xMax: words.at(-1)!.xMax,
        yMin,
        yMax: yMin + 10,
        words,
      };
    }),
  };
}
const pageOf = (blocks: FlowBlock[]): FlowPage => ({ pageNumber: 1, blocks });

const XS = [100, 200, 300, 400];
const YS = [100, 130, 160, 190];
/** One word in each cell of a grid. */
const wordEach = (xs = XS, ys = YS) =>
  ys
    .slice(1)
    .flatMap((_, r) =>
      xs.slice(1).map((_, c) => block(xs[c]! + 5, ys[r]! + 5, `r${r}c${c}`)),
    );

const find = (
  lines: readonly DrawnLine[],
  blocks: FlowBlock[] = wordEach(),
  more: { marks?: DrawnMark[]; rows?: WordRow[] } = {},
) =>
  ruledTables(
    { lines, marks: more.marks ?? [] },
    pageOf(blocks),
    more.rows ?? [],
  );
const sizeOf = ({ grid }: RuledTable) => [
  grid.ys.length - 1,
  grid.xs.length - 1,
];
const textsOf = ({ grid, blocks }: RuledTable) =>
  grid.cells.map((c, k) => [
    c.row,
    c.col,
    c.rows,
    c.cols,
    blocks[k]!.flatMap((b) =>
      b.lines.flatMap((l) => l.words.map((w) => w.text)),
    ).join(" "),
  ]);

describe("the grid", () => {
  it("has a cell where lines stand on all sides, and its words in it", () => {
    const [table, ...others] = find(gridLines(XS, YS));
    expect(others).toEqual([]);
    expect(sizeOf(table!)).toEqual([3, 3]);
    expect(textsOf(table!)).toHaveLength(9);
    expect(textsOf(table!)[5]).toEqual([1, 2, 1, 1, "r1c2"]);
    expect(table!.grid.cells[0]!.top).toEqual({ width: 1, color: "000000" });
  });

  it("joins the pieces of a line over a gap of 3 points, not over a wide one", () => {
    const split = (gap: number) => [
      ...gridLines(XS, YS).filter((l) => l.box[0] !== 199.5),
      upright(200, 100, 145 - gap / 2),
      upright(200, 145 + gap / 2, 190),
    ];
    expect(textsOf(find(split(2))[0]!)).toHaveLength(9);
    // Half of the middle side is gone: its two slots are one cell, unless its
    // words stand in both.
    const words = wordEach().filter((_, k) => k !== 4);
    expect(textsOf(find(split(24), words)[0]!)).toHaveLength(8);
  });

  it("reads a dashed line whose dashes are 3 points apart, not dots further apart", () => {
    const dashes = (gap: number) => [
      ...gridLines(XS, YS).filter((l) => l.box[0] !== 199.5),
      ...Array.from({ length: Math.floor(90 / (6 + gap)) }, (_, k) =>
        upright(200, 100 + k * (6 + gap), 106 + k * (6 + gap)),
      ),
    ];
    expect(sizeOf(find(dashes(3))[0]!)).toEqual([3, 3]);
    expect(find(dashes(4)).map(sizeOf)).toEqual([[3, 2]]);
  });

  it("takes double lines and lines a little apart as one edge", () => {
    const [table] = find([
      ...gridLines(XS, YS),
      level(132, 100, 400),
      upright(202, 100, 190),
    ]);
    expect(sizeOf(table!)).toEqual([3, 3]);
    // Two upright lines 50 points apart are two edges.
    const wider = find([...gridLines(XS, YS), upright(250, 100, 190)]);
    expect(sizeOf(wider[0]!)).toEqual([3, 4]);
  });

  it("merges the slots that have no side between them", () => {
    const lines = [
      ...YS.map((y) => (y === 160 ? level(y, 200, 400) : level(y, 100, 400))),
      upright(100, 100, 190),
      upright(200, 100, 190),
      upright(300, 130, 190),
      upright(400, 100, 190),
    ];
    const heading = [
      ...wordEach().filter((_, k) => k !== 1 && k !== 2),
      block(270, 105, "one text over both"),
    ];
    const cells = textsOf(find(lines, heading)[0]!);
    expect(cells).toContainEqual([0, 1, 1, 2, "one text over both"]);
    expect(cells).toContainEqual([1, 0, 2, 1, "r1c0 r2c0"]);
    expect(cells).toHaveLength(7);
  });

  describe("a heading without upright lines in it", () => {
    // The heading's three cells have no line between them.
    const lines = gridLines(XS, YS).map((l) =>
      l.box[0] === 199.5 || l.box[0] === 299.5
        ? upright(l.box[0] + 0.5, 130, 190)
        : l,
    );
    const head = (...own: FlowBlock[]) =>
      find(lines, [...own, ...wordEach().slice(3)])[0]!;

    it("keeps its texts in the columns they stand in", () => {
      // Until 2026-12-27 it was one cell with three texts under each other.
      const table = head(...wordEach().slice(0, 3));
      expect(textsOf(table).slice(0, 3)).toEqual([
        [0, 0, 1, 1, "r0c0"],
        [0, 1, 1, 1, "r0c1"],
        [0, 2, 1, 1, "r0c2"],
      ]);
      const [a, b, c] = table.grid.cells;
      expect([a!.left, a!.right, b!.left, b!.right, c!.left]).toEqual([
        { width: 1, color: "000000" },
        null,
        null,
        null,
        null,
      ]);
      expect(c!.right).not.toBeNull();
      expect(b!.top).not.toBeNull();
    });

    it("and is one cell when they are one text, or two in one column", () => {
      const merged = [0, 0, 1, 3];
      const sizes = (t: RuledTable) => textsOf(t)[0]!.slice(0, 4);
      expect(sizes(head(block(150, 105, "a title over two of them")))).toEqual(
        merged,
      );
      expect(sizes(head(block(105, 105, "a"), block(140, 105, "b")))).toEqual(
        merged,
      );
    });

    it("leaves a column without a word empty, and a total over the rest whole", () => {
      const table = head(
        block(105, 105, "Total of all of them"),
        block(340, 105, "12"),
      );
      expect(textsOf(table).slice(0, 2)).toEqual([
        [0, 0, 1, 2, "Total of all of them"],
        [0, 2, 1, 1, "12"],
      ]);
      const gap = head(block(105, 105, "Total"), block(340, 105, "12"));
      expect(textsOf(gap).slice(0, 3)).toEqual([
        [0, 0, 1, 1, "Total"],
        [0, 1, 1, 1, ""],
        [0, 2, 1, 1, "12"],
      ]);
    });
  });

  it("keeps a cell over two rows whole, whatever stands apart in it", () => {
    const lines = [...gridLines(XS, [100, 160, 190]), level(130, 300, 400)].map(
      (l) => (l.box[0] === 199.5 ? upright(200, 160, 190) : l),
    );
    const [table] = find(lines, [
      block(105, 105, "one"),
      block(240, 105, "two"),
      block(305, 105, "three"),
      block(305, 135, "four"),
      ...wordEach(XS, [100, 160, 190]).slice(3),
    ]);
    expect(textsOf(table!)[0]).toEqual([0, 0, 2, 2, "one two"]);
  });

  it("has no column for lines that only run off the page", () => {
    const xs = [100, 200, 300, 400];
    const lines = [
      ...YS.map((y) => level(y, 0, 500)),
      ...xs.map((x) => upright(x, 100, 190)),
    ];
    const at = (width: number, ...more: FlowBlock[]) =>
      sizeOf(
        ruledTables(
          { lines, marks: [], page: [0, 0, width, 700] },
          pageOf([...wordEach(), ...more]),
          [],
        )[0]!,
      );
    expect(at(500)).toEqual([3, 3]);
    // Words there make it a column, and so does an end before the page's.
    expect(at(500, block(410, 105, "word"))).toEqual([3, 4]);
    expect(at(600)).toEqual([3, 4]);
  });

  describe("of several lines at one place", () => {
    const over = (width: number, color: string, op: number): DrawnLine => ({
      box: [100, 99.5, 400, 100.5],
      width,
      color,
      op,
    });
    const top = (...lines: DrawnLine[]) =>
      find([...gridLines(XS, YS), ...lines])[0]!.grid.cells[0]!.top;

    it("shows the widest, then the one painted last", () => {
      const thick = over(3, "003366", 0);
      expect(top(thick)).toEqual({ width: 3, color: "003366" });
      const red = { width: 1, color: "FF0000" };
      expect(top(over(1, "FF0000", 9))).toEqual(red);
      expect(top(over(1, "FF0000", 0))).toEqual({ width: 1, color: "000000" });
    });

    it("a thick one along most of the side, over a thin one along all of it", () => {
      const most: DrawnLine = {
        ...over(3, "003366", 0),
        box: [100, 99.5, 170, 100.5],
      };
      expect(top(most)).toEqual({ width: 3, color: "003366" });
    });

    it("but not one along a small part of the side", () => {
      const short: DrawnLine = {
        ...over(3, "003366", 9),
        box: [100, 99.5, 120, 100.5],
      };
      expect(top(short)).toEqual({ width: 1, color: "000000" });
    });
  });

  it("is open at the sides when the outer lines are not drawn", () => {
    const lines = gridLines(XS, YS).filter(
      (l) => l.box[0] !== 99.5 && l.box[0] !== 399.5,
    );
    // Two upright lines are not three.
    expect(find(lines)).toEqual([]);
    const [table] = find([...lines, upright(250, 100, 190)]);
    expect(sizeOf(table!)).toEqual([3, 5 - 1]);
    expect(table!.grid.cells[0]!.left).toBeNull();
    expect(table!.grid.cells[0]!.right).not.toBeNull();
    // Words may stand out where no line is.
    expect(
      find(
        [...lines, upright(250, 100, 190)],
        [
          ...wordEach().filter((_, k) => k % 3 > 0),
          block(90, 105, "standsOut"),
        ],
      ),
    ).toHaveLength(1);
  });

  it("needs three edges each way: rules in one direction are no table", () => {
    expect(find(YS.map((y) => level(y, 100, 400)))).toEqual([]);
    expect(find(gridLines([100, 400], YS))).toEqual([]);
    expect(find(gridLines(XS, [100, 190]))).toEqual([]);
    expect(find(gridLines([100, 250, 400], [100, 145, 190]))).toHaveLength(1);
  });

  it("makes two tables of two groups, in order, and one of a grid in a cell", () => {
    // The lower one is the larger one, which is looked at first.
    const low = [300, 340, 380, 420];
    const both = find(
      [...gridLines(XS, low), ...gridLines(XS, YS)],
      [...wordEach(XS, low), ...wordEach()],
    );
    expect(both.map((t) => t.grid.ys[0])).toEqual([100, 300]);
    const inner = [210, 250, 290];
    const nested = find(
      [
        ...gridLines(XS, [100, 130, 260, 290]),
        ...gridLines(inner, [160, 180, 200]),
      ],
      [
        ...wordEach(XS, [100, 130, 260, 290]),
        ...wordEach(inner, [160, 180, 200]),
      ],
    );
    expect(nested.map(sizeOf)).toEqual([[3, 3]]);
    expect(
      find(gridLines(inner, [160, 180, 200]), wordEach(inner, [160, 180, 200])),
    ).toHaveLength(1);
  });
});

it("is not loaded with ./flow, which the site's own scripts are made with", () => {
  const source = readFileSync("src/lib/workers/pdf-text/flow.ts", "utf8");
  const imports = [
    ...source.matchAll(/^import [^;]*? from "\.\/ruled[^"]*";/gm),
  ];
  expect(imports.map(([text]) => /^import type /.test(text))).toEqual([true]);
});

describe("a drawing that is no table", () => {
  it("has a cell that is no rectangle (rule 1)", () => {
    const without = (...gone: DrawnLine[]) => {
      const box = (l: DrawnLine) => l.box.join();
      const cut = new Set(gone.map(box));
      const parts = [
        ...YS.flatMap((y) => XS.slice(1).map((x, c) => level(y, XS[c]!, x))),
        ...XS.flatMap((x) => YS.slice(1).map((y, r) => upright(x, YS[r]!, y))),
      ];
      return parts.filter((l) => !cut.has(box(l)));
    };
    // Two slots merge; three round a corner do not.
    expect(find(without(level(130, 100, 200)))).toHaveLength(1);
    expect(find(without(level(130, 100, 200), upright(200, 100, 130)))).toEqual(
      [],
    );
  });

  it("has words across its lines (rule 2), but for one in fifty", () => {
    const across = block(180, 135, "crossing");
    const ys = Array.from({ length: 21 }, (_, k) => 100 + 30 * k);
    expect(find(gridLines(XS, YS), [...wordEach(), across])).toEqual([]);
    expect(find(gridLines(XS, ys), [...wordEach(XS, ys), across])).toHaveLength(
      1,
    );
    // Where no line is drawn a word may stand across the edge.
    const heading = gridLines(XS, YS).flatMap((l) =>
      l.box[0] === 199.5 ? [upright(200, 130, 190)] : [l],
    );
    expect(
      find(heading, [...wordEach().slice(3), block(150, 105, "aWideHeading")]),
    ).toHaveLength(1);
  });

  it("does not cut a text that runs out of the table", () => {
    // Words of a usual space apart, a quarter of the line's height.
    let at = 305;
    const words = "a long title that runs out".split(" ").map((text) => {
      const xMin = at;
      at += 5 * text.length + 2.5;
      return { text, xMin, xMax: at - 2.5, yMin: 105, yMax: 115 };
    });
    const title = { xMin: 305, xMax: at, yMin: 105, yMax: 115, words };
    expect(at).toBeGreaterThan(410);
    const blocks = [
      ...wordEach().filter((_, k) => k !== 2),
      { flow: 0, lines: [title] },
    ];
    const [table] = find(gridLines(XS, YS), blocks);
    expect(textsOf(table!)[2]![4]).toBe("a long title that runs out");
    // A text beside the table is not of it.
    const beside = find(gridLines(XS, YS), [
      ...wordEach(),
      block(402, 105, "beside it"),
    ]);
    expect(textsOf(beside[0]!)[2]![4]).toBe("r0c2");
    // Nor on one line with the table's, eight points after it.
    const row = block(375, 105, "end", "x");
    const next = block(398, 105, "beside", "x");
    const words2 = [...row.lines[0]!.words, ...next.lines[0]!.words];
    const line = { ...row.lines[0]!, xMax: 428, words: words2 };
    const [one] = find(gridLines(XS, YS), [
      ...wordEach().filter((_, k) => k !== 2),
      { flow: 0, lines: [line] },
    ]);
    expect(textsOf(one!)[2]![4]).toBe("end");
  });

  it("is nearly empty (rule 3), unless its labels are in the first column", () => {
    const column = (c: number) => wordEach().filter((_, k) => k % 3 === c);
    expect(find(gridLines(XS, YS), [])).toEqual([]);
    expect(find(gridLines(XS, YS), wordEach().slice(0, 2))).toEqual([]);
    expect(find(gridLines(XS, YS), wordEach().slice(0, 3))).toHaveLength(1);
    expect(find(gridLines(XS, YS), column(0))).toHaveLength(1);
    expect(find(gridLines(XS, YS), column(1))).toEqual([]);
  });

  it("has more rows in its words than in its lines (rule 4)", () => {
    const row = (table: number, y: number, columns = 3): WordRow => ({
      table,
      columns,
      x: 250,
      y,
    });
    const at = (...rows: WordRow[]) =>
      find(gridLines(XS, YS), wordEach(), { rows });
    expect(at(row(0, 110), row(0, 140), row(0, 170))).toHaveLength(1);
    expect(at(row(0, 135), row(0, 150))).toEqual([]);
    // A row with a third of the cells is a wrapped one.
    expect(at(row(0, 135), row(0, 150, 1))).toHaveLength(1);
    // The same table goes on under the grid; another one may.
    expect(at(row(0, 135), row(0, 300))).toEqual([]);
    expect(at(row(0, 135), row(1, 300))).toHaveLength(1);
  });

  it("is a page set in a frame (rule 5), not a contract in two languages", () => {
    const prose = (n: number) =>
      Array.from({ length: n }, () => "one two three four five six");
    const xs = [100, 300, 500];
    const frame = (ys: number[], ...text: FlowBlock[]) =>
      find(gridLines(xs, ys), text);
    const head = [block(105, 105, "Left"), block(305, 105, "Right")];
    expect(
      frame(
        [100, 130, 400],
        ...head,
        block(105, 135, ...prose(12)),
        block(305, 135, ...prose(12)),
      ),
    ).toEqual([]);
    expect(
      frame(
        [100, 130, 300, 470],
        ...head,
        ...[135, 305].flatMap((y) => [
          block(105, y, ...prose(12)),
          block(305, y, ...prose(12)),
        ]),
      ),
    ).toHaveLength(1);
    // One long cell beside a short one, and short lines, are a table's.
    expect(
      frame([100, 130, 400], ...head, block(305, 135, ...prose(12))),
    ).toHaveLength(1);
    expect(
      frame(
        [100, 130, 400],
        ...head,
        block(105, 135, ...prose(9)),
        block(305, 135, ...prose(9)),
      ),
    ).toHaveLength(1);
  });

  it("is a chart (rule 6): a mark lies in two cells, and fills neither", () => {
    const marked = (...box: [number, number, number, number]) =>
      find(gridLines(XS, YS), wordEach(), { marks: [{ box, op: 2 }] });
    expect(marked(150, 140, 250, 150)).toEqual([]);
    expect(marked(110, 120, 120, 190)).toEqual([]);
    // Inside one cell, a little over its line, and shading of a row.
    expect(marked(110, 140, 190, 150)).toHaveLength(1);
    expect(marked(110, 140, 202, 150)).toHaveLength(1);
    expect(marked(100, 100, 400, 130)).toHaveLength(1);
  });

  it("is painted over (rule 7)", () => {
    const cover = (op: number, more: Partial<DrawnMark> = {}, x0 = 90) =>
      find(gridLines(XS, YS), wordEach(), {
        marks: [{ box: [x0, 90, 410, 200], op, color: "FFFFFF", ...more }],
      });
    expect(cover(2)).toEqual([]);
    // Painted before the lines, seen through, a frame around them, of no one
    // colour, or beside a part of them.
    expect(cover(0)).toHaveLength(1);
    expect(cover(2, { alpha: 0.5 })).toHaveLength(1);
    expect(cover(2, { hole: [95, 95, 405, 195] })).toHaveLength(1);
    expect(cover(2, { color: undefined })).toHaveLength(1);
    expect(cover(2, {}, 105)).toHaveLength(1);
  });

  it("is over a limit (rule 8)", () => {
    const columns = (n: number) => {
      const xs = Array.from({ length: n + 1 }, (_, k) => 50 + 12 * k);
      const letters = [0, 1, 2].map((k) => block(xs[k]! + 3, YS[k]! + 5, "a"));
      return find(gridLines(xs, YS), letters);
    };
    expect(columns(63)).toHaveLength(1);
    expect(columns(64)).toEqual([]);
    // A table of 10,000 cells, and 20,000 places in all tables of a page.
    const wide = (rows: number, cols: number, x = 0) => {
      const xs = Array.from({ length: cols + 1 }, (_, k) => x + 10 * k);
      const ys = Array.from({ length: rows + 1 }, (_, k) => 10 * k);
      return {
        lines: gridLines(xs, ys),
        words: Array.from({ length: 50 }, (_, k) =>
          block(xs[k % cols]! + 1, ys[k]! + 1, "a"),
        ),
      };
    };
    const sizes = (...all: ReturnType<typeof wide>[]) =>
      find(
        all.flatMap((t) => t.lines),
        all.flatMap((t) => t.words),
      ).map((t) => t.grid.cells.length);
    expect(sizes(wide(200, 50))).toEqual([10_000]);
    expect(sizes(wide(201, 50))).toEqual([]);
    const two = [wide(200, 50), wide(190, 50, 700)];
    expect(sizes(...two)).toEqual([10_000, 9_500]);
    expect(sizes(...two, wide(60, 10, 1_400))).toEqual([10_000, 9_500]);
    expect(sizes(...two, wide(50, 10, 1_400))).toEqual([10_000, 9_500, 500]);
    // Merged cells take the places they are over: 305 cells of 600 places.
    const merged = wide(60, 10, 1_400);
    merged.lines = merged.lines.map((l, k) =>
      k > 0 && k < 60
        ? { ...l, box: [1_450, l.box[1], l.box[2], l.box[3]] }
        : l,
    );
    expect(sizes(merged)).toEqual([305]);
    expect(sizes(...two, merged)).toEqual([10_000, 9_500]);
    // 4,000 lines: the grid's 8 and ticks that belong to nothing.
    const ticks = (n: number) =>
      Array.from({ length: n }, (_, k) =>
        level(400 + 2 * Math.floor(k / 40), 20 * (k % 40), 20 * (k % 40) + 10),
      );
    expect(find([...gridLines(XS, YS), ...ticks(3_992)])).toHaveLength(1);
    expect(find([...gridLines(XS, YS), ...ticks(3_993)])).toEqual([]);
  });

  it("takes bounded work, however many cells its marks are over", () => {
    const xs = Array.from({ length: 64 }, (_, k) => 10 + 9 * k);
    const ys = Array.from({ length: 150 }, (_, k) => 10 + 9 * k);
    const words = wordEach([10, 19], ys).map((b, k) => ({
      ...b,
      lines: block(10.5, ys[k]! + 0.5, "x").lines,
    }));
    const box = [10, 10, xs.at(-1)!, ys.at(-1)!] as const;
    const marks = (n: number) =>
      Array.from({ length: n }, () => ({ box, op: 0 }));
    expect(find(gridLines(xs, ys), words, { marks: marks(5) })).toHaveLength(1);
    expect(find(gridLines(xs, ys), words, { marks: marks(500) })).toEqual([]);
  });
});

it("a mark of no width beside text does not stop the page's reading", () => {
  // An accent of its own, where a letter with no width was drawn.
  const accent = (x: number, y: number): FlowBlock => {
    const box = { xMin: x, xMax: x, yMin: y, yMax: y + 10 };
    return {
      flow: 0,
      lines: [{ ...box, words: [{ ...box, text: "\u0301" }] }],
    };
  };
  const text = (blocks: FlowBlock[]) =>
    flowPageText(flowText({ pageCount: 1, pages: [pageOf(blocks)] }).pages[0]!);
  const read = text([
    block(100, 100, "Harbour"),
    accent(150, 111),
    block(60, 260, "one two three four five six seven eight nine ten eleven"),
  ]);
  expect(read).toContain("Harbour");
  expect(read).toContain("\u0301");
  // In a column of nothing else, left of a column of text.
  const beside = text([
    accent(60, 100),
    block(150, 100, "Harbour"),
    block(150, 130, "Market"),
    accent(60, 130),
  ]);
  expect(beside.match(/\u0301/g)).toHaveLength(2);
  expect(beside).toContain("Market");
});

it("takes bounded work for all grids of a page together", () => {
  // Each grid alone is cheap; until 2026-12-27 each had a budget of its own.
  const at = Array.from({ length: 150 }, (_, k) => [
    20 + 60 * (k % 10),
    20 + 50 * Math.floor(k / 10),
  ]);
  const grids = at.map(([x, y]) => ({
    xs: [x!, x! + 25, x! + 50],
    ys: [y!, y! + 15, y! + 30],
  }));
  const lines = grids.flatMap(({ xs, ys }) => gridLines(xs, ys));
  const words = at.map(([x, y]) => block(x! + 2, y! + 2, "abc"));
  const page = pageOf([
    ...words,
    ...at.map(([x, y]) => block(x! + 2, y! + 17, "def")),
  ]);
  const looked = (marks: number) => {
    const work = { left: PAGE_WORK };
    const rules = {
      lines,
      marks: Array.from({ length: marks }, () => ({
        box: [0, 0, 620, 800] as const,
        color: "FFEEDD",
        op: 0,
      })),
    };
    return { found: ruledTables(rules, page, [], work).length, work };
  };
  const few = looked(3);
  expect(few.found).toBe(150);
  const many = looked(5_000);
  expect(many.found).toBe(0);
  // It stopped there, and did not look at the other grids.
  expect(many.work.left).toBeGreaterThan(-20_000);
});

it("stops looking at a mark's cells once its work is used up", () => {
  const xs = Array.from({ length: 51 }, (_, k) => 10 * k);
  const ys = Array.from({ length: 51 }, (_, k) => 10 * k);
  const work = { left: 200 };
  const words = xs.slice(1).map((_, k) => block(xs[k]! + 1, ys[k]! + 1, "a"));
  const marks = [{ box: [0, 0, 500, 500] as const, color: "FFEEDD", op: 0 }];
  const rules = { lines: gridLines(xs, ys), marks };
  expect(ruledTables(rules, pageOf(words), [], { ...work })).toEqual([]);
  ruledTables(rules, pageOf(words), [], work);
  expect(work.left).toBeGreaterThan(-60);
  // With enough of it, a table; and going through marks elsewhere is work.
  expect(ruledTables(rules, pageOf(words), [])).toHaveLength(1);
  const far = Array.from({ length: 16_000 }, () => ({
    box: [600, 600, 610, 610] as const,
    op: 0,
  }));
  const used = { left: PAGE_WORK };
  ruledTables({ lines: rules.lines, marks: far }, pageOf(words), [], used);
  expect(PAGE_WORK - used.left).toBeGreaterThanOrEqual(1_000);
});

describe("what is kept of a page's drawing", () => {
  const mark = (...box: [number, number, number, number]) => ({ box, op: 0 });

  it("is the lines near its grids, and what is painted over them", () => {
    const grid = gridLines(XS, YS);
    const kept = rulesOfGrids({
      lines: [...grid, level(500, 100, 400)],
      marks: [mark(110, 110, 120, 120), mark(110, 510, 120, 520)],
    })!;
    expect(kept.lines).toEqual(grid);
    expect(kept.marks).toHaveLength(1);
    expect(ruledTables(kept, pageOf(wordEach()), [])).toHaveLength(1);
  });

  it("is nothing without a grid, or of a drawing", () => {
    const rules = (lines: DrawnLine[]) => rulesOfGrids({ lines, marks: [] });
    expect(rules(YS.map((y) => level(y, 100, 400)))).toBeUndefined();
    const ticks = Array.from({ length: 4_100 }, (_, k) =>
      level(400 + 2 * Math.floor(k / 40), 20 * (k % 40), 20 * (k % 40) + 10),
    );
    expect(rules([...gridLines(XS, YS), ...ticks])).toBeUndefined();
    // Too many grids are a drawing as well.
    const many = (n: number) =>
      Array.from({ length: n }, (_, k) => {
        const [x, y] = [40 * (k % 20), 40 * Math.floor(k / 20)];
        return gridLines([x, x + 15, x + 30], [y, y + 15, y + 30]);
      }).flat();
    expect(rules(many(200))).toBeDefined();
    expect(rules(many(201))).toBeUndefined();
  });
});

describe("the text of a page with a drawn table", () => {
  const read = (lines: readonly DrawnLine[], blocks: FlowBlock[]) => {
    const layout = { pageCount: 1, pages: [pageOf(blocks)] };
    const flow = flowText(layout);
    const rules = new Map<number, PageRules>([[1, { lines, marks: [] }]]);
    const steps = ruledFlowSteps(layout, flow, rules, DOCUMENT_WORK);
    return { flow, drawn: atOnce(steps) };
  };
  const wordsOf = (text: string) => text.split(/\s+/).sort();

  it("is the very same object when the page has no grid", () => {
    const { flow, drawn } = read(gridLines([100, 400], YS), wordEach());
    expect(drawn).toBe(flow);
    expect(read(gridLines(XS, YS), wordEach()).drawn).not.toBe(flow);
  });

  it("gives each table a number of its own, below those the words make", () => {
    const low = YS.map((y) => y + 200);
    const { drawn } = read(
      [...gridLines(XS, YS), ...gridLines(XS, low)],
      [...wordEach(), ...wordEach(XS, low)],
    );
    const ids = drawn.pages[0]!.tables!.flatMap((t) => (t ? [t.table] : []));
    expect(ids).toEqual([-1, -1, -1, -2, -2, -2]);
  });

  it("comes after a block's line that stands over it, not before it", () => {
    // One block of poppler's: a caption and the first cells under it.
    const caption = block(100, 85, "Caption");
    const inside = block(105, 105, "r0c0");
    const { drawn } = read(gridLines(XS, YS), [
      { ...caption, lines: [...caption.lines, ...inside.lines] },
      ...wordEach().slice(1),
    ]);
    expect(drawn.pages[0]!.paragraphs.slice(0, 2)).toEqual([
      ["Caption"],
      ["r0c0", "r0c1", "r0c2"],
    ]);
    // And before one that goes on under it.
    const after = block(100, 195, "Note");
    const under = read(gridLines(XS, YS), [
      { ...after, lines: [...inside.lines, ...after.lines] },
      ...wordEach().slice(1),
    ]).drawn.pages[0]!;
    expect(under.paragraphs.at(-1)).toEqual(["Note"]);
  });

  it("looks at no more pages once the whole document's work is used up", () => {
    // Of the whole of it, which would take seconds, only the size is held.
    expect(DOCUMENT_WORK).toBe(20 * PAGE_WORK);
    const pages = Array.from({ length: 6 }, (_, k) => ({
      ...pageOf(wordEach()),
      pageNumber: k + 1,
    }));
    const layout = { pageCount: pages.length, pages };
    const tables = (dear: number) => {
      // Each paints over all nine cells: such a page costs some 90,000.
      const marks = Array.from({ length: 5_000 }, () => ({
        box: [90, 90, 410, 200] as const,
        alpha: 0.5,
        color: "FFEEDD",
        op: 0,
      }));
      const rules = new Map<number, PageRules>(
        pages.map(({ pageNumber }) => [
          pageNumber,
          {
            lines: gridLines(XS, YS),
            marks: marks.slice(0, pageNumber <= dear ? undefined : 1),
          },
        ]),
      );
      const steps = ruledFlowSteps(layout, flowText(layout), rules, 200_000);
      return atOnce(steps)
        .pages.filter((p) => p.tables?.some((t) => t?.ruled))
        .map((p) => p.pageNumber);
    };
    expect(tables(2)).toEqual([1, 2, 3, 4, 5, 6]);
    // The third such page uses it up: the cheap ones keep their words.
    expect(tables(3)).toEqual([1, 2]);
  });

  it("has a row of cells for each drawn row, between the text around it", () => {
    const { flow, drawn } = read(gridLines(XS, YS), [
      block(100, 60, "Before the table"),
      ...wordEach(),
      block(100, 230, "After the table"),
    ]);
    const [page] = drawn.pages;
    expect(page!.paragraphs).toEqual([
      ["Before the table"],
      ["r0c0", "r0c1", "r0c2"],
      ["r1c0", "r1c1", "r1c2"],
      ["r2c0", "r2c1", "r2c2"],
      ["After the table"],
    ]);
    expect(page!.tables!.map((t) => t?.ruled?.row)).toEqual([
      undefined,
      0,
      1,
      2,
      undefined,
    ]);
    expect(wordsOf(flowPageText(page!))).toEqual(
      wordsOf(flowPageText(flow.pages[0]!)),
    );
  });

  it("keeps a line of poppler's that runs over two cells and out of the grid", () => {
    const line = block(105, 105, "one two three four five six seven eight");
    // Its words: in the first two cells, and past the last line at 300.
    const { drawn } = read(gridLines([100, 172, 243, 300], YS), [
      { ...line, lines: line.lines.map((l) => ({ ...l })) },
      ...wordEach([100, 172, 243, 300], YS).slice(3),
    ]);
    const text = flowPageText(drawn.pages[0]!);
    expect(wordsOf(text).filter((w) => !/^r/.test(w))).toEqual(
      "eight five four one seven six three two".split(" "),
    );
    expect(drawn.pages[0]!.paragraphs[0]).toEqual([
      "one two three",
      "four five six",
      "seven eight",
    ]);
  });

  it("starts a paragraph in a cell where the next word had room (rule D)", () => {
    const cell = (...lines: string[]) =>
      read(gridLines(XS, [100, 160, 190, 220]), [
        block(105, 105, ...lines),
        ...wordEach(XS, [100, 160, 190, 220]).slice(1),
      ]).drawn.pages[0]!.paragraphs[0]![0];
    expect(cell("1 Name", "Anna Petrova")).toBe("1 Name\nAnna Petrova");
    // 90 points of room: 18 letters.
    expect(cell("the council met on", "Tuesday about the", "harbour")).toBe(
      "the council met on Tuesday about the harbour",
    );
    // It would have fitted, but a small letter goes on unless there was room
    // to spare; so does a hyphen.
    expect(cell("the council met", "a day")).toBe("the council met a day");
    expect(cell("the", "a day")).toBe("the\na day");
    expect(cell("the har-", "bour")).not.toContain("\n");
  });
});
