import { describe, expect, it } from "vitest";
import { headingPairs } from "./heading-columns";

/** Rows as they look: "x" is a filled cell, the heading row first. */
const pairs = (...rows: string[]) =>
  headingPairs(rows.map((row) => [...row].map((cell) => cell === "x")));

describe("headingPairs: a heading that stands clear of its values", () => {
  it("is put over them, whichever side it stands on", () => {
    expect(pairs("x.x.x.", ".x.x.x", ".x.x.x")).toEqual([0, 0, 1, 1, 2, 2]);
    expect(pairs(".x.x", "x.x.", "x.x.")).toEqual([0, 0, 1, 1]);
    expect(pairs("xx.", "x.x")).toEqual([0, 1, 1]);
  });

  it("an odd one out may lack its other half: nothing is joined", () => {
    expect(pairs("x.x", ".x.")).toEqual([0, 1, 2]);
    expect(pairs(".x.", "x.x")).toEqual([0, 1, 2]);
  });

  it("whole columns and empty ones stay as they are", () => {
    expect(pairs("xxx", "xxx")).toEqual([0, 1, 2]);
    expect(pairs("x.x", "x.x")).toEqual([0, 1, 2]);
    expect(pairs("xx", "..")).toEqual([0, 1]);
    expect(headingPairs([])).toEqual([]);
  });
});
