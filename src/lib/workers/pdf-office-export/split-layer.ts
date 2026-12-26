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
 *     what it is can be seen, when hardly any of it is hidden, or when what
 *     lies on it lies wholly inside it. Otherwise it and all that hide it
 *     stay in the picture ({@link tells}).
 *  3. Letters, curves, masks and patterns always stay, and so does anything
 *     that hides a part of them.
 *  4. A shape that touches ink of its own colour that stays, stays too: an
 *     arrow's line with its head, and a black box with the black letters on
 *     it, which a clear picture would show.
 *  5. A shape with ink of the picture under it and over it stays.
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

/** At least this opaque, a thing hides what is under it. */
const HIDES = 0.5;
/** Hiding a part of a drawing this thick, in points, hides something. */
const THICK = 1.5;
/** Up to this share of a thing may be hidden and nothing is. */
const HARDLY = 0.1;
/**
 * How far past a rounded corner a thing may reach and still lie on the shape:
 * a square corner on one of five points tells nothing, on a circle it would.
 */
const CORNER = 2;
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

const areaOf = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);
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

/** Is there paint of `a` at `p`? */
function paintsAt(a: Ink, p: Point): boolean {
  if (!a.outline)
    return a.parts.some(
      (b) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3],
    );
  const d = distanceTo(a.outline, p);
  return a.filled ? d <= a.pen : Math.abs(d) <= a.pen;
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
  return [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ];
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
  const pull = Math.min(PULL, w / 4, h / 4);
  if (o.geom === "ellipse")
    return [
      [x + pull, y + h / 2],
      [x + w - pull, y + h / 2],
      [x + w / 2, y + pull],
      [x + w / 2, y + h - pull],
    ];
  // A rounded corner's middle is 0.29 r in from the corner of the box.
  const d = Math.max(
    pull,
    Math.min((o.radius ?? 0) * 0.3 + pull / 2, w / 2, h / 2),
  );
  return [
    [x + d, y + d],
    [x + w - d, y + d],
    [x + d, y + h - d],
    [x + w - d, y + h - d],
  ];
}

/** How much of `a` lies under `b`, as a share of all its parts. */
function shareUnder(a: Ink, b: Ink): number {
  let all = 0;
  let under = 0;
  for (const p of a.parts) {
    all += areaOf(p);
    for (const q of b.parts) {
      const w = Math.min(p[2], q[2]) - Math.max(p[0], q[0]);
      const h = Math.min(p[3], q[3]) - Math.max(p[1], q[1]);
      if (w > 0 && h > 0) under += w * h;
    }
  }
  return all > 0 ? under / all : 0;
}

/** Is a part of the drawing `a` under `b`, and not just along its edge? */
function buries(b: Ink, a: Ink): boolean {
  return b.parts.some((q) => {
    const side = thinSide(q);
    const deep = side < THICK ? null : Math.min(THICK, side / 4);
    return a.parts.some((p) => {
      const w = Math.min(p[2], q[2]) - Math.max(p[0], q[0]);
      const h = Math.min(p[3], q[3]) - Math.max(p[1], q[1]);
      if (w <= 0 || h <= 0) return false;
      return (
        (w >= THICK && h >= THICK) || (deep !== null && !apart(p, q, -deep))
      );
    });
  });
}

/**
 * Which of the `later` things on `a` have to stay on it, because taking them
 * away would tell something: none, some, or all that hide it.
 */
function tells(a: Ink, later: readonly Ink[]): Ink[] {
  const clear = later.filter((b) => opacity(b) < HIDES);
  const together =
    1 - clear.reduce((left, b) => left * (1 - opacity(b)), 1) >= HIDES;
  const on = later.filter(
    (b) => (together || opacity(b) >= HIDES) && !inside(b, a, 0.5, CORNER),
  );
  if (on.length === 0) return [];
  const share = on.reduce((t, b) => t + shareUnder(a, b), 0);
  const { outline } = a;
  if (!outline) return share > HARDLY ? on : on.filter((b) => buries(b, a));
  if (share <= HARDLY) return [];
  return telling(outline).some((p) => on.some((b) => paintsAt(b, p))) ? on : [];
}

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
 * rectangles of one colour that make one rectangle are one, and so is what is
 * painted on a shape in that shape's own colour, which nobody can see.
 * Nothing painted between two of them may touch the later one.
 */
function thingsOf(layer: readonly Ink[], count: (n: number) => void): Thing[] {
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
  const out: Thing[] = [];
  for (const thing of bordered) {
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
      if (meet(under, now)) break;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ *
 *  What stays
 * ------------------------------------------------------------------ */

/** Marks what stays in the picture; returns, for the rest, which is above. */
function settle(
  things: readonly Thing[],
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
  for (const [i, later] of on) {
    const covers = tells(things[i]!, later) as Thing[];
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
 */
export function splitLayers(layers: readonly (readonly Ink[])[]): SplitLayer[] {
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
  const things = layers.map((layer) =>
    layer.length > MAX_SPLIT_THINGS || layer.every((i) => !i.shape)
      ? null
      : bounded(() => thingsOf(layer, count)),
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
    const above = all ? bounded(() => settle(all, count)) : null;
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
  return all.some(({ ink, n }, k) => {
    const later = all
      .slice(k + 1)
      .filter((o) => o.n > n && meet(ink, o.ink))
      .map((o) => o.ink);
    return later.length > 0 && tells(ink, later).length > 0;
  });
}
