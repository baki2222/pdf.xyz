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
import { ruledFlowSteps } from "./ruled-flow";
import {
  ruledTables,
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
    // Half of the middle side is gone: its two slots are one cell.
    expect(textsOf(find(split(24))[0]!)).toHaveLength(8);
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
    const cells = textsOf(find(lines)[0]!);
    expect(cells).toContainEqual([0, 1, 1, 2, "r0c1 r0c2"]);
    expect(cells).toContainEqual([1, 0, 2, 1, "r1c0 r2c0"]);
    expect(cells).toHaveLength(7);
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
});

describe("the text of a page with a drawn table", () => {
  const read = (lines: readonly DrawnLine[], blocks: FlowBlock[]) => {
    const layout = { pageCount: 1, pages: [pageOf(blocks)] };
    const flow = flowText(layout);
    const rules = new Map<number, PageRules>([[1, { lines, marks: [] }]]);
    return { flow, drawn: atOnce(ruledFlowSteps(layout, flow, rules)) };
  };
  const wordsOf = (text: string) => text.split(/\s+/).sort();

  it("is the very same object when the page has no grid", () => {
    const { flow, drawn } = read(gridLines([100, 400], YS), wordEach());
    expect(drawn).toBe(flow);
    expect(read(gridLines(XS, YS), wordEach()).drawn).not.toBe(flow);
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
