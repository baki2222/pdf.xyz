/**
 * How the text of a drawn table's cell stands down the cell (2026-12-27): the
 * space between its paragraphs, the pitch of its lines and whether both its
 * edges are straight, as the PDF has them.
 *
 * Until the review of that day every line was one of Word's single lines and
 * every paragraph stood right under the last. A row is as high as its text, so
 * a table set tighter than Word sets it came out higher than drawn, and a
 * page that was full became two.
 */
import type { FlowPiece } from "../pdf-text/flow";
import {
  BASELINE_SHARE,
  BELOW_BASELINE,
  lineOf,
  printedLines,
} from "./docx-placement";
import type { DocxRunStyle } from "./docx-run-style";

/** One paragraph of a cell: `w:spacing` and `w:jc`. */
export interface CellParagraph {
  /** Twips. */
  before: number;
  /** 240ths of a single line: Word puts what is over one under its words. */
  line: number;
  /** Its lines are as long as each other: set to both edges. */
  both?: true;
}

/** Points, all of it. */
interface Paragraph {
  before: number;
  /** Each line as Word sets it by itself. */
  natural: number[];
  /** The PDF's own pitch, as a multiple of that. */
  lines: number;
  /** Every family's line is known: only then are lines set tighter. */
  known: boolean;
  both: boolean;
}

export interface CellText {
  paragraphs: Paragraph[];
  /** Where the PDF has the first baseline. */
  first: number;
  /** From the top of the text to that baseline, in Word. */
  above: number;
  /** What the text takes in Word. */
  height: number;
}

const TWIPS = 20;
/** The tightest lines written, as a part of Word's single ones. */
const TIGHTEST = 0.8;
const WIDEST = 3;
/** A smaller space between paragraphs is none, points. */
const LEAST_SPACE = 1;
/** So many lines must share both edges, this close, points. */
const FULL_LINES = 3;
const SAME_EDGE = 1;

const sum = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0);
const alike = (xs: readonly number[]) =>
  Math.max(...xs) - Math.min(...xs) <= SAME_EDGE;
const heightsOf = ({ natural, lines }: Paragraph) =>
  natural.map((h) => h * lines);
const heightOf = (paragraphs: readonly Paragraph[]) =>
  sum(paragraphs.flatMap((p) => [p.before, ...heightsOf(p)]));

/** `paragraphs` is a cell's text, `scale` what its letters are made smaller by. */
export function cellTextOf(
  paragraphs: readonly {
    pieces: readonly FlowPiece[];
    styles: readonly (DocxRunStyle | null)[];
  }[],
  scale: number,
): CellText {
  const out: Paragraph[] = [];
  let first = 0;
  let above = 0;
  let last: { baseline: number; below: number } | null = null;
  for (const { pieces, styles } of paragraphs) {
    const lines = printedLines(pieces);
    const set = lines.map((l) => lineOf(styles, l));
    const at = lines.map((l) => l.y0 + BASELINE_SHARE * (l.y1 - l.y0));
    const natural = set.map((s) => s.height * scale);
    const steps = at
      .slice(1)
      .map((y, k) => y - at[k]!)
      .sort((a, b) => a - b);
    const step = steps[Math.floor((steps.length - 1) / 2)] ?? 0;
    const known = set.every((s) => s.known);
    const pitch = step / Math.max(...natural);
    const full = lines.slice(0, -1);
    const paragraph: Paragraph = {
      before: 0,
      natural,
      lines:
        (pitch > 1.01 && pitch <= WIDEST) ||
        (known && pitch > 0 && pitch < 0.99)
          ? Math.max(TIGHTEST, pitch)
          : 1,
      known,
      both:
        full.length >= FULL_LINES &&
        alike(full.map((l) => l.x1)) &&
        alike(lines.slice(1).map((l) => l.x0)),
    };
    // Lines set wide have their white under them, tight ones less over them.
    const rise =
      natural[0]! * Math.min(1, paragraph.lines) -
      BELOW_BASELINE * set[0]!.size * scale;
    if (last) {
      const space = at[0]! - last.baseline - last.below - rise;
      if (space >= LEAST_SPACE) paragraph.before = space;
    } else {
      first = at[0]!;
      above = rise;
    }
    last = {
      baseline: at[at.length - 1]!,
      below:
        BELOW_BASELINE * set[set.length - 1]!.size * scale +
        natural[natural.length - 1]! * Math.max(0, paragraph.lines - 1),
    };
    out.push(paragraph);
  }
  return { paragraphs: out, first, above, height: heightOf(out) };
}

/**
 * The text in `room` points: the space between its paragraphs gives way
 * first, then the white between wide lines, then Word's own lines, down to
 * {@link TIGHTEST}. Tighter still would cut its letters: the row grows.
 */
export function fittedText(text: CellText, room: number): CellText {
  const over = text.height - room;
  if (over <= 0) return text;
  const fitted = (paragraphs: Paragraph[]) => ({
    ...text,
    paragraphs,
    height: heightOf(paragraphs),
  });
  const spaces = sum(text.paragraphs.map((p) => p.before));
  if (over <= spaces)
    return fitted(
      text.paragraphs.map((p) => ({
        ...p,
        before: p.before * (1 - over / spaces),
      })),
    );
  const close = text.paragraphs.map((p) => ({ ...p, before: 0 }));
  /** What the lines take above `least` single ones. */
  const white = (least: (p: Paragraph) => number) =>
    sum(close.map((p) => sum(p.natural) * Math.max(0, p.lines - least(p))));
  const give = (least: (p: Paragraph) => number, points: number) => {
    const all = white(least);
    const share = all > 0 ? Math.min(1, points / all) : 0;
    for (const p of close) p.lines -= Math.max(0, p.lines - least(p)) * share;
    return Math.max(0, points - all);
  };
  const still = give(() => 1, over - spaces);
  if (still > 0) give((p) => (p.known ? TIGHTEST : p.lines), still);
  return fitted(close);
}

/** As Word is told of it. */
export const writtenText = ({ paragraphs }: CellText): CellParagraph[] =>
  paragraphs.map(({ before, lines, both }) => ({
    before: Math.round(before * TWIPS),
    line: Math.max(240 * TIGHTEST, Math.floor(240 * lines + 1e-6)),
    ...(both ? { both: true as const } : {}),
  }));
