/**
 * The pieces a right-to-left line is cut into, back in their line
 * (2026-12-27), one measure at a time. Whole pages are in
 * `reading-recordings.test.ts`; there a limit can move a long way unseen.
 */
import { describe, expect, it } from "vitest";
import type { FlowBlock, FlowLine, FlowWord } from "./parse";
import { lineOf, mendedLines, wholeLines, Work } from "./reading-lines";

const FATHA = "\u064e";
const word = (
  text: string,
  xMin: number,
  xMax: number,
  yMin = 100,
  yMax = 110,
): FlowWord => ({ text, xMin, xMax, yMin, yMax });
const line = (...words: FlowWord[]) => lineOf({} as FlowLine, words);
const block = (...lines: FlowLine[]) => ({ lines }) as FlowBlock;
const texts = (lines: readonly FlowLine[]) =>
  lines.map((l) => l.words.map((w) => w.text).join(" "));
const whole = (...lines: FlowLine[]) => wholeLines(lines, new Work(1e6));
const mended = (...blocks: FlowBlock[]) => {
  const { blocks: out, loose } = mendedLines(blocks, new Work(1e6));
  const own = [...loose].map(
    ([home, words]) => [home.text, words.map((w) => w.text).join("")] as const,
  );
  return { lines: out.flatMap((b) => b.lines), loose: own };
};

describe("wholeLines", () => {
  const right = line(word("אב", 200, 220));

  it("joins two pieces with hardly a gap, and has the size of both", () => {
    const left = line(word("גד", 180, 195, 98, 111));
    for (const pieces of [
      [right, left],
      [left, right],
    ]) {
      const [one, more] = whole(...pieces);
      expect(more).toBeUndefined();
      expect(texts([one!])).toEqual(["גד אב"]);
      expect(one).toMatchObject({ xMin: 180, xMax: 220, yMin: 98, yMax: 111 });
    }
  });

  it("no wider gap than six tenths of the lower piece", () => {
    const at = (gap: number, yMin = 100, yMax = 110) =>
      whole(right, line(word("גד", 160, 200 - gap, yMin, yMax))).length;
    expect(at(5)).toBe(1);
    expect(at(7)).toBe(2);
    // Six points are near for a high piece, but not for these ten.
    expect(at(7, 95, 115)).toBe(2);
  });

  it("only on one level, wherever the page is cut into bands", () => {
    // The first stands in the band of 96 to 112, the other from 94.
    const first = line(word("אב", 200, 220, 96.5, 109));
    const other = (yMin: number) => line(word("גד", 180, 198, yMin, yMin + 13));
    expect(whole(first, other(95))).toHaveLength(1);
    expect(whole(first, other(90))).toHaveLength(2);
  });

  it("not two pieces of English", () => {
    const english = [line(word("one", 100, 120)), line(word("two", 122, 140))];
    expect(whole(...english)).toHaveLength(2);
    expect(whole(right, line(word("two", 222, 240)))).toHaveLength(1);
  });

  it("does not change what it was given", () => {
    const before = structuredClone(right);
    whole(right, line(word("גד", 180, 198)));
    expect(right).toEqual(before);
  });
});

describe("mendedLines", () => {
  const home = () => line(word("ملاس", 200, 240), word("دقع", 170, 195));

  it("a sign goes to the word it stands over, not to one far under it", () => {
    const over = line(word(FATHA, 215, 219, 96, 102));
    expect(mended(block(home()), block(over)).loose).toEqual([["ملاس", FATHA]]);
    const high = line(word(FATHA, 215, 219, 89, 93));
    const read = mended(block(home()), block(high));
    expect(read.loose).toEqual([]);
    expect(texts(read.lines)).toContain(FATHA);
  });

  it("nor to one beside it", () => {
    const beside = line(word(FATHA, 300, 304, 96, 102));
    expect(mended(block(home()), block(beside)).loose).toEqual([]);
  });

  it("a raised end goes to a line it stands over, not to one that ends before it", () => {
    const raised = (x: number) =>
      mended(
        block(line(word("ملاس", 200, 240), word("دقع", 120, 150))),
        block(line(word("رب", x, x + 12, 92, 103))),
      ).lines.length;
    expect(raised(170)).toBe(1);
    expect(raised(250)).toBe(2);
    expect(raised(100)).toBe(2);
  });

  it("two lines of one block are two, with room or without", () => {
    const own = block(
      line(word("ملاس", 200, 240), word("دقع", 120, 150)),
      line(word("ةنيدملا", 155, 195)),
    );
    expect(mended(own).lines).toHaveLength(2);
  });

  it("of two lines, to the nearer one", () => {
    const under = line(word("تيب", 200, 240, 113, 123));
    const sign = line(word(FATHA, 215, 219, 109, 113));
    expect(mended(block(home(), under), block(sign)).loose).toEqual([
      ["ملاس", FATHA],
    ]);
  });

  it("a line that loses its loose letter is as wide as what is left", () => {
    const own = line(word("ملاس", 200, 240), word(FATHA, 240.5, 260));
    const [left] = mended(block(own)).lines;
    expect(left).toMatchObject({ xMin: 200, xMax: 240 });
  });

  it("one narrow letter inside a word's box is the word's, one beside its height is not", () => {
    const inside = (yMin: number) =>
      mended(block(home()), block(line(word("ر", 210, 214, yMin, yMin + 10))))
        .loose.length;
    expect(inside(101)).toBe(1);
    expect(inside(106)).toBe(0);
  });

  it("a short word with a sign beside its line makes the line longer", () => {
    const marked = line(word(`ب${FATHA}ر`, 241, 250, 96, 108));
    const { lines } = mended(block(home()), block(marked));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ xMin: 170, xMax: 250 });
    const left = line(word(`ب${FATHA}ر`, 158, 169, 96, 108));
    expect(mended(block(home()), block(left)).lines[0]).toMatchObject({
      xMin: 158,
      xMax: 240,
    });
  });

  it("a piece of a line in another block goes into the room it left", () => {
    const first = line(word("ملاس", 200, 240), word("دقع", 120, 150));
    const between = line(word("ةنيدملا", 155, 195));
    const { lines } = mended(block(first), block(between));
    expect(texts(lines)).toEqual(["دقع ةنيدملا ملاس"]);
    // Where a word stands already there is no room.
    const over = line(word("ةنيدملا", 195, 245));
    expect(mended(block(first), block(over)).lines).toHaveLength(2);
  });

  it("a box over most of the page is still found", () => {
    const tall = line(word("ملاس", 200, 240, 0, 700), word("دقع", 120, 150));
    const sign = line(word(FATHA, 215, 219, 348, 352));
    expect(mended(block(tall), block(sign)).loose).toEqual([["ملاس", FATHA]]);
  });
});
