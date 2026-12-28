import { describe, expect, it } from "vitest";
import {
  drawsByUnicode,
  type PlacedLine,
  paragraphPlaces,
  signedAlone,
} from "./reading-numbers";

const free = () => undefined;
/** A line of 10-point text that starts at x 500 and is so many ems wide. */
const line = (
  base: number,
  ems: number,
  more: Partial<PlacedLine> = {},
): PlacedLine => ({
  x0: 500 - 10 * ems,
  x1: 500,
  base,
  em: 10,
  word: 40,
  isNumbered: false,
  ...more,
});
const goesOnInto = (lines: PlacedLine[]) =>
  paragraphPlaces(lines, free).map(({ starts }) => !starts);

describe("which program draws a number as Unicode has it", () => {
  it("is told by the Producer of those that were measured, and no other", () => {
    for (const name of ["Skia/PDF m149", "Skia/PDF", "LibreOffice 7.4"])
      expect(drawsByUnicode(name), name).toBe(true);
    for (const name of [
      undefined,
      "",
      "Microsoft® Word for Microsoft 365",
      "Acrobat Distiller 23.0",
      "LibreOfficeish 1",
      "made with LibreOffice",
    ])
      expect(drawsByUnicode(name), String(name)).toBe(false);
  });
});

describe("an amount with a sign by itself in a cell", () => {
  it("is read as it is drawn when its sign is in front", () => {
    for (const amount of ["-120.00", "-$120.00", "-Rs120.00", "+Rs.50"])
      expect(signedAlone(amount), amount).toBe("asDrawn");
    expect(signedAlone("120.00-")).toBe("signFirst");
    // CONTROL: no word is an amount.
    for (const text of ["-Total 5", "-Rs", "Rs120.00", "-A-12"])
      expect(signedAlone(text), text).toBeNull();
  });
});

describe("where a line stands in its paragraph", () => {
  it("goes on below when the next first word had no room left", () => {
    expect(goesOnInto([line(100, 30), line(115, 28), line(130, 9)])).toEqual([
      false,
      true,
      true,
    ]);
    // CONTROL: the line above ends early, with room for the word.
    expect(goesOnInto([line(100, 24), line(115, 30)])).toEqual([false, false]);
    expect(paragraphPlaces([line(100, 30), line(115, 9)], free)).toEqual([
      { starts: true, wraps: true },
      { starts: false, wraps: false },
    ]);
  });

  it("is found in whatever order the lines come", () => {
    expect(goesOnInto([line(130, 9), line(100, 30), line(115, 28)])).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("is a new one after a gap, at another edge and in another size", () => {
    const first = line(100, 30);
    expect(goesOnInto([first, line(123, 9)])).toEqual([false, false]);
    expect(goesOnInto([first, line(121, 9)])).toEqual([false, true]);
    expect(goesOnInto([first, line(115, 9, { x1: 494 })])[1]).toBe(false);
    expect(goesOnInto([first, line(115, 9, { x1: 499 })])[1]).toBe(true);
    expect(goesOnInto([first, line(115, 9, { em: 12 })])[1]).toBe(false);
  });

  it("in a narrow column needs three full lines, not all with a number first", () => {
    const column = [line(100, 15), line(115, 15), line(130, 9)];
    expect(goesOnInto(column)).toEqual([false, true, true]);
    expect(goesOnInto(column.slice(0, 2))).toEqual([false, false]);
    // A list: one line of it ends early.
    const list = [line(100, 13), line(115, 15), line(130, 14), line(145, 9)];
    expect(goesOnInto([line(85, 9), ...list])).toEqual(Array(5).fill(false));
    // A list of dates: every line of it starts with one.
    expect(goesOnInto(column.map((l) => ({ ...l, isNumbered: true })))).toEqual(
      [false, false, false],
    );
    expect(goesOnInto([line(100, 11), line(115, 11), line(130, 9)])).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("takes a few looks for each line", () => {
    let looks = 0;
    const lines = Array.from({ length: 5_000 }, (_, i) =>
      line(100 + (i % 7), 30),
    );
    paragraphPlaces(lines, (steps) => {
      looks += steps;
    });
    expect(looks).toBeGreaterThanOrEqual(lines.length);
    expect(looks).toBeLessThanOrEqual(8 * lines.length);
  });
});
