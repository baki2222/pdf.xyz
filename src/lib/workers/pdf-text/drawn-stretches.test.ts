/**
 * The rules of `./drawn-stretches`, one at a time, each on glyphs that only
 * that rule can tell. `whole-words.test.ts` has them on real pages.
 */
import { describe, expect, it } from "vitest";
import { atOnce } from "../breathe";
import {
  type DrawnGlyph,
  stretchSteps,
  TOUCHES,
  TOUCHES_ACROSS,
  TOUCHES_IN_NUMBER,
  TOUCHES_WHERE_SPACED,
} from "./drawn-stretches";

const KA = "ক";
const RA = "র";
const U_SIGN = "\u09c1";
const E_SIGN = "\u09c7";
/** A row of 10-point letters, each `[text, from, to]` in ems. */
type Given = [
  text: string,
  from: number,
  to: number,
  more?: Partial<DrawnGlyph>,
];
const glyphs = (...given: Given[]): DrawnGlyph[] =>
  given.map(([text, from, to, more]) => ({
    object: 1,
    x: from * 10,
    end: to * 10,
    y: 100,
    size: 10,
    text,
    shape: `f ${text}`,
    font: "f",
    ...more,
  }));
/** How many glyphs each stretch has. */
const stretches = (...given: Given[]) =>
  atOnce(stretchSteps(glyphs(...given))).map((s) => s.starts.length);
const other = { object: 2 };

describe("which letters stand together", () => {
  it("a gap is measured from the farthest glyph, not the last", () => {
    // The sign is drawn back over the first letter and ends there.
    expect(stretches([KA, 0, 1], [U_SIGN, 0.4, 0.7], [RA, 1, 1.6])).toEqual([
      3,
    ]);
    expect(stretches([KA, 0, 1], [U_SIGN, 0.4, 0.7], [RA, 1.3, 1.9])).toEqual([
      2, 1,
    ]);
  });

  it("a sign without a width neither ends a word nor moves its end", () => {
    // Drawn half an em ahead, as Word does it; the letter follows the first.
    expect(stretches([KA, 0, 1], [U_SIGN, 1.4, 1.4], [RA, 1, 1.6])).toEqual([
      3,
    ]);
    // The word after it is still a word of its own.
    expect(stretches([KA, 0, 1], [U_SIGN, 1.4, 1.4], [RA, 1.4, 2])).toEqual([
      2, 1,
    ]);
    expect(stretches([KA, 0, 1], [U_SIGN, 1.7, 1.7])).toEqual([1, 1]);
  });

  it("in one text object, up to a tenth of an em", () => {
    expect(TOUCHES).toBe(0.1);
    expect(stretches([KA, 0, 1], [RA, 1.09, 1.7])).toEqual([2]);
    expect(stretches([KA, 0, 1], [RA, 1.11, 1.7])).toEqual([1, 1]);
  });

  it("up to a fifth only where the page puts its words apart with a space", () => {
    expect(TOUCHES_WHERE_SPACED).toBe(0.2);
    const spaced: Given[] = [
      [KA, 0, 1],
      [" ", 1, 1.3],
      [RA, 1.3, 2],
    ];
    expect(stretches(...spaced, [KA, 2.18, 3])).toEqual([1, 2]);
    // A row of cells in one object, none with a space between: a table.
    expect(
      stretches(...spaced, [KA, 2.18, 3], [RA, 4, 4.6], [KA, 6, 7]),
    ).toEqual([1, 1, 1, 1, 1]);
    // A gap beside a sign without a width says nothing of that.
    expect(stretches(...spaced, [U_SIGN, 2.3, 2.3], [KA, 2.18, 3])).toEqual([
      1, 3,
    ]);
  });

  it("two text objects may be two cells: a twentieth of an em", () => {
    expect(TOUCHES_ACROSS).toBe(0.05);
    expect(stretches([KA, 0, 1], [RA, 1.04, 1.7, other])).toEqual([2]);
    expect(stretches([KA, 0, 1], [RA, 1.06, 1.7, other])).toEqual([1, 1]);
    // They may not lie over each other either, but a sign goes over its letter.
    expect(stretches([KA, 0, 1], [RA, 0.6, 1.2, other])).toEqual([1, 1]);
    expect(stretches([KA, 0, 1], [U_SIGN, 0.2, 0.7, other])).toEqual([2]);
    // A cell can end with a sign, and the next one begin over it.
    expect(
      stretches([KA, 0, 1], [U_SIGN, 0.4, 0.7], [RA, 0.4, 1, other]),
    ).toEqual([2, 1]);
  });

  it("a row of cells with narrow gaps and no space is no word either", () => {
    const spaced: Given[] = [
      [KA, 0, 1],
      [" ", 1, 1.3],
      [RA, 1.3, 2],
    ];
    /** `n` letters of one text object, each 0.15 em after the last. */
    const row = (n: number): Given[] =>
      Array.from({ length: n }, (_, i) => [
        KA,
        9 + i * 1.15,
        10 + i * 1.15,
        other,
      ]);
    expect(stretches(...spaced, ...row(4))).toEqual([1, 1, 1, 1, 1, 1]);
    // CONTROLS: fewer of them are the insides of a word, and so are as many
    // in a line that puts its words apart with a space.
    expect(stretches(...spaced, ...row(3))).toEqual([1, 1, 3]);
    const space: Given = [" ", 13.45, 13.7, other];
    expect(
      stretches(...spaced, ...row(4), space, [KA, 13.8, 14, other]),
    ).toEqual([1, 1, 4, 1]);
  });

  it("beside a sign inside a number they may be 0.12 em apart, and only there", () => {
    expect(TOUCHES_IN_NUMBER).toBe(0.12);
    expect(
      stretches(["৫", 0, 1], [",", 1.11, 1.3, other], ["০", 1.41, 2]),
    ).toEqual([3]);
    // Two digits so far apart are two amounts of a bank statement: "৫০০.০০"
    // and "৭২,৭৩০.৫০" were one number.
    expect(stretches(["০", 0, 1], ["৭", 1.11, 1.7, other])).toEqual([1, 1]);
    expect(stretches(["৫", 0, 1], [".", 1.11, 1.3, other])).toEqual([2]);
    expect(stretches([".", 0, 1], ["৫", 1.11, 1.3, other])).toEqual([1, 1]);
    expect(stretches(["৫", 0, 1], [KA, 1.11, 1.7, other])).toEqual([1, 1]);
  });

  it("a space that is drawn keeps two words apart, whenever it is drawn", () => {
    const first: Given = [KA, 0, 1];
    const space: Given = [" ", 0.95, 1.08];
    const second: Given = [RA, 1.04, 1.7];
    expect(stretches(first, space, second)).toEqual([1, 1]);
    // Chrome draws the spaces of a justified line after its words.
    expect(stretches(first, second, space)).toEqual([1, 1]);
    // Without it the same letters are one word: the space did it.
    expect(stretches(first, second)).toEqual([2]);
  });

  it("a letter's shape that is only NAMED a space is no space", () => {
    // Word names the shape of a vowel sign so where a font has both.
    const named: Given[] = [
      ["ম", 0, 0.6],
      [" ", 0.6, 1, { shape: "f 77" }],
      ["\u09be", 0.8, 1.1],
      ["ট", 1.05, 1.6],
    ];
    expect(stretches(...named)).toEqual([3]);
    // The same shape with room of its own is one, all over the page.
    expect(
      stretches(...named, [" ", 1.6, 2, { shape: "f 77" }], [KA, 2, 3]),
    ).toEqual([1, 2, 1]);
  });

  it("the sign written before its letter begins a word", () => {
    // Over the end of the cell before it: a sign that follows would belong.
    expect(stretches([KA, 0, 1], [E_SIGN, 0.4, 0.8, other])).toEqual([1, 1]);
  });

  it("a glyph on another line, or on a turned one, ends the stretch", () => {
    expect(stretches([KA, 0, 1], [RA, 1, 1.6, { y: 120 }])).toEqual([1, 1]);
    const [a, b] = glyphs([KA, 0, 1], [RA, 1, 1.6]);
    expect(
      atOnce(stretchSteps([a!, null, b!])).map((s) => s.starts.length),
    ).toEqual([1, 1]);
  });
});

describe("its cost", () => {
  /** How often a glyph's place is read for `n` letters and spaces of a row. */
  function reads(n: number): number {
    let count = 0;
    const row = Array.from({ length: n }, (_, i): DrawnGlyph => {
      const text = i % 5 === 4 ? " " : KA;
      const [g] = glyphs([text, i * 0.5, i * 0.5 + 0.5]);
      const { x } = g!;
      return Object.defineProperty(g!, "x", {
        enumerable: true,
        get: () => {
          count += 1;
          return x;
        },
      });
    });
    expect(atOnce(stretchSteps(row)).length).toBe(Math.ceil(n / 5));
    return count;
  }

  it("twice the glyphs in ONE row take about twice the work", () => {
    const once = reads(20_000);
    expect(once).toBeGreaterThan(20_000);
    expect(reads(40_000) / once).toBeLessThan(2.5);
  });
});
