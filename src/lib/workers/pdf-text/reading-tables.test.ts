import { describe, expect, it } from "vitest";
import { bboxPages, drawnWord } from "@/tests/bbox-page";
import { gridOf } from "../pdf-office-export/layout-grid";
import { parseBboxFlow } from "./parse";
import { sheetLines, turnedPages } from "./reading-tables";

const turned = (xhtml: string) => {
  const steps = turnedPages(parseBboxFlow(xhtml));
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
};
const HEBREW = drawnWord("שלום");
/** Before a text that starts at the right, up to the workbook (`./sheet-marks`). */
const RIGHT = "\u2067";

describe("turnedPages", () => {
  it("names only pages that are turned: an English document has none", () => {
    expect(turned(bboxPages([[[72, "Hello"]]], [[[72, "12"]]])).size).toBe(0);
  });

  it("a page of figures has the side of the lettered page before it, over any number of them", () => {
    const pages = turned(
      bboxPages(
        [[[72, "12"]]],
        [[[400, HEBREW]]],
        [[[72, "12"]]],
        [],
        [[[72, "13"]]],
        [[[72, "Hello"]]],
        [[[72, "14"]]],
      ),
    );
    expect([...pages.keys()]).toEqual([2, 3, 5]);
    expect([...pages.values()].every((page) => page.rightToLeft)).toBe(true);
  });
});

describe("sheetLines", () => {
  const lines = (xhtml: string) => sheetLines(turned(xhtml).get(1)!.page);
  const texts = (xhtml: string) =>
    lines(xhtml).map((runs) => runs.map((run) => run.text));

  it("words of one row are one line whatever block they came in, first the rightmost", () => {
    expect(
      texts(
        bboxPages([
          [
            [100, "4"],
            [400, HEBREW],
          ],
          [[400, HEBREW]],
        ]),
      ),
    ).toEqual([[RIGHT + "שלום", "4"], [RIGHT + "שלום"]]);
  });

  it("a wide space down the page is an empty line, a narrow one is none", () => {
    const gap = (rows: number) =>
      texts(
        bboxPages([
          [[400, HEBREW]],
          ...Array.from({ length: rows }, () => []),
          [[400, HEBREW]],
        ]),
      );
    const line = [RIGHT + "שלום"];
    expect(gap(0)).toEqual([line, line]);
    expect(gap(1)).toEqual([line, [], line]);
  });

  it("text written up the page comes last, on a line of its own, and is no column", () => {
    const upright = bboxPages([
      [
        [100, "4"],
        [400, HEBREW],
      ],
      [
        [100, "5"],
        [400, HEBREW],
      ],
    ]);
    const tall = (y: number) =>
      `<word xMin="20" yMin="${y}" xMax="32" yMax="${y + 60}">${HEBREW}</word>`;
    const xhtml = upright.replace(
      "</flow>",
      `<block xMin="20" yMin="60" xMax="32" yMax="190">\n<line xMin="20" yMin="60" xMax="32" yMax="190">\n${tall(60)}\n${tall(130)}\n</line>\n</block>\n</flow>`,
    );
    const read = lines(xhtml);
    expect(read.slice(0, 2).map((runs) => runs.length)).toEqual([2, 2]);
    expect(read.at(-2)).toEqual([]);
    expect(read.at(-1)).toHaveLength(1);
    expect(read).toHaveLength(4);
  });

  it("runs that leave nearly every column empty are no table, a sparse table is one", () => {
    const steps = (rows: number) =>
      Array.from({ length: rows }, (_, i) => [
        { text: "a", start: i * 20, end: i * 20 + 9 },
        { text: "b", start: 9000 + i * 20, end: 9000 + i * 20 + 9 },
      ]);
    expect(gridOf(steps(200), true)).toEqual(steps(200).map(() => ["a b"]));
    expect(gridOf(steps(40), true)[1]!.length).toBeGreaterThan(30);
  });

  it("columns that nearly touch are kept apart in the grid", () => {
    const run = (text: string, start: number, end: number) => ({
      text,
      start,
      end,
    });
    expect(
      gridOf([
        [run("a", 0, 10), run("b", 11, 20)],
        [run("c", 0, 10), run("d", 11, 20)],
      ]),
    ).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });
});
