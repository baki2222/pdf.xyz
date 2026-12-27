/**
 * The colour of each cell of a drawn table (`./cell-fills`, 2026-12-27), as
 * the table finder gives it. The words and the lines are always the same; only
 * what is painted differs.
 */
import { describe, expect, it } from "vitest";
import { cellFills } from "./cell-fills";
import {
  PAGE_WORK,
  ruledTables,
  type DrawnBox,
  type DrawnLine,
  type DrawnMark,
} from "./ruled";

const XS = [100, 200, 300, 400];
const YS = [100, 130, 160, 190];
const line = (...box: [number, number, number, number]): DrawnLine => ({
  box,
  width: 1,
  color: "000000",
  op: 50,
});
const LINES = [
  ...YS.map((y) => line(100, y - 0.5, 400, y + 0.5)),
  ...XS.map((x) => line(x - 0.5, 100, x + 0.5, 190)),
];
const page = {
  pageNumber: 1,
  blocks: YS.slice(1).flatMap((_, r) =>
    XS.slice(1).map((_, c) => {
      const box = {
        xMin: XS[c]! + 5,
        xMax: XS[c]! + 25,
        yMin: YS[r]! + 5,
        yMax: YS[r]! + 15,
      };
      const words = [{ ...box, text: `r${r}c${c}` }];
      return { flow: 0, lines: [{ ...box, words }] };
    }),
  ),
};
const FIRST: DrawnBox = [100, 100, 200, 130];
const HEAD: DrawnBox = [100, 100, 400, 130];
const TABLE: DrawnBox = [100, 100, 400, 190];

/** Each cell's fill, row by row; the marks are painted in this order. */
function fillsOf(...marks: Omit<DrawnMark, "op">[]) {
  const tables = ruledTables(
    { lines: LINES, marks: marks.map((m, op) => ({ ...m, op })) },
    page,
    [],
  );
  expect(tables).toHaveLength(1);
  return tables[0]!.grid.cells.map((c) => c.fill);
}
const first = (...marks: Omit<DrawnMark, "op">[]) => fillsOf(...marks)[0];
const BLUE = "4472C4";
const NONE = undefined;

describe("the colour of a cell", () => {
  it("is what fills it: a cell of its own, or a whole row at once", () => {
    expect(fillsOf()).toEqual(Array(9).fill(NONE));
    expect(fillsOf({ box: FIRST, color: BLUE })).toEqual([
      BLUE,
      ...Array(8).fill(NONE),
    ]);
    expect(fillsOf({ box: HEAD, color: BLUE })).toEqual([
      ...Array(3).fill(BLUE),
      ...Array(6).fill(NONE),
    ]);
  });

  it("is what was painted last, in the page's order", () => {
    const panel = { box: [90, 90, 410, 200] as const, color: "212529" };
    const paper = { box: TABLE, color: "FFFFFF" };
    expect(fillsOf(panel, paper)).toEqual(Array(9).fill(NONE));
    expect(fillsOf(paper, panel)).toEqual(Array(9).fill("212529"));
    // The page's order is the operators', not the list's.
    const tables = ruledTables(
      {
        lines: LINES,
        marks: [
          { ...paper, op: 2 },
          { ...panel, op: 1 },
        ],
      },
      page,
      [],
    );
    expect(tables[0]!.grid.cells[0]!.fill).toBeUndefined();
  });

  it("is mixed with what is under it, when it is seen through", () => {
    const tint = { box: TABLE, color: "000000", alpha: 0.05 };
    expect(first(tint)).toBe("F2F2F2");
    expect(first(tint, tint)).toBe("E6E6E6");
    expect(
      first(
        { box: FIRST, color: "FF0000" },
        { box: TABLE, color: "0000FF", alpha: 0.5 },
      ),
    ).toBe("800080");
  });

  it("is not changed by a tick, a marked word or a line around it", () => {
    const fill = { box: FIRST, color: BLUE };
    expect(first(fill, { box: [104, 104, 114, 114] })).toBe(BLUE);
    expect(first(fill, { box: [105, 105, 130, 115], color: "FFFF00" })).toBe(
      BLUE,
    );
    expect(first(fill, { box: [101, 101, 199, 129], outline: true })).toBe(
      BLUE,
    );
    // Word: the cell, and then each of its lines, in one colour.
    expect(first(fill, { box: [115, 105, 185, 125], color: BLUE })).toBe(BLUE);
  });

  it("is unknown when a good part of it is something else", () => {
    // Never "none": white words may stand on the part that is dark.
    expect(first({ box: [100, 100, 150, 130], color: BLUE })).toBeNull();
    expect(first({ box: [100, 100, 170, 130], color: BLUE })).toBeNull();
    expect(first({ box: [100, 100, 195, 130], color: BLUE })).toBe(BLUE);
  });

  it("is unknown under a gradient or a picture, until something covers that", () => {
    const gradient = { box: FIRST };
    const picture = { box: FIRST, picture: true as const };
    for (const odd of [gradient, picture]) {
      expect(first(odd)).toBeNull();
      expect(first({ box: FIRST, color: BLUE }, odd)).toBeNull();
      expect(first(odd, { box: FIRST, color: BLUE })).toBe(BLUE);
      expect(
        first(odd, { box: FIRST, color: "000000", alpha: 0.5 }),
      ).toBeNull();
    }
    // In part of the cell, and then the whole of it covered.
    expect(
      first({ box: [100, 100, 150, 130] }, { box: FIRST, color: BLUE }),
    ).toBe(BLUE);
  });

  it("may be painted in parts, as a merged cell is a row at a time", () => {
    const [top, bottom]: DrawnBox[] = [
      [100, 100, 200, 115],
      [100, 115, 200, 130],
    ];
    expect(
      first({ box: top!, color: BLUE }, { box: bottom!, color: BLUE }),
    ).toBe(BLUE);
    expect(
      first({ box: top!, color: BLUE }, { box: bottom!, color: "FF0000" }),
    ).toBeNull();
  });

  it("is not that of a border drawn as one shape around it", () => {
    const border = {
      box: FIRST,
      color: "000000",
      hole: [100.8, 100.8, 199.2, 129.2] as const,
    };
    expect(first(border)).toBeUndefined();
    expect(first({ box: FIRST, color: BLUE }, border)).toBe(BLUE);
    expect(first({ box: FIRST, color: "000000" })).toBe("000000");
  });

  it("leaves out the rim, which a cell's own lines stand on", () => {
    const small: DrawnBox = [0, 0, 60, 10];
    const fill = (inset: number) =>
      cellFills(
        [small],
        [
          {
            box: [inset, inset, 60 - inset, 10 - inset],
            color: BLUE,
            op: 0,
          },
        ],
        () => [0],
        { left: PAGE_WORK },
      )[0];
    expect(fill(1)).toBe(BLUE);
    expect(fill(3)).toBeNull();
  });

  it("takes bounded work: too many paints, and no cell has a colour", () => {
    let asked = 0;
    const fills = (n: number) =>
      cellFills(
        [FIRST],
        Array.from({ length: n }, (_, op) => ({
          box: [100, 100, 150, 130] as const,
          color: op % 2 ? BLUE : "FF0000",
          op,
        })),
        () => {
          asked += 1;
          return [0, 0, 0];
        },
        { left: PAGE_WORK },
      );
    expect(fills(1_000)).toEqual([null]);
    expect(asked).toBe(1_000);
    asked = 0;
    fills(200_000);
    expect(asked).toBeGreaterThan(1_000);
    expect(asked).toBeLessThan(20_000);
  });
});

it("a picture over two cells makes no chart, a fill does", () => {
  const box: DrawnBox = [150, 105, 250, 125];
  const find = (mark: Omit<DrawnMark, "op">) =>
    ruledTables({ lines: LINES, marks: [{ ...mark, op: 0 }] }, page, []);
  expect(find({ box, picture: true })).toHaveLength(1);
  expect(find({ box, color: BLUE })).toEqual([]);
});
