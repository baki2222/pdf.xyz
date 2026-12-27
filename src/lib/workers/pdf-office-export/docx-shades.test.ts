/**
 * What stands behind a table's words (`./docx-shades`, 2026-12-27): the words
 * the page reader could not match, which the engine's own test cannot make.
 */
import { describe, expect, it } from "vitest";
import { runKey } from "./docx-run-style";
import { shadedRow, shadedText } from "./docx-shades";

const NAVY = "003366";
const white = (text: string, ground?: string) => [
  [{ text, style: { color: "FFFFFF", ...(ground ? { ground } : {}) } }],
];
const unmatched = (text: string) => [[{ text, style: null }]];
const black = (text: string) => [[{ text, style: {} }]];

describe("the shading of a row found by its words", () => {
  it("goes on under a cell without words, or whose words were not matched", () => {
    const row = shadedRow([white("a", NAVY), null, unmatched("b")]);
    expect(row.fills).toEqual([NAVY, NAVY, NAVY]);
    const blank = [[{ text: " ", style: {} }]];
    expect(shadedRow([white("a", NAVY), blank]).fills).toEqual([NAVY, NAVY]);
  });

  it("stops at a cell whose words stand on white, or on another colour", () => {
    expect(
      shadedRow([white("a", NAVY), black("b"), unmatched("c")]).fills,
    ).toEqual([NAVY, undefined, undefined]);
    expect(
      shadedRow([white("a", NAVY), white("b", "990033"), unmatched("c"), null])
        .fills,
    ).toEqual([NAVY, "990033", undefined, undefined]);
  });

  it("shades nothing in a row whose words were not matched", () => {
    expect(shadedRow([unmatched("a"), unmatched("b")]).fills).toBeUndefined();
  });
});

describe("the shading of a line of text", () => {
  const run = (text: string, ground?: string) => white(text, ground)[0]![0]!;
  const grounds = (...runs: ReturnType<typeof run>[]) =>
    shadedText([runs]).runs[0]!.map(
      ({ style }) => (style as { ground?: string } | null)?.ground,
    );

  it("keeps a label, however many white words are beside it", () => {
    expect(
      grounds(run("Many words of a dark page "), run("LATE", "990033")),
    ).toEqual([undefined, "990033"]);
  });

  it("keeps the colours when most of the words stand on one", () => {
    const runs = [run("LATE", "990033"), run(" a "), run("PAID", "006633")];
    expect(grounds(...runs)).toEqual(["990033", undefined, "006633"]);
  });

  it("does not take a word of a dark page and one on white for one run", () => {
    const color = "CCCCCC";
    expect(runKey({ color, pale: true })).not.toBe(runKey({ color }));
  });
});
