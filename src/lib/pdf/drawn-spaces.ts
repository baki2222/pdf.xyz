import {
  apply,
  boxOf,
  mul,
  type Box,
  type Mat,
  type ShownGlyph,
  type TextShow,
} from "./editor/page-content";

/**
 * Which spaces of a page in an Indian script are spaces.
 *
 * Word gives a shape that has no letter of its own the name of a space: the
 * same "ো" is written once with a name and once with that. Chrome and Writer
 * draw the space of a word at another time than its letters. So the name of a
 * glyph does not say whether two words are apart, and the order in which the
 * page is drawn does not say either. Where the glyphs stand does.
 *
 * On a page without such a letter nothing here changes anything.
 */

/** A letter of a script from Devanagari to Sinhala. */
export const INDIC = /[\u0900-\u0dff]/u;

/** The vowel signs that stand before the letter they are read after. */
const BEFORE =
  /^[\u093f\u094e\u09bf\u09c7\u09c8\u0a3f\u0abf\u0b47\u0b48\u0bc6-\u0bc8\u0d46-\u0d48\u0dd9-\u0ddb]$/u;
/** Does it follow the letter before it? No word begins with it then. */
const follows = (text: string) => /^\p{M}/u.test(text) && !BEFORE.test(text);

export interface Glyph {
  show: TextShow;
  glyph: ShownGlyph;
}

/** Is it named a space? */
export const isCalledSpace = ({ glyph }: Glyph) => /^\s/u.test(glyph.unicode);

/** A gap that is seen between two letters, and a space that may be one: ems. */
const GAP = 0.1;
/** How many glyphs on each side are looked at: marks hang over letters. */
const NEAR = 12;
/** Off the line by less than this is on it, in ems: a sign may be raised. */
const LEVEL = 0.35;
const HAIR = 0.02;

/** A glyph on its own line, in the page's units. */
export interface OnLine {
  /** The line's direction, in degrees, and how far it is from the origin. */
  turn: number;
  off: number;
  from: number;
  to: number;
  em: number;
}

/** Are two glyphs on one line? */
export const level = (a: OnLine, b: OnLine) =>
  // A direction of half a degree may be rounded up for one and down for the other.
  [0, 1, 359].includes(Math.abs(a.turn - b.turn)) &&
  Math.abs(a.off - b.off) < LEVEL * b.em;

/** From where a glyph is drawn to where it ends, as the box of that line. */
export function baseOf(
  { ctm }: Pick<TextShow, "ctm">,
  { tm, tx }: Pick<ShownGlyph, "tm" | "tx">,
): Box {
  const m = mul(tm, ctm);
  return boxOf([apply(m, 0, 0), apply(m, tx, 0)]);
}

/** A piece of baseline on a line that goes the way of `transform`. */
export function lineAlong([a, b, c, d]: Mat, { x0, y0, x1, y1 }: Box): OnLine {
  const along = Math.hypot(a, b) || 1;
  const at = (x: number, y: number) => (x * a + y * b) / along;
  const first = [a < 0 ? x1 : x0, b < 0 ? y1 : y0] as const;
  return {
    turn: turnOf(a, b),
    off: (first[1] * a - first[0] * b) / along,
    from: at(...first),
    to: at(a < 0 ? x0 : x1, b < 0 ? y0 : y1),
    em: Math.hypot(c, d),
  };
}

const turnOf = (a: number, b: number) =>
  (Math.round((Math.atan2(b, a) * 180) / Math.PI) + 360) % 360;

export interface DrawnSpaces {
  /** Is `g` a space? A letter that is only named so is none. */
  isSpace(g: Glyph): boolean;
  /** Is `g` the ink of a bracket or a quote that is a blank by itself? */
  isInk(g: Glyph): boolean;
  /**
   * How far `g` goes from where it is drawn, in text space. Letter spacing that
   * pulls the next glyph back does not make this one narrower.
   */
  endOf(g: Glyph): number;
  onLine(g: Glyph): OnLine;
  /** Is the middle of a space between `end` and `next`, whenever drawn? */
  between(end: number, next: OnLine): boolean;
  /** Is there an Indic letter on the page at all? */
  indic: boolean;
}

/**
 * Is `g` the ink of the mark before it? Before an Indic word Word writes "(" as
 * two glyphs: a blank one that has its name, and its shape, called a space.
 */
const inkOf = (mark: Glyph, g: Glyph) =>
  /^\p{P}$/u.test(mark.glyph.unicode) &&
  mark.show.font === g.show.font &&
  !!mark.show.font?.drawsNothing(mark.glyph.code) &&
  !mark.show.font.drawsNothing(g.glyph.code);

const rowOf = (turn: number, off: number) => `${turn} ${off}`;

export function drawnSpaces(all: readonly Glyph[]): DrawnSpaces {
  const indic = all.some(({ glyph }) => INDIC.test(glyph.unicode));
  const endOf = ({ show, glyph }: Glyph) =>
    indic
      ? Math.max(
          glyph.tx,
          (show.font?.width(glyph.code) ?? 0) * show.fs * show.th,
        )
      : glyph.tx;
  const onLine = (g: Glyph): OnLine => {
    const [a, b, c, d, e, f]: Mat = mul(g.glyph.tm, g.show.ctm);
    const along = Math.hypot(a, b) || 1;
    const from = (e * a + f * b) / along;
    return {
      turn: turnOf(a, b),
      off: (f * a - e * b) / along,
      from,
      to: from + endOf(g) * along,
      em: Math.hypot(c, d) * Math.abs(g.show.fs),
    };
  };
  if (!indic)
    return {
      isSpace: isCalledSpace,
      isInk: () => false,
      endOf,
      onLine,
      between: () => false,
      indic,
    };

  /** A font and a code in it: Word has one code for each shape. */
  const fonts = new Map<object | null, number>();
  const shapeOf = ({ show: { font }, glyph }: Glyph) => {
    let n = fonts.get(font);
    if (n === undefined) fonts.set(font, (n = fonts.size));
    return `${n} ${glyph.code}`;
  };

  interface Placed extends OnLine {
    g: Glyph;
    /** Its shape, when it is called a space. */
    space: string | null;
  }
  const rows = new Map<string, Placed[]>();
  /** Shapes that are the ink of a bracket or a quote: see {@link inkOf}. */
  const inks = new Set<string>();
  let before: Glyph | undefined;
  for (const g of all) {
    const place = {
      ...onLine(g),
      g,
      space: isCalledSpace(g) ? shapeOf(g) : null,
    };
    if (place.space && before && inkOf(before, g)) inks.add(place.space);
    before = g;
    const key = rowOf(place.turn, Math.round(place.off));
    const row = rows.get(key);
    if (row) row.push(place);
    else rows.set(key, [place]);
  }

  /** Is this one a space, by what stands round it? */
  const isReal = (row: readonly Placed[], i: number): boolean => {
    const { space, from, to, em } = row[i]!;
    const beside = row[i + 1];
    if (beside?.space && beside.space !== space) return false;
    for (let k = i - 1; k >= 0 && k > i - NEAR; k--)
      if (!row[k]!.space && Math.min(row[k]!.to, to) - from > GAP * em)
        return false;
    let next: Placed | undefined;
    for (let k = i + 1; k < row.length && k < i + NEAR; k++) {
      const after = row[k]!;
      if (after.space) continue;
      if (
        !next ||
        (after.from - to < GAP * em && follows(after.g.glyph.unicode))
      )
        next = after;
    }
    return !!next && !follows(next.g.glyph.unicode);
  };
  const real = new Set<string>();
  for (const row of rows.values()) {
    row.sort((p, q) => p.from - q.from);
    row.forEach(({ space }, i) => {
      if (space && !real.has(space) && !inks.has(space) && isReal(row, i))
        real.add(space);
    });
  }

  const middles = new Map<string, number[]>();
  for (const [key, row] of rows) {
    const own = row
      .filter(({ space }) => space && real.has(space))
      .map(({ from, to }) => (from + to) / 2);
    if (own.length > 0)
      middles.set(
        key,
        own.sort((p, q) => p - q),
      );
  }
  return {
    isSpace: (g) => isCalledSpace(g) && real.has(shapeOf(g)),
    isInk: (g) => isCalledSpace(g) && inks.has(shapeOf(g)),
    endOf,
    onLine,
    between(end, next) {
      const hair = HAIR * next.em;
      return [-1, 0, 1].some((k) => {
        const row = middles.get(rowOf(next.turn, Math.round(next.off) + k));
        if (!row) return false;
        let [low, high] = [0, row.length];
        while (low < high) {
          const at = (low + high) >> 1;
          if (row[at]! > end - hair) high = at;
          else low = at + 1;
        }
        return low < row.length && row[low]! < next.from + hair;
      });
    },
    indic,
  };
}

/**
 * The letters among `all`, in the order they are drawn, that are called a
 * space. One in another font than the glyph before it is the blank that ends a
 * paragraph.
 */
export function calledSpaces(
  all: readonly Glyph[],
  { isSpace }: DrawnSpaces,
): Set<ShownGlyph> {
  const out = new Set<ShownGlyph>();
  all.forEach((g, i) => {
    if (
      g.glyph.tx > 0 &&
      isCalledSpace(g) &&
      !isSpace(g) &&
      g.show.font === all[i - 1]?.show.font
    )
      out.add(g.glyph);
  });
  return out;
}
