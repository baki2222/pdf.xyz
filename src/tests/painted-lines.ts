/** Lines painted by hand for `right-to-left-lines`, and what is read of them. */
import {
  rightToLeftLines,
  type PaintedGlyph,
} from "@/lib/workers/pdf-office-export/right-to-left-lines";
import { STYLE, type PaintedStyle } from "./painted-right-to-left";

export const keyOf = (s: PaintedStyle) =>
  [s.family, s.size, s.bold, s.color, s.href].join("|");
export const textOf = (runs: readonly { text: string }[]) =>
  runs.map((r) => r.text).join("");

const SIZE = 10;
interface Hand extends Partial<Omit<PaintedGlyph, "run">> {
  /** Where the first sign starts. */
  x: number;
  y?: number;
  style?: Partial<PaintedStyle>;
  /** The width of each sign, in ems; a space is half as wide. */
  wide?: number;
}

/** `signs` painted from left to right, 5 points each and a space 2.5. */
export function paint(signs: string, hand: Hand): PaintedGlyph[] {
  const { x, y = 100, style, wide = 0.5, ...more } = hand;
  const run = { ...STYLE, ...style, size: more.size ?? SIZE };
  let ox = x;
  return [...signs].map((unicode) => {
    const isSpace = unicode === " ";
    const advance = run.size * (isSpace ? wide / 2 : wide);
    ox += advance;
    return {
      op: 1,
      ox: ox - advance,
      oy: y,
      dx: 1,
      dy: 0,
      advance,
      size: run.size,
      unicode,
      isSpace,
      run,
      ...more,
    };
  });
}
/** Words of one script from the right, as they are painted from the left. */
export const back = (text: string) => [...text].reverse().join("");

export const read = (...lines: PaintedGlyph[][]) => {
  const got = rightToLeftLines(lines, keyOf);
  if (!got) throw new Error("the page was not read");
  return got;
};
export const textsOf = (...lines: PaintedGlyph[][]) =>
  read(...lines).lines.map((l) => textOf(l.runs));
/** A line that makes the page one that starts at the right. */
export const ELSEWHERE = paint(back("هذا نص عربي طويل في الصفحة"), {
  x: 100,
  y: 700,
});
