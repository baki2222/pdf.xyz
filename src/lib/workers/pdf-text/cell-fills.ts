/**
 * The colour each cell of a drawn table is filled with (2026-12-27).
 *
 * Without it white words on a dark heading are white on white in Word. What
 * is seen in a cell is what was painted last, so everything the page paints
 * is laid over white paper in the order it is painted: a table in white on a
 * dark panel is white, and a pale tint over a grey row is the two mixed.
 *
 * A cell is looked at in {@link ACROSS} x {@link ACROSS} places. It has a
 * colour when nearly all of them have the same one: a tick, a marked word or
 * the white rim a browser leaves change nothing, a half-filled cell has none.
 * What cannot be said in one colour (a gradient, a picture, a curve's shape)
 * makes the places it may cover unknown, until something solid covers them.
 */
import type { DrawnBox, DrawnMark, Work } from "./ruled";

const PAPER = "FFFFFF";
/** Places looked at in a cell, each way. */
const ACROSS = 8;
/** So many of them have the colour of the cell. */
const MOST = 0.85;
/** The edge of a cell is under its lines: this much of it, points at most. */
const RIM = 1.5;
/** ... and at most this share of it, for a very small cell. */
const RIM_SHARE = 0.1;

/** What is seen: a colour, or null for something with no one colour. */
type Seen = string | null;

/** `color` at `alpha` over `under`, both RRGGBB. */
export function mixed(color: string, alpha: number, under: string): string {
  const a = Math.min(1, Math.max(0, alpha));
  return [0, 2, 4]
    .map((i) => {
      const from = parseInt(under.slice(i, i + 2), 16);
      const to = parseInt(color.slice(i, i + 2), 16);
      return Math.round(from + (to - from) * a)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")
    .toUpperCase();
}

/** The places looked at from `lo` to `hi`. */
function placesIn(lo: number, hi: number): number[] {
  const rim = Math.min(RIM, RIM_SHARE * (hi - lo));
  const step = (hi - lo - 2 * rim) / ACROSS;
  return Array.from({ length: ACROSS }, (_, k) => lo + rim + (k + 0.5) * step);
}

/**
 * Each cell's colour: RRGGBB, undefined for white paper, null when it has no
 * one colour. `marks` are in the order they are painted. `cellsUnder` says
 * which cells a box may reach; it may name a cell more than once. Every look is
 * taken from `work`, and no cell has a colour when nothing is left of it.
 */
export function cellFills(
  cells: readonly DrawnBox[],
  marks: readonly DrawnMark[],
  cellsUnder: (box: DrawnBox) => Iterable<number>,
  work: Work,
): (string | null | undefined)[] {
  /** One colour, or one for each place, row by row. */
  const seen: (Seen | Seen[])[] = cells.map(() => PAPER);
  const places = new Map<number, readonly [number[], number[]]>();
  for (const mark of marks) {
    // A line drawn around something covers none of it.
    if (mark.outline) continue;
    const { color, alpha = 1, hole } = mark;
    /** Whatever was there, it is not seen any more. */
    const hides = color === undefined || alpha >= 1;
    const over = (under: Seen): Seen => {
      if (color === undefined) return null;
      if (alpha >= 1) return color;
      return under === null ? null : mixed(color, alpha, under);
    };
    const covers = (x: number, y: number, [x0, y0, x1, y1]: DrawnBox) =>
      x > x0 && x < x1 && y > y0 && y < y1;
    const done = new Set<number>();
    for (const k of cellsUnder(mark.box)) {
      work.left -= 1;
      if (work.left < 0) return cells.map(() => null);
      if (done.has(k)) continue;
      done.add(k);
      const known = seen[k]!;
      // Word paints a cell, and then each of its lines, in one colour.
      if (typeof known === "string" && over(known) === known) continue;
      let at = places.get(k);
      if (!at) {
        const [x0, y0, x1, y1] = cells[k]!;
        places.set(k, (at = [placesIn(x0, x1), placesIn(y0, y1)]));
      }
      const [xs, ys] = at;
      const ends = [
        [xs[0]!, ys[0]!],
        [xs.at(-1)!, ys.at(-1)!],
      ] as const;
      if (
        (hides || !Array.isArray(known)) &&
        !hole &&
        ends.every(([x, y]) => covers(x, y, mark.box))
      ) {
        seen[k] = over(Array.isArray(known) ? null : known);
        continue;
      }
      work.left -= ACROSS * ACROSS;
      seen[k] = ys.flatMap((y, r) =>
        xs.map((x, c) => {
          const under = Array.isArray(known) ? known[r * ACROSS + c]! : known;
          return covers(x, y, mark.box) && !(hole && covers(x, y, hole))
            ? over(under)
            : under;
        }),
      );
    }
  }
  return seen.map((s) => {
    const color = Array.isArray(s) ? mostOf(s) : s;
    return color === PAPER ? undefined : color;
  });
}

/** The colour nearly all places have, or null. */
function mostOf(places: readonly Seen[]): Seen {
  const counts = new Map<Seen, number>();
  for (const s of places) counts.set(s, (counts.get(s) ?? 0) + 1);
  for (const [color, n] of counts) if (n >= MOST * places.length) return color;
  return null;
}
