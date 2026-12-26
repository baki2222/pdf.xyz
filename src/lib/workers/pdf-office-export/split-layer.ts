/**
 * One layer of a page's drawing, taken apart: the shapes that lie under its
 * picture, the picture (at most one), and the shapes over it. Pure.
 *
 * ── NOTHING HIDDEN COMES LOOSE ──────────────────────────────────────────────
 *
 * Until 2026-12-26 a layer was one picture, so what an author had painted over
 * was not in the file at all. A shape can be dragged away, so a cover may
 * leave the picture only when there is nothing under it to find. Every shape
 * starts outside the picture and can only fall back into it:
 *
 *  1. A later thing hides an earlier one when it is at least half opaque, or
 *     when several clear ones together are.
 *  2. An earlier plain outline has nothing to tell when the points that say
 *     what it is can be seen, or half of them and the rest lie under things
 *     that lie wholly on it and can be told from what is round it: the
 *     heading of a card, the filled part of a meter. Otherwise it and all
 *     that hide it stay in the picture ({@link tells}).
 *  3. Letters, curves, masks and patterns always stay, and so does anything
 *     that hides a part of them, however thin it is.
 *  4. A shape that touches ink of its own colour that stays, stays too: an
 *     arrow's line with its head, and a black box with the black letters on
 *     it, which a clear picture would show.
 *  5. A shape with ink of the picture under it and over it stays.
 *
 * A plain shape wholly under later opaque ones, and a white one on the bare
 * slide, are in no picture and no shape: they are left out.
 *
 * No rule asks what is hidden: a bar over a word drawn as outlines, as sticks
 * or as blocks is the same case (`split-layer.test.ts`).
 */
import {
  distanceTo,
  inkOfShape,
  lineEnds,
  type Box,
  type Ink,
  type NativeShape,
  type Outline,
  type Point,
} from "./native-shapes";

/** Drawn things in a layer beyond which it stays one picture. */
export const MAX_SPLIT_THINGS = 3_000;
/** Shapes on a page beyond which the small ones go back. */
export const MAX_PAGE_SHAPES = 200;
/** Small: up to this many times the size of the first shape too many. */
const SMALL_BESIDE = 5;
const ROUNDS = 12;
/** Pairs looked at, per page, before every layer left stays one picture. */
const PAIR_CHECKS = 60_000_000;
/** Cutting a cover out of a box costs about as much as this many pairs. */
const CUT_COST = 40;

/** At least this opaque, a thing hides what is under it. */
const HIDES = 0.5;
/** A drawing reaching this far under a thing's edge, in points, is not hidden. */
const EDGE = 1.5;
/** A gap this wide on each side of a point, in points, shows nothing. */
const HAIR = 0.25;
/**
 * How far past a rounded corner a thing may reach and still lie on the shape:
 * a square corner on one of five points tells nothing, on a circle it would.
 */
const CORNER = 3;
/** How far inside a shape its telling points are looked for, in points. */
const PULL = 3;

export interface SplitLayer {
  below: NativeShape[];
  /** Indexes into the layer, in order, of what its picture shows. */
  ink: number[];
  above: NativeShape[];
}

/** One or more painted things that are one thing on the slide. */
interface Thing extends Ink {
  from: number[];
  /** It stays in the picture. */
  stays: boolean;
}

const thinSide = (b: Box) => Math.min(b[2] - b[0], b[3] - b[1]);
const apart = (a: Box, b: Box, by: number) =>
  a[0] >= b[2] + by ||
  b[0] >= a[2] + by ||
  a[1] >= b[3] + by ||
  b[1] >= a[3] + by;

/** Do they overlap by more than shared edges do? */
function meet(a: Ink, b: Ink): boolean {
  if (apart(a.box, b.box, 0)) return false;
  return a.parts.some((p) =>
    b.parts.some((q) => {
      const by = Math.min(0.5, thinSide(p) / 2, thinSide(q) / 2);
      return !apart(p, q, -by);
    }),
  );
}

const touch = (a: Ink, b: Ink) =>
  !apart(a.box, b.box, 0.5) &&
  a.parts.some((p) => b.parts.some((q) => !apart(p, q, 0.5)));

function opacity(a: Ink): number {
  if (!a.shape) return 1;
  return Math.max(a.shape.fill?.alpha ?? 0, a.shape.stroke?.alpha ?? 0);
}

/** Is there paint of `a` within `by` of `p`? */
function paintsAt(a: Ink, p: Point, by: number): boolean {
  if (!a.outline)
    return a.parts.some(
      (b) =>
        p[0] >= b[0] - by &&
        p[0] <= b[2] + by &&
        p[1] >= b[1] - by &&
        p[1] <= b[3] + by,
    );
  const d = distanceTo(a.outline, p);
  return (a.filled ? d : Math.abs(d)) <= a.pen + by;
}

/** Points round everything `a` paints. */
function rimOf(a: Ink): Point[] {
  const [x0, y0, x1, y1] = a.box;
  const o = a.outline;
  if (o?.geom === "line") {
    const [[ax, ay], [bx, by]] = lineEnds(o);
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const [nx, ny] = [((by - ay) / len) * a.pen, ((ax - bx) / len) * a.pen];
    return [
      [ax + nx, ay + ny],
      [ax - nx, ay - ny],
      [bx + nx, by + ny],
      [bx - nx, by - ny],
    ];
  }
  const round = (cx: number, cy: number, rx: number, ry: number, n: number) =>
    Array.from({ length: n }, (_, k): Point => {
      const t = (2 * Math.PI * k) / n;
      return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)];
    });
  if (o?.geom === "ellipse")
    return round(
      (x0 + x1) / 2,
      (y0 + y1) / 2,
      (x1 - x0) / 2,
      (y1 - y0) / 2,
      64,
    );
  if (o?.geom === "roundRect") {
    const r = o.radius! + a.pen;
    return [x0 + r, x1 - r].flatMap((cx) =>
      [y0 + r, y1 - r].flatMap((cy) =>
        // Of each corner's circle only the points towards the corner.
        round(cx, cy, r, r, 32).filter(
          ([x, y]) =>
            (cx < (x0 + x1) / 2 ? x <= cx + 1e-6 : x >= cx - 1e-6) &&
            (cy < (y0 + y1) / 2 ? y <= cy + 1e-6 : y >= cy - 1e-6),
        ),
      ),
    );
  }
  // Drawing that is no plain outline is only known by its pieces.
  return (o ? [a.box] : a.parts).flatMap(([l, t, r, b]): Point[] => [
    [l, t],
    [r, t],
    [l, b],
    [r, b],
  ]);
}

/** Does `b` lie wholly inside the plain outline of `a`, pen included? */
function inside(b: Ink, a: Ink, by: number, round = 0): boolean {
  const o = a.outline;
  if (!o) return false;
  const [p, q] = [a.box, b.box];
  if (
    q[0] < p[0] - by ||
    q[1] < p[1] - by ||
    q[2] > p[2] + by ||
    q[3] > p[3] + by
  )
    return false;
  return (
    o.geom === "rect" ||
    rimOf(b).every(
      (point) => distanceTo(o, point) <= a.pen + Math.max(by, round),
    )
  );
}

/** The points that say what a plain outline is, a little inside it. */
function telling(o: Outline): Point[] {
  if (o.geom === "line") {
    const [[ax, ay], [bx, by]] = lineEnds(o);
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const t = Math.min(PULL / len, 0.25);
    return [
      [ax + (bx - ax) * t, ay + (by - ay) * t],
      [bx + (ax - bx) * t, by + (ay - by) * t],
    ];
  }
  const { x, y, width: w, height: h } = o;
  const [px, py] = [Math.min(PULL, w / 4), Math.min(PULL, h / 4)];
  if (o.geom === "ellipse")
    return [
      [x + px, y + h / 2],
      [x + w - px, y + h / 2],
      [x + w / 2, y + py],
      [x + w / 2, y + h - py],
    ];
  // A rounded corner's middle is 0.29 r in from the corner of the box.
  const round = (pull: number, side: number) =>
    Math.max(pull, Math.min((o.radius ?? 0) * 0.3 + pull / 2, side / 2));
  const [dx, dy] = [round(px, w), round(py, h)];
  return [
    [x + dx, y + dy],
    [x + w - dx, y + dy],
    [x + dx, y + h - dy],
    [x + w - dx, y + h - dy],
  ];
}

/**
 * Which of the `later` things on `a` have to stay on it, because taking them
 * away would tell something: none, some, or all that hide it. `ground`: the
 * colours round `a`; a thing on it in one of these looks like its end and not
 * like a thing on it. Null: they are not known.
 */
function tells(
  a: Ink,
  later: readonly Ink[],
  ground: readonly string[] | null,
): readonly Ink[] {
  const clear = later.filter((b) => opacity(b) < HIDES);
  const together =
    1 - clear.reduce((left, b) => left * (1 - opacity(b)), 1) >= HIDES;
  const on = together ? later : later.filter((b) => opacity(b) >= HIDES);
  if (!a.outline) return on.filter((b) => buries(b, a));
  const points = telling(a.outline).map((p) =>
    on.filter((b) => paintsAt(b, p, HAIR)),
  );
  const seen = points.filter((covers) => covers.length === 0).length;
  // Three of a box's corners say where the fourth is.
  const box = a.outline.geom === "rect" || a.outline.geom === "roundRect";
  if (seen >= (box ? 3 : points.length)) return [];
  const mark = (b: Ink) =>
    !!ground &&
    !!b.colors &&
    !alike(b.colors, ground, 8) &&
    inside(b, a, 1, CORNER);
  return 2 * seen >= points.length && points.every((c) => c.every(mark))
    ? []
    : on;
}

/**
 * Is a part of the drawing `a` under `b`, and not just along its edge, as the
 * end of a connector is under the box it leads to?
 */
const buries = (b: Ink, a: Ink) =>
  b.parts.some((q) => {
    const edge = Math.min(EDGE, thinSide(q) / 4);
    return a.parts.some((p) => !apart(p, q, -edge));
  });

/** Colours a reader cannot tell apart, by up to `by` of 255 levels. */
function alike(a: readonly string[], b: readonly string[], by: number) {
  const level = (c: string, k: number) =>
    parseInt(c.slice(2 * k, 2 * k + 2), 16);
  return a.some((c) =>
    b.some((d) =>
      [0, 1, 2].every((k) => Math.abs(level(c, k) - level(d, k)) <= by),
    ),
  );
}

/** Ink of the picture that `a` may not leave behind (rule 4). */
function belongs(a: Ink, ink: Ink, inkIsLater: boolean): boolean {
  // It is painted with what is under it, which has to be in the picture.
  if (ink.mixes) return inkIsLater && meet(a, ink);
  // Its colour is not known, and it is on `a`: it may not show there.
  if (!ink.colors) return inkIsLater && !ink.outline && meet(a, ink);
  return alike(a.colors!, ink.colors, ink.outline ? 2 : 8) && touch(a, ink);
}

/* ------------------------------------------------------------------ *
 *  Things that are one thing
 * ------------------------------------------------------------------ */

const near = (a: number, b: number) => Math.abs(a - b) < 0.05;

function sameOutline(a: Outline, b: Outline): boolean {
  return (
    a.geom === b.geom &&
    near(a.x, b.x) &&
    near(a.y, b.y) &&
    near(a.width, b.width) &&
    near(a.height, b.height) &&
    near(a.radius ?? 0, b.radius ?? 0)
  );
}

/** One opaque colour and no border, or null. */
const flatColour = (a: Ink) =>
  a.shape && !a.shape.stroke && a.shape.fill && a.shape.fill.alpha > 0.999
    ? a.shape.fill.color
    : null;

/** `a` and `b` as one rectangle, when together they are exactly one. */
function union(a: NativeShape, b: NativeShape): NativeShape | null {
  if (a.geom !== "rect" || b.geom !== "rect") return null;
  const [ax, ay, bx, by] = [
    a.x + a.width,
    a.y + a.height,
    b.x + b.width,
    b.y + b.height,
  ];
  const row =
    near(a.y, b.y) && near(ay, by) && a.x <= bx + 0.05 && b.x <= ax + 0.05;
  const column =
    near(a.x, b.x) && near(ax, bx) && a.y <= by + 0.05 && b.y <= ay + 0.05;
  const covers =
    a.x >= b.x - 0.05 &&
    a.y >= b.y - 0.05 &&
    ax <= bx + 0.05 &&
    ay <= by + 0.05;
  if (!row && !column && !covers) return null;
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return {
    ...a,
    x,
    y,
    width: Math.max(ax, bx) - x,
    height: Math.max(ay, by) - y,
  };
}

class TooManyPairs extends Error {}

/**
 * The layer's things: a fill and the border painted right after it are one,
 * what is one thing on the page is one ({@link joined}), and what nobody can
 * see is left out. Joining and leaving out go on until neither finds more:
 * boxes painted out in the colour of their panel are first gone, and then
 * what painted them out is part of the panel.
 */
function thingsOf(
  layer: readonly Ink[],
  onBare: boolean,
  count: (n: number) => void,
): Thing[] {
  const bordered: Thing[] = [];
  layer.forEach((ink, k) => {
    const last = bordered.at(-1);
    const [fill, line] = [last?.shape, ink.shape];
    if (
      fill?.fill &&
      !fill.stroke &&
      line?.stroke &&
      !line.fill &&
      sameOutline(fill, line)
    ) {
      bordered[bordered.length - 1] = {
        ...inkOfShape({ ...fill, stroke: line.stroke }),
        from: [...last!.from, k],
        stays: false,
      };
      return;
    }
    bordered.push({ ...ink, from: [k], stays: !ink.shape });
  });
  for (let things = bordered; ;) {
    const one = joined(things, count);
    const seen = withoutPaintedOver(one, count);
    if (seen.length === one.length)
      return onBare ? withoutWhiteOnWhite(seen, count) : seen;
    things = seen;
  }
}

/**
 * Rectangles of one colour that make one rectangle are one, and so is what is
 * painted on a shape in that shape's own colour, which nobody can see.
 * Nothing painted between two of them may touch the later one.
 */
function joined(things: readonly Thing[], count: (n: number) => void): Thing[] {
  const out: Thing[] = [];
  for (const thing of things) {
    let now = thing;
    out.push(now);
    let at = out.length - 1;
    for (let k = at - 1; k >= 0 && now.shape; k--) {
      const under = out[k]!;
      count(1);
      const colour = flatColour(under);
      const one =
        colour !== null && flatColour(now) === colour
          ? union(under.shape!, now.shape)
          : null;
      if (one) {
        now = {
          ...inkOfShape(one),
          from: [...under.from, ...now.from],
          stays: false,
        };
        out[k] = now;
        out.splice(at, 1);
        at = k;
        continue;
      }
      if (
        colour !== null &&
        now.colors!.every((c) => c === colour) &&
        inside(now, under, 0.01)
      ) {
        under.from.push(...now.from);
        out.splice(at, 1);
        break;
      }
      if (apart(under.box, now.box, 0)) continue;
      count(under.parts.length * now.parts.length);
      if (meet(under, now)) break;
    }
  }
  return out;
}

/** Opaque all over, its border too. */
const solid = (a: Thing) =>
  !!a.shape?.fill &&
  a.shape.fill.alpha > 0.999 &&
  (a.shape.stroke?.alpha ?? 1) > 0.999;

/** What of `left` is not under `cover`, in boxes. Slivers are not kept. */
function uncovered(left: readonly Box[], cover: Box): Box[] {
  const some = (b: Box) => (thinSide(b) > 0.05 ? [b] : []);
  return left.flatMap((b) => {
    if (apart(b, cover, 0)) return [b];
    const [x0, y0, x1, y1] = b;
    const [top, bottom] = [Math.max(y0, cover[1]), Math.min(y1, cover[3])];
    return [
      ...some([x0, y0, x1, top]),
      ...some([x0, bottom, x1, y1]),
      ...some([x0, top, cover[0], bottom]),
      ...some([cover[2], top, x1, bottom]),
    ];
  });
}

/**
 * Without the plain shapes that lie wholly under later opaque ones. Nobody
 * sees them on the page, so they are not in the file: a cell painted twice, a
 * panel under tiles, a word of blocks painted out block by block.
 */
function withoutPaintedOver(
  things: readonly Thing[],
  count: (n: number) => void,
): Thing[] {
  const covers = things.flatMap((cover, at) =>
    solid(cover) ? [{ cover, at, box: [...cover.box] as Box }] : [],
  );
  count(things.length * covers.length);
  return things.filter((t, k) => {
    if (!t.shape) return true;
    const box = [...t.box] as Box;
    let left = [box];
    for (const { cover, at, box: over } of covers) {
      if (at <= k || apart(box, over, -0.05)) continue;
      if (inside(t, cover, 0.05)) return false;
      if (cover.shape!.geom !== "rect") continue;
      count(CUT_COST * left.length);
      left = uncovered(left, over);
      if (left.length === 0) return false;
    }
    return true;
  });
}

/**
 * Without the white boxes that lie on the bare slide, wherever they are in the
 * paint order: nobody sees them until the slide gets another colour.
 */
function withoutWhiteOnWhite(
  things: readonly Thing[],
  count: (n: number) => void,
): Thing[] {
  const out: Thing[] = [];
  for (const t of things) {
    if (t.shape && !t.shape.stroke && t.shape.fill?.color === "FFFFFF") {
      count(out.length);
      if (out.every((b) => apart(t.box, b.box, -0.05))) continue;
    }
    out.push(t);
  }
  return out;
}

/* ------------------------------------------------------------------ *
 *  What stays
 * ------------------------------------------------------------------ */

/** Marks what stays in the picture; returns, for the rest, which is above. */
function settle(
  things: readonly Thing[],
  before: readonly Thing[],
  count: (n: number) => void,
): ReadonlySet<Thing> {
  const above = new Set<Thing>();
  const free = things.flatMap((t, k) => (t.stays ? [] : [k]));
  if (free.length === 0) return above;
  const isFree = new Set(free);
  /** Pairs that overlap, one of them free: earlier, later. */
  const pairs: [number, number][] = [];
  const kin: [free: Thing, other: Thing][] = [];
  for (const f of free)
    things.forEach((other, k) => {
      if (k === f || (isFree.has(k) && k > f)) return;
      const [i, j] = k < f ? [k, f] : [f, k];
      const one = things[f]!;
      if (apart(one.box, other.box, 0.5)) return;
      count(one.parts.length * other.parts.length);
      if (meet(one, other)) pairs.push([i, j]);
      if (belongs(one, other, k > f)) kin.push([one, other]);
      if (isFree.has(k) && belongs(other, one, f > k)) kin.push([other, one]);
    });
  count(things.length * free.length);
  pairs.sort((a, b) => a[1] - b[1]);
  const on = new Map<number, Thing[]>();
  for (const [i, j] of pairs) {
    const later = on.get(i);
    if (later) later.push(things[j]!);
    else on.set(i, [things[j]!]);
  }
  /** The colours a thing lies on, and white when it is on the bare slide. */
  const groundOf = (i: number) => {
    const a = things[i]!;
    if (!a.outline) return null;
    const under = [...before, ...things.slice(0, i)].filter(
      (b) => !apart(a.box, b.box, 0),
    );
    count(before.length + i);
    const bare = !under.some((b) => inside(a, b, 0.5, CORNER));
    return [
      ...(bare ? ["FFFFFF"] : []),
      ...under.flatMap((b) => b.colors ?? []),
    ];
  };
  for (const [i, later] of on) {
    const covers = tells(things[i]!, later, groundOf(i)) as readonly Thing[];
    if (covers.length === 0) continue;
    things[i]!.stays = true;
    for (const c of covers) c.stays = true;
  }
  for (let round = 0; ; round++) {
    if (round >= ROUNDS) {
      for (const t of things) t.stays = true;
      return above;
    }
    let again = false;
    for (const [one, other] of kin)
      if (!one.stays && other.stays) again = one.stays = true;
    if (again) continue;
    above.clear();
    for (const [i, j] of pairs) {
      const [under, over] = [things[i]!, things[j]!];
      if (!over.stays && (under.stays || above.has(under))) above.add(over);
    }
    for (const [i, j] of pairs)
      if (above.has(things[i]!) && things[j]!.stays && !things[i]!.stays)
        again = things[i]!.stays = true;
    if (!again) return above;
  }
}

/**
 * The page's layers, each taken apart. A layer with more things than this can
 * look at, and every layer once the page is past its pairs, comes back whole.
 * `onBare`: nothing is on the slide before the first of them.
 */
export function splitLayers(
  layers: readonly (readonly Ink[])[],
  onBare = false,
): SplitLayer[] {
  let checks = 0;
  const count = (n: number) => {
    checks += n;
    if (checks > PAIR_CHECKS) throw new TooManyPairs();
  };
  const whole = (layer: readonly Ink[]): SplitLayer => ({
    below: [],
    ink: layer.map((_, k) => k),
    above: [],
  });
  const bounded = <T>(work: () => T): T | null => {
    try {
      return work();
    } catch (error) {
      if (error instanceof TooManyPairs) return null;
      throw error;
    }
  };
  const things = layers.map((layer, n) =>
    layer.length > MAX_SPLIT_THINGS || layer.every((i) => !i.shape)
      ? null
      : bounded(() => thingsOf(layer, onBare && n === 0, count)),
  );
  const size = (t: Thing) => Math.max(t.box[2] - t.box[0], t.box[3] - t.box[1]);
  const free = things.flatMap((t) => (t ?? []).filter((x) => !x.stays));
  if (free.length > MAX_PAGE_SHAPES) {
    const sizes = free.map(size).sort((a, b) => b - a);
    const small = SMALL_BESIDE * sizes[MAX_PAGE_SHAPES]!;
    for (const t of free) if (size(t) <= small) t.stays = true;
  }
  return layers.map((layer, n) => {
    const all = things[n];
    const above = all
      ? bounded(() =>
          settle(
            all,
            things.slice(0, n).flatMap((t) => t ?? []),
            count,
          ),
        )
      : null;
    if (!all || !above) return whole(layer);
    const shapes = (over: boolean) =>
      all.flatMap((t) => (!t.stays && above.has(t) === over ? [t.shape!] : []));
    return {
      below: shapes(false),
      ink: all.flatMap((t) => (t.stays ? t.from : [])).sort((a, b) => a - b),
      above: shapes(true),
    };
  });
}

/**
 * Would a page drawn as ONE picture show something new as separate layers?
 * True when a thing in a later step hides a thing in an earlier one, and when
 * there is too much to say.
 */
export function layersHide(steps: readonly (readonly Ink[])[]): boolean {
  const all = steps.flatMap((step, n) => step.map((ink) => ({ ink, n })));
  if (all.length > MAX_SPLIT_THINGS) return true;
  let checks = 0;
  return all.some(({ ink, n }, k) => {
    const later: Ink[] = [];
    for (let j = k + 1; j < all.length; j++) {
      const over = all[j]!;
      if (over.n === n || apart(ink.box, over.ink.box, 0)) continue;
      checks += ink.parts.length * over.ink.parts.length;
      if (checks > PAIR_CHECKS) return true;
      if (meet(ink, over.ink)) later.push(over.ink);
    }
    return tells(ink, later, null).length > 0;
  });
}
