/** The text of a drawn cell in the room it has (`./docx-cell-text`). */
import { describe, expect, it } from "vitest";
import type { FlowPiece } from "../pdf-text/flow";
import { cellTextOf, fittedText, writtenText } from "./docx-cell-text";

const ARIAL = { typeface: "Arial", halfPoints: 20 } as const;
/** Lines of one word, 10 high, each with its baseline `step` under the last. */
const paragraph = (y: number, step: number, n: number, style = ARIAL) => {
  const pieces = Array.from({ length: n }, (_, k): FlowPiece => ({
    text: k > 0 ? " word" : "word",
    box: [0, y + k * step, 20, y + k * step + 10],
  }));
  return { pieces, styles: pieces.map(() => style) };
};
const written = (text: Parameters<typeof writtenText>[0]) =>
  writtenText(text).map((p) => [p.before, p.line]);

describe("the text of a drawn cell, in less room than it has in the PDF", () => {
  // Word gives 10 points of Arial 11.5: two paragraphs of two lines, 23
  // points from line to line, and 20 points of white between the paragraphs.
  const text = cellTextOf([paragraph(0, 23, 2), paragraph(66, 23, 2)], 1);
  const [, second] = text.paragraphs;

  it("gives up the white between its paragraphs first", () => {
    expect(written(text).map(([, line]) => line)).toEqual([480, 480]);
    expect(second!.before).toBeGreaterThan(15);
    const half = fittedText(text, text.height - second!.before / 2);
    expect(half.paragraphs[1]!.before).toBeCloseTo(second!.before / 2, 6);
    expect(half.paragraphs.map((p) => p.lines)).toEqual([2, 2]);
  });

  it("then that between its lines, and Word's own lines last", () => {
    const single = fittedText(text, 4 * 11.5);
    expect(written(single)).toEqual([
      [0, 240],
      [0, 240],
    ]);
    expect(written(fittedText(text, 4 * 11.5 * 0.9))).toEqual([
      [0, 216],
      [0, 216],
    ]);
    expect(written(fittedText(text, 1))).toEqual([
      [0, 192],
      [0, 192],
    ]);
  });

  it("sets no line tighter in a font whose lines it does not know", () => {
    const other = { typeface: "Nobody's", halfPoints: 20 } as never;
    const tight = (style: typeof ARIAL) =>
      cellTextOf([paragraph(0, 9.5, 3, style)], 1);
    expect(written(tight(ARIAL))[0]![1]).toBeLessThan(240);
    expect(written(tight(other))).toEqual([[0, 240]]);
    expect(written(fittedText(tight(other), 1))).toEqual([[0, 240]]);
  });
});
