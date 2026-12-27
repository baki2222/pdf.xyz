/**
 * Lines that ended where their writer ended them: an address, a verse, a short
 * list (2026-12-26). Until then "Karim Ahmed", "44 Lake Street" and
 * "Chattogram 4000" came out as one line, as a paragraph's lines do.
 *
 * What is measured is ROOM: the next line's first word would have fitted after
 * this one ({@link endedEarly}), for every line of the stretch, in the width
 * running text has there. That width is read from running text the lines
 * stand in, and never past the white before the next column; without either,
 * nothing is known. But room alone is not enough: text set narrow beside a
 * picture has it too, and one paragraph cut at its line ends is worse than an
 * address left on one line. So the lines must also share an edge, start as a
 * new line does (a capital, a digit, an address of the web) and hold no
 * sentence that ends inside a line, and then be one of two things:
 *
 *  - SHORT: at most {@link SHORT_WORDS} words each, two thirds of the width at most,
 *    in letters no larger than the text's (a title set on two lines is one),
 *    and not WRAPPED in a box of their own: a caption is as wide as its
 *    picture, a heading is set narrow. Lines that wrapped are all full: no
 *    next word would have fitted in the widest of them ({@link mayBeWrapped});
 *  - VERSE: {@link VERSE_LINES} lines or more that all start with a capital,
 *    where the other words have so few that chance would not do it
 *    ({@link BY_CHANCE}).
 *    On a page without running text it takes {@link PAGE_OF_VERSE} such lines.
 *
 * Left as they were: lines that start in small letters, a line of more words
 * between short ones, and every line in a script without capitals, where
 * nothing tells a new line from the next word.
 */
import type { FlowBlock, FlowLine } from "./parse";
import {
  endedEarly,
  isRunningText,
  lineHeight,
  lineText,
  lineWidth,
} from "./page-order";

const SHORT_WORDS = 4;
const SHORT_WIDTH = 2 / 3;
const VERSE_LINES = 4;
/** One stretch of wrapped lines in a hundred may look like verse. */
const BY_CHANCE = 0.01;
const PAGE_OF_VERSE = 8;
const EDGE_EMS = 0.5;
/** Letters this much taller than the text's are a title's. */
const TITLE_HEIGHT = 1.1;
/** So many widths of running text are kept; a page has a few. */
const MAX_MEASURES = 32;

/** A capital, a digit or a sign before one. */
const STARTS_ANEW = /^["'“‘«(+#]*[\p{Lu}\p{Lt}\p{N}]/u;
/** A figure's or a table's label opens a caption: "Figure 3:", "Abb. 2." */
const CAPTION = /^\p{L}+\.?\s\p{N}+(?:[.-]\p{N}+)*[.:]\s/u;
const STARTS_FIGURE = /^\p{N}/u;
const SMALL = /^["'“‘(]*\p{Ll}/u;
const RTL = /[\p{Script=Arabic}\p{Script=Hebrew}]/u;
/** One word with a dot or an at sign inside it. */
const WEB_ADDRESS = /^[^\s.@]+[.@]\S*[^\s.]$/u;
const ENDS_INSIDE = /[.!?…।]["'”’»)\]]*$/u;
const ENDS_OPEN = /[-\u00AD\u2010]$/u;

interface Measure {
  xMin: number;
  xMax: number;
  height: number;
}

export interface LineEnds {
  measures: readonly Measure[];
  /** Enough verse on the page to know it without running text. */
  verse: boolean;
}

/** All of `xs` within `by` of each other. */
function together(xs: readonly number[], by: number): boolean {
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of xs) {
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  return hi - lo <= by;
}

/** Every line after the first starts anew, and none ends a sentence inside. */
function startAnew(lines: readonly FlowLine[]): boolean {
  const height = lineHeight(lines[0]!);
  const by = EDGE_EMS * height;
  const sameEdge =
    together(
      lines.map((l) => l.xMin),
      by,
    ) ||
    together(
      lines.map((l) => l.xMax),
      by,
    ) ||
    (lines.length > 2 &&
      together(
        lines.map((l) => (l.xMin + l.xMax) / 2),
        by / 2,
      ));
  if (!sameEdge) return false;
  return lines.every((line, i) => {
    const text = lineText(line);
    if (RTL.test(text) && !line.ordered) return false;
    if (i < lines.length - 1 && ENDS_OPEN.test(text)) return false;
    if (
      line.words
        .slice(0, -1)
        .some((w) => ENDS_INSIDE.test(w.text) && w.text.length > 4)
    )
      return false;
    return i === 0 || STARTS_ANEW.test(text) || WEB_ADDRESS.test(text);
  });
}

function isShort(lines: readonly FlowLine[]): boolean {
  return (
    lines.every((l) => l.words.length <= SHORT_WORDS) &&
    !CAPTION.test(lineText(lines[0]!)) &&
    !mayBeWrapped(lines)
  );
}

/**
 * Were these lines one text, wrapped in a box as wide as the widest of them?
 * Not when a next word would have fitted there. Four full lines are taken for
 * wrapped. Two or three are too when a line leaves its text open: it ends in
 * a word in small letters and no figure follows ("Rules for Boats and"), or,
 * of two, in a comma, or the second is a single word ("1964").
 */
function mayBeWrapped(lines: readonly FlowLine[]): boolean {
  let widest = 0;
  for (const l of lines) widest = Math.max(widest, lineWidth(l));
  if (lines.some((l, i) => i > 0 && endedEarly(lines[i - 1]!, l, widest)))
    return false;
  if (lines.length > 3) return true;
  const two = lines.length === 2;
  if (two && lines[1]!.words.length === 1) return true;
  return lines.slice(0, -1).some((l, i) => {
    const end = l.words[l.words.length - 1]!.text;
    if (two && end.endsWith(",")) return true;
    return (
      SMALL.test(end) &&
      !WEB_ADDRESS.test(end) &&
      !STARTS_FIGURE.test(lineText(lines[i + 1]!))
    );
  });
}

function isVerse(lines: readonly FlowLine[]): boolean {
  if (lines.length < VERSE_LINES) return false;
  let inside = 0;
  let small = 0;
  for (const l of lines)
    for (const w of l.words.slice(1)) {
      inside += 1;
      if (SMALL.test(w.text)) small += 1;
    }
  // How likely lines broken anywhere would all start like this: German nouns
  // have capitals too.
  const capital = (inside - small + 1) / (inside + 1);
  return inside >= lines.length && capital ** (lines.length - 1) <= BY_CHANCE;
}

/** What the page says of how wide its text may run. */
export function lineEnds(blocks: readonly FlowBlock[]): LineEnds {
  const seen = new Map<string, Measure>();
  let verse = 0;
  for (const { lines } of blocks) {
    if (lines.length === 0) continue;
    if (isVerse(lines) && startAnew(lines)) {
      verse += lines.length;
      continue;
    }
    if (!isRunningText(lines)) continue;
    let xMin = Infinity;
    let xMax = -Infinity;
    for (const l of lines) {
      xMin = Math.min(xMin, l.xMin);
      xMax = Math.max(xMax, l.xMax);
    }
    const key = `${Math.round(xMin)} ${Math.round(xMax)}`;
    if (!seen.has(key))
      seen.set(key, { xMin, xMax, height: lineHeight(lines[0]!) });
  }
  const measures = [...seen.values()]
    .sort((a, b) => b.xMax - b.xMin - (a.xMax - a.xMin))
    .slice(0, MAX_MEASURES);
  return { measures, verse: verse >= PAGE_OF_VERSE };
}

/**
 * Did each of a paragraph's `lines` end where it does, so that each is a line
 * of its own? `limit` is where the white before the next column starts;
 * `among` is how many lines the block they are in has.
 */
export function areEndedLines(
  lines: readonly FlowLine[],
  page: LineEnds,
  limit: number,
  among: number,
): boolean {
  if (lines.length < 2 || !startAnew(lines)) return false;
  const short = isShort(lines);
  const verse = isVerse(lines);
  if (!short && !verse) return false;
  let xMin = Infinity;
  let xMax = -Infinity;
  let height = 0;
  for (const l of lines) {
    xMin = Math.min(xMin, l.xMin);
    xMax = Math.max(xMax, l.xMax);
    height = Math.max(height, lineHeight(l));
  }
  const by = EDGE_EMS * height;
  const text = page.measures.find(
    (m) => m.xMin <= xMin + by && m.xMax >= xMax - by,
  );
  let room = text ? text.xMax - text.xMin : Infinity;
  if (limit < Infinity) room = Math.min(room, limit - xMin);
  if (room === Infinity) return verse && page.verse;
  if (lines.some((l, i) => i > 0 && !endedEarly(lines[i - 1]!, l, room - by)))
    return false;
  if (verse) return true;
  if (text && height > TITLE_HEIGHT * text.height) return false;
  return (
    (text !== undefined || among > 2) &&
    lines.every((l) => lineWidth(l) <= SHORT_WIDTH * room)
  );
}
