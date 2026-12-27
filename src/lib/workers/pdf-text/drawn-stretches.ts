/**
 * Which letters of a page in an Indian script stand together (2026-12-27).
 *
 * Poppler ends a word where the next letter starts more than a tenth of a
 * letter's height after the end of the LAST glyph drawn. In Bengali, Hindi or
 * Tamil that glyph is often a sign with no width, or one drawn back over the
 * letter before it, so a word is cut where the page shows no gap at all.
 *
 * Here the glyphs are read in the order they are drawn, as stretches: a glyph
 * belongs to the stretch before it when it starts where the FARTHEST glyph so
 * far ended, and no space is drawn between them. `./whole-words` puts the
 * pieces of a word together by them.
 *
 * Every figure below is in ems: parts of the letters' own height.
 */

/** A glyph as the page draws it, in poppler's frame: y grows downward. */
export interface DrawnGlyph {
  /** The number of the text object (`BT` to `ET`) it is drawn in. */
  object: number;
  /** Where it starts and ends on its line, and where that line is. */
  x: number;
  end: number;
  y: number;
  size: number;
  /** The letters it is named, or "" when the file names none. */
  text: string;
  /** The font and the code in it: a program has one for each shape. */
  shape: string;
  font: string;
}

export interface Stretch {
  y: number;
  size: number;
  /** The farthest end so far: signs with no width do not move it. */
  end: number;
  /** From where to where any of its glyphs is. */
  from: number;
  to: number;
  /** Where each of its glyphs starts and ends, as they are drawn. */
  starts: number[];
  ends: number[];
  /** Its last letters: enough to know a number by. */
  tail: string;
}

/** So far apart two glyphs of one text object still touch. */
export const TOUCHES = 0.1;
/** The same where every other gap of the text object has a space in it. */
export const TOUCHES_WHERE_SPACED = 0.2;
/** Two text objects can be two cells: only a hair between them. */
export const TOUCHES_ACROSS = 0.05;
/**
 * Beside a sign inside a number, which Word writes sign by sign. Two digits
 * that far apart are two amounts in a narrow table.
 */
export const TOUCHES_IN_NUMBER = 0.12;
/** How far back a glyph may start: a sign goes over its letter. */
const BACK = 1;
/** Two text objects that overlap by more are two cells, one over the other. */
const BACK_ACROSS = 0.3;
/** A glyph without a width may stand so far ahead of the pen. */
const FLOATS = 0.6;
const NO_WIDTH = 0.01;
/** Off the line by less than this is on it. */
const LEVEL = 0.35;
/** A gap that is seen, and the least room a space has. */
const GAP = 0.1;
const HAIR = 0.03;
/** A word has fewer narrow gaps than this in it. */
const MANY_GAPS = 3;
/** How many glyphs to each side say whether a space is one. */
const NEAR = 12;
/** So many spaces at one place are looked at; more of them are a space. */
const MANY_SPACES = 8;

/** The vowel signs that stand before the letter they are read after. */
const BEFORE =
  /^[\u093f\u094e\u09bf\u09c7\u09c8\u0a3f\u0abf\u0b47\u0b48\u0bc6-\u0bc8\u0d46-\u0d48\u0dd9-\u0ddb]$/u;
/** Does it follow the letter before it? No word begins with it then. */
const isSign = (text: string) => /^\p{M}/u.test(text) && !BEFORE.test(text);
const isSpace = ({ text }: DrawnGlyph) => /^\s+$/u.test(text);

const DIGIT =
  "\\u0966-\\u096f\\u09e6-\\u09ef\\u0a66-\\u0a6f\\u0ae6-\\u0aef\\u0b66-\\u0b6f\\u0be6-\\u0bef\\u0c66-\\u0c6f\\u0ce6-\\u0cef\\u0d66-\\u0d6f";
const IN_NUMBER = ".,:/\\u2013-";
const ENDS_IN_DIGIT = new RegExp(`[${DIGIT}]$`, "u");
const ENDS_IN_SIGN = new RegExp(`[${DIGIT}][${IN_NUMBER}]$`, "u");
const STARTS_WITH_DIGIT = new RegExp(`^[${DIGIT}]`, "u");
const STARTS_WITH_SIGN = new RegExp(`^[${IN_NUMBER}]`, "u");
/** Is a number cut here beside one of its signs? */
const isInNumber = (before: string, after: string) =>
  (ENDS_IN_DIGIT.test(before) && STARTS_WITH_SIGN.test(after)) ||
  (ENDS_IN_SIGN.test(before) && STARTS_WITH_DIGIT.test(after));

/** Glyphs by the whole point their line is at, from left to right. */
function rowsOf(glyphs: readonly DrawnGlyph[]): Map<number, DrawnGlyph[]> {
  const rows = new Map<number, DrawnGlyph[]>();
  for (const g of glyphs) {
    const key = Math.round(g.y);
    const row = rows.get(key);
    if (row) row.push(g);
    else rows.set(key, [g]);
  }
  for (const row of rows.values()) row.sort((a, b) => a.x - b.x);
  return rows;
}

interface Spaces {
  /** Shapes that are a space. Word names many a letter's shape one. */
  real: ReadonlySet<string>;
  /** Fonts whose words the page puts apart with one. */
  fonts: ReadonlySet<string>;
}

/**
 * A shape is a space if one glyph of it, anywhere on the page, stands like a
 * space: with room of its own, and before no sign.
 */
function spacesOf(glyphs: readonly DrawnGlyph[]): Spaces {
  const real = new Set<string>();
  const fonts = new Set<string>();
  for (const row of rowsOf(glyphs).values())
    row.forEach((g, i) => {
      if (!isSpace(g) || g.end - g.x < GAP * g.size) return;
      let before: DrawnGlyph | undefined;
      for (let k = i - 1; k >= 0 && k > i - NEAR; k--) {
        const other = row[k]!;
        if (isSpace(other)) continue;
        if (Math.min(other.end, g.end) - g.x > GAP * g.size) return;
        if (!before || other.end > before.end) before = other;
      }
      let next: DrawnGlyph | undefined;
      for (let k = i + 1; k < row.length && k < i + NEAR; k++) {
        const other = row[k]!;
        if (isSpace(other)) continue;
        if (!next || (other.x - g.end < GAP * g.size && isSign(other.text)))
          next = other;
      }
      if (!next || isSign(next.text)) return;
      real.add(g.shape);
      fonts.add(next.font);
      if (before) fonts.add(before.font);
    });
  return { real, fonts };
}

/**
 * Text objects that are table rows: a gap that is seen has no space in it, or
 * several narrow ones have none and the object has no space at all.
 */
function looseObjects(
  glyphs: readonly DrawnGlyph[],
  isReal: (g: DrawnGlyph) => boolean,
): Set<number> {
  const loose = new Set<number>();
  const withSpace = new Set<number>();
  const narrow = new Map<number, number>();
  let last: DrawnGlyph | undefined;
  let end = 0;
  let spaced = false;
  for (const g of glyphs) {
    if (isSpace(g)) {
      if (isReal(g)) {
        spaced = true;
        withSpace.add(g.object);
      }
      continue;
    }
    if (last?.object === g.object && Math.abs(g.y - last.y) < LEVEL * g.size) {
      const gap = (g.x - end) / g.size;
      if (gap > TOUCHES && !spaced && !hasNoWidth(last) && !hasNoWidth(g)) {
        if (gap > TOUCHES_WHERE_SPACED) loose.add(g.object);
        else narrow.set(g.object, (narrow.get(g.object) ?? 0) + 1);
      }
      end = Math.max(end, g.end);
    } else end = g.end;
    last = g;
    spaced = false;
  }
  for (const [object, gaps] of narrow)
    if (gaps >= MANY_GAPS && !withSpace.has(object)) loose.add(object);
  return loose;
}

const hasNoWidth = (g: DrawnGlyph) => Math.abs(g.end - g.x) < NO_WIDTH * g.size;

/** The first of `sorted`'s places that is not before `x`. */
export function firstFrom<T>(
  sorted: readonly T[],
  x: number,
  at: (item: T) => number,
): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (at(sorted[middle]!) < x) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** How many glyphs are looked at between two offers to stop for a moment. */
const GLYPHS_PER_STEP = 2000;

/**
 * The stretches of a page, in the order they begin. `drawn` is its glyphs in
 * drawn order; `null` stands for one that is on no upright line.
 */
export function* stretchSteps(
  drawn: readonly (DrawnGlyph | null)[],
): Generator<void, Stretch[]> {
  const upright = drawn.filter((g) => g !== null);
  const { real, fonts } = spacesOf(upright);
  yield;
  const isReal = (g: DrawnGlyph) => real.has(g.shape);
  const loose = looseObjects(upright, isReal);
  const spaces = upright.filter((g) => isSpace(g) && isReal(g) && g.end > g.x);
  const drawnAs = new Map(spaces.map((g, i) => [g, i]));
  const rows = rowsOf(spaces);
  yield;

  const out: Stretch[] = [];
  let open: Stretch | null = null;
  let last: DrawnGlyph | null = null;
  /** The last space drawn since `last` on its line, and how many ever were. */
  let space: DrawnGlyph | null = null;
  let seen = 0;

  /** Is a space drawn between `s` and `g`, at whatever time? */
  const spaceBetween = (s: Stretch, g: DrawnGlyph, em: number): boolean => {
    const sign = isSign(g.text);
    const from = s.end - GAP * em;
    // One that starts where `g` does is Chrome's joiner, which has no shape.
    if (space && !sign && space.x >= from && space.x < g.x - NO_WIDTH * em)
      return true;
    const line = Math.round(s.y);
    for (let row = line - 2; row <= line + 2; row++) {
      const own = rows.get(row) ?? [];
      const first = firstFrom(own, from, (q) => q.x);
      for (let k = first; k < own.length; k++) {
        const q = own[k]!;
        if (q.x > g.x - HAIR * em) break;
        if (k - first === MANY_SPACES) return true;
        // A sign is drawn after its letter; the space of the next word, later.
        if (sign && drawnAs.get(q)! >= seen) continue;
        if (q.end > s.end + HAIR * em) return true;
      }
    }
    return false;
  };

  /** Does `g` go on in the stretch, `room` ems after its farthest end? */
  const goesOn = (s: Stretch, before: DrawnGlyph, g: DrawnGlyph): boolean => {
    const em = Math.max(s.size, g.size);
    const room = (g.x - s.end) / em;
    let most = TOUCHES_ACROSS;
    let back = BACK_ACROSS;
    if (before.object === g.object) {
      back = BACK;
      most =
        fonts.has(g.font) && fonts.has(before.font) && !loose.has(g.object)
          ? TOUCHES_WHERE_SPACED
          : TOUCHES;
    } else {
      // No cell begins with a sign.
      if (isSign(g.text)) back = BACK;
      if (isInNumber(s.tail, g.text)) most = TOUCHES_IN_NUMBER;
    }
    return room >= -back && room <= most && !spaceBetween(s, g, em);
  };

  let steps = 0;
  for (const [i, g] of drawn.entries()) {
    if (++steps % GLYPHS_PER_STEP === 0) yield;
    if (!g) {
      open = last = space = null;
      continue;
    }
    if (isSpace(g)) {
      const real = isReal(g);
      if (real && g.end > g.x) seen += 1;
      if (!open || g.end <= g.x || Math.abs(g.y - open.y) >= LEVEL * g.size)
        continue;
      if (real) {
        space = g;
        continue;
      }
      // A letter that is only named a space takes its room, before its sign.
      const room = (g.x - open.end) / g.size;
      const next = drawn[i + 1];
      if (
        room > -BACK &&
        room < TOUCHES &&
        (room < -GAP || (next && !isSpace(next) && isSign(next.text)))
      )
        open.end = Math.max(open.end, g.end);
      continue;
    }
    if (open && last) {
      const em = Math.max(open.size, g.size);
      const onLine =
        Math.abs(g.y - open.y) < LEVEL * em && g.x >= open.starts[0]! - em / 2;
      const room = (g.x - open.end) / em;
      if (
        onLine &&
        !space &&
        hasNoWidth(g) &&
        last.object === g.object &&
        room >= -BACK &&
        room <= FLOATS
      ) {
        // It neither ends nor begins a word, and does not move the end.
        add(open, g);
        last = g;
        continue;
      }
      if (onLine && goesOn(open, last, g)) {
        open.end = Math.max(open.end, g.end);
        add(open, g);
        last = g;
        space = null;
        continue;
      }
    }
    open = {
      y: g.y,
      size: g.size,
      end: g.end,
      from: g.x,
      to: g.end,
      starts: [g.x],
      ends: [g.end],
      tail: g.text.slice(-2),
    };
    out.push(open);
    last = g;
    space = null;
  }
  return out;
}

function add(s: Stretch, g: DrawnGlyph): void {
  s.from = Math.min(s.from, g.x);
  s.to = Math.max(s.to, g.end);
  s.size = Math.max(s.size, g.size);
  s.starts.push(g.x);
  s.ends.push(g.end);
  s.tail = (s.tail + g.text).slice(-2);
}
