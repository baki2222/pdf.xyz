/**
 * Which painted path is a shape PowerPoint draws exactly: an upright
 * rectangle, a rounded rectangle, an ellipse or a straight line. Pure: a path
 * and the painter's state in, points of the page out (y down).
 *
 * Until 2026-12-26 all drawing of a page went to the slide as pictures, so a
 * box could not be recoloured or a line moved. What is not one of these four
 * still does. A path is one of them only when every point of its outline lies
 * within {@link TOLERANCE} of the shape's, so a near miss (an egg, one corner
 * rounder than the others, a box turned by two degrees) stays a picture.
 *
 * Which shapes may then leave the picture is `./split-layer`'s question: a
 * shape PowerPoint can draw may still hide something.
 */
import { containsRect, type ClipShape } from "./picture-pixels";

export type Box = [number, number, number, number];
export type Point = [number, number];
type Matrix = readonly number[];

export interface Outline {
  geom: "rect" | "roundRect" | "ellipse" | "line";
  /** The outline's own box, without the pen. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** `roundRect` only: the corners' radius. */
  radius?: number;
  /** `line` only: it rises from left to right. */
  rising?: true;
}

export interface ShapePaint {
  /** "RRGGBB". */
  color: string;
  /** 0 to 1. */
  alpha: number;
}

export interface ShapePen extends ShapePaint {
  /** In points. */
  width: number;
  cap: LineCap;
  join: LineJoin;
  miterLimit: number;
}
export type LineCap = "flat" | "round" | "square";
export type LineJoin = "miter" | "round" | "bevel";

/** A shape as PowerPoint draws it. A line has no fill. */
export interface NativeShape extends Outline {
  fill: ShapePaint | null;
  stroke: ShapePen | null;
}

/** One painted thing, as `./split-layer` looks at it. */
export interface Ink {
  /** Null: it can only be drawn as a picture. */
  shape: NativeShape | null;
  /**
   * Its outline, when it is a plain one and nothing cuts it, whatever fills
   * it. Null for letters, curves, several outlines, masks and patterns.
   */
  outline: Outline | null;
  /** Half the pen's width; 0 when only filled. */
  pen: number;
  filled: boolean;
  /** Everything it paints lies in here. */
  box: Box;
  /** The same more closely: a line is measured along itself. */
  parts: readonly Box[];
  /** The colours it paints; null when they are not known. */
  colors: readonly string[] | null;
  /** Its colour depends on what is under it (a blend mode). */
  mixes?: true;
}

/** What the painter had set when it painted the path. */
export interface PathState {
  ctm: Matrix;
  clip: Box;
  clipShapes: readonly ClipShape[];
  /** Null: a gradient or a pattern. */
  fill: string | null;
  stroke: string | null;
  fillAlpha: number;
  strokeAlpha: number;
  lineWidth: number;
  cap: LineCap;
  join: LineJoin;
  miterLimit: number;
  /** Lengths of its dashes; none, or only zeros, is a solid line. */
  dash: readonly number[];
  /** The colour goes on the page as it is: no blend mode. */
  normalBlend: boolean;
  /** Painted through a soft mask, or in a group that is not plain. */
  indirect: boolean;
  /** Filled or stroked with a tiling pattern or a mesh, which can hold detail. */
  patterned: boolean;
}

export interface PathPaint {
  fills: boolean;
  strokes: boolean;
  /** The operator closes the path before it paints. */
  closes: boolean;
  /** The thinnest line the painter draws, in points. */
  minPen: number;
}

/** How far a point may be from the shape's outline, in points. */
export const TOLERANCE = 0.25;
/** Curved outlines shorter than this are left alone: icons, letters, dots. */
export const MIN_CURVED_SIDE = 12;
/** Numbers in a path beyond which it is not looked at. */
const MAX_PATH_NUMBERS = 1_500;
/** Pieces a stroked path is measured in, at most, and how long one is. */
const MAX_PIECES = 512;
const PIECE = 8;
/** Rows a filled path is measured in, at most. */
const MAX_ROWS = 64;
/** Numbers in a path beyond which it is only its box. */
const MAX_MEASURED_NUMBERS = 20_000;
/** A paint this clear shows nothing. */
const MIN_ALPHA = 0.02;

const near = (a: number, b: number, by = 0.05) => Math.abs(a - b) <= by;

interface Subpath {
  /** Its corners: the points between its segments. */
  points: Point[];
  /** The whole outline as short straight steps. */
  flat: Point[];
  curved: boolean;
  /** Closed by an operator, or back where it began. */
  closed: boolean;
  /** Back where it began, but never closed: its ends are not joined. */
  meets: boolean;
}

/** `path` in page points; null when it is no path this module reads. */
function subpathsOf(path: ArrayLike<number>, m: Matrix): Subpath[] | null {
  const at = (i: number): Point => [
    m[0]! * path[i]! + m[2]! * path[i + 1]! + m[4]!,
    m[1]! * path[i]! + m[3]! * path[i + 1]! + m[5]!,
  ];
  const all: Subpath[] = [];
  let s: Subpath | null = null;
  const open = (p: Point) => {
    s = { points: [p], flat: [p], curved: false, closed: false, meets: false };
    all.push(s);
    return s;
  };
  for (let i = 0; i < path.length;) {
    const op = path[i++]!;
    if (op === 0) {
      open(at(i));
      i += 2;
      continue;
    }
    if (!s) return null;
    // Drawing on after a path was closed starts a new one where it began.
    let cur: Subpath = s;
    if (op === 4) {
      cur.closed = true;
      continue;
    }
    if (cur.closed) cur = open(cur.points[0]!);
    const from = cur.points.at(-1)!;
    if (op === 1) {
      const p = at(i);
      i += 2;
      if (near(p[0], from[0], 0.01) && near(p[1], from[1], 0.01)) continue;
      cur.points.push(p);
      cur.flat.push(p);
    } else if (op === 2 || op === 3) {
      const n = op === 2 ? 3 : 2;
      const c = [from, ...Array.from({ length: n }, (_, k) => at(i + 2 * k))];
      i += 2 * n;
      let length = 0;
      for (let k = 1; k < c.length; k++)
        length += Math.hypot(c[k]![0] - c[k - 1]![0], c[k]![1] - c[k - 1]![1]);
      const steps = Math.min(48, Math.max(8, Math.ceil(Math.sqrt(length))));
      for (let k = 1; k <= steps; k++) {
        // De Casteljau, for two control points or one.
        let q = c;
        while (q.length > 1)
          q = q
            .slice(1)
            .map((b, j): Point => [
              q[j]![0] + ((b[0] - q[j]![0]) * k) / steps,
              q[j]![1] + ((b[1] - q[j]![1]) * k) / steps,
            ]);
        cur.flat.push(q[0]!);
      }
      cur.points.push(c.at(-1)!);
      cur.curved = true;
    } else return null;
  }
  for (const u of all) {
    const [a, z] = [u.points[0]!, u.points.at(-1)!];
    if (
      u.points.length < 3 ||
      !near(a[0], z[0], 0.01) ||
      !near(a[1], z[1], 0.01)
    )
      continue;
    u.meets = !u.closed;
    u.closed = true;
    u.points.pop();
  }
  return all.filter((u) => u.points.length > 1 || u.curved);
}

function boundsOf(points: readonly Point[]): Box {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    b[0] = Math.min(b[0], x);
    b[1] = Math.min(b[1], y);
    b[2] = Math.max(b[2], x);
    b[3] = Math.max(b[3], y);
  }
  return b;
}

function areaOf(points: readonly Point[]): number {
  let twice = 0;
  points.forEach(([x, y], k) => {
    const [u, v] = points[(k + 1) % points.length]!;
    twice += x * v - u * y;
  });
  return Math.abs(twice) / 2;
}

/**
 * How far `p` is from the outline, negative inside it. Exact for all but the
 * ellipse, where it is right close to the outline.
 */
export function distanceTo(o: Outline, [px, py]: Point): number {
  if (o.geom === "line") {
    const [[ax, ay], [bx, by]] = lineEnds(o);
    const [dx, dy] = [bx - ax, by - ay];
    const len2 = dx * dx + dy * dy;
    const t =
      len2 > 0
        ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2))
        : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }
  const [a, b] = [o.width / 2, o.height / 2];
  const x = Math.abs(px - o.x - a);
  const y = Math.abs(py - o.y - b);
  if (o.geom === "ellipse") {
    const k = Math.hypot(x / a, y / b);
    if (k < 1e-6) return -Math.min(a, b);
    return ((k - 1) * k) / Math.hypot(x / (a * a), y / (b * b));
  }
  const r = o.radius ?? 0;
  const [qx, qy] = [x - a + r, y - b + r];
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
    Math.min(Math.max(qx, qy), 0) -
    r
  );
}

/** A line's ends, the left one first. */
export function lineEnds(o: Outline): [Point, Point] {
  const [top, bottom] = [o.y, o.y + o.height];
  return [
    [o.x, o.rising ? bottom : top],
    [o.x + o.width, o.rising ? top : bottom],
  ];
}

/** The one plain shape `path` outlines, or null. */
export function outlineOf(
  path: ArrayLike<number>,
  m: Matrix,
  paint: Pick<PathPaint, "fills" | "strokes" | "closes">,
): Outline | null {
  if (path.length > MAX_PATH_NUMBERS) return null;
  const all = subpathsOf(path, m);
  return all && plainOutline(all, paint);
}

function plainOutline(
  all: readonly Subpath[],
  paint: Pick<PathPaint, "fills" | "strokes" | "closes">,
): Outline | null {
  if (all.length !== 1) return null;
  const s = all[0]!;
  const p = s.points;
  const b = boundsOf(s.flat);
  const box = { x: b[0], y: b[1], width: b[2] - b[0], height: b[3] - b[1] };
  const closed = s.closed || paint.closes;
  if (!s.curved) {
    if (p.length === 2) {
      if (paint.fills) return null;
      const rising = (p[1]![0] - p[0]![0]) * (p[1]![1] - p[0]![1]) < 0;
      return { geom: "line", ...box, ...(rising ? { rising } : {}) };
    }
    // A stroke draws only the sides that are there; a fill needs no closing.
    if (p.length !== 4 || (paint.strokes && !closed)) return null;
    if (!(box.width > 0.01 && box.height > 0.01)) return null;
    const upright = p.every((q, k) => {
      const n = p[(k + 1) % 4]!;
      const level = near(q[1], n[1], 0.02);
      const steep = near(q[0], n[0], 0.02);
      const after = p[(k + 2) % 4]!;
      // Each side level or steep, and the next one the other of the two.
      return (
        level !== steep && near(after[level ? 0 : 1], n[level ? 0 : 1], 0.02)
      );
    });
    return upright ? { geom: "rect", ...box } : null;
  }
  const short = Math.min(box.width, box.height);
  if (Math.max(box.width, box.height) < MIN_CURVED_SIDE || short <= 2)
    return null;
  if (!closed) return null;
  // Every step of the outline, and the middle of each: a corner cut straight
  // has both its ends on the box.
  const steps = s.flat.flatMap((q, k): Point[] => {
    const n = s.flat[(k + 1) % s.flat.length]!;
    const part = (t: number): Point => [
      q[0] + (n[0] - q[0]) * t,
      q[1] + (n[1] - q[1]) * t,
    ];
    return [q, part(0.25), part(0.5), part(0.75)];
  });
  const full = box.width * box.height;
  const area = areaOf(s.flat);
  const fits = (o: Outline, want: number) =>
    Math.abs(area - want) < 0.02 * full &&
    steps.every((q) => Math.abs(distanceTo(o, q)) < TOLERANCE)
      ? o
      : null;
  // What its corners leave out of the box is (4 - pi) r².
  const radius = Math.min(
    Math.sqrt(Math.max(0, full - area) / (4 - Math.PI)),
    short / 2,
  );
  return (
    fits({ geom: "ellipse", ...box }, (Math.PI / 4) * full) ??
    fits(
      { geom: "roundRect", ...box, radius },
      full - (4 - Math.PI) * radius * radius,
    )
  );
}

const grow = (b: Box, by: number): Box => [
  b[0] - by,
  b[1] - by,
  b[2] + by,
  b[3] + by,
];
const cut = (a: Box, b: Box): Box | null => {
  const c: Box = [
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ];
  return c[2] > c[0] && c[3] > c[1] ? c : null;
};
const within = (a: Box, b: Box, by: number) =>
  a[0] >= b[0] - by &&
  a[1] >= b[1] - by &&
  a[2] <= b[2] + by &&
  a[3] <= b[3] + by;

export const boxOfOutline = (o: Outline, pen = 0): Box =>
  grow([o.x, o.y, o.x + o.width, o.y + o.height], pen);

/** Boxes along the lines of a stroked path, each about {@link PIECE} long. */
function piecesOf(lines: readonly Point[][], pen: number, clip: Box): Box[] {
  const out: Box[] = [];
  for (const line of lines) {
    let now: Box | null = null;
    const close = () => {
      const seen = now && cut(grow(now, pen), clip);
      if (seen) out.push(seen);
      now = null;
    };
    for (let k = 1; k < line.length; k++) {
      const [a, b] = [line[k - 1]!, line[k]!];
      const upright = near(a[0], b[0], 0.01) || near(a[1], b[1], 0.01);
      const n = upright
        ? 1
        : Math.min(
            MAX_PIECES,
            Math.max(
              1,
              Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / PIECE),
            ),
          );
      for (let j = 0; j < n; j++) {
        const at = (t: number): Point => [
          a[0] + (b[0] - a[0]) * t,
          a[1] + (b[1] - a[1]) * t,
        ];
        const piece = boundsOf([at(j / n), at((j + 1) / n)]);
        const more: Box | null =
          now && boundsOf([...cornersOf(now), ...cornersOf(piece)]);
        if (more && Math.max(more[2] - more[0], more[3] - more[1]) <= PIECE)
          now = more;
        else {
          close();
          now = piece;
        }
        if (out.length > MAX_PIECES) return out;
      }
    }
    close();
  }
  return out;
}
/**
 * Boxes over a filled path, one for each of its rows, as wide as the path is
 * there: an arrow's tip reaches under a box where the arrow's own box, twelve
 * points wide, does not.
 */
function rowsOf(outlines: readonly Point[][], pen: number, clip: Box): Box[] {
  const [, top, , bottom] = boundsOf(outlines.flat());
  const rows = Math.min(MAX_ROWS, Math.max(1, Math.ceil(bottom - top)));
  const step = (bottom - top) / rows || 1;
  const spans = Array.from({ length: rows }, () => [Infinity, -Infinity]);
  for (const line of outlines)
    line.forEach((a, k) => {
      const b = line[(k + 1) % line.length]!;
      const [p, q] = a[1] <= b[1] ? [a, b] : [b, a];
      const row = (y: number) =>
        Math.min(rows - 1, Math.max(0, Math.floor((y - top) / step)));
      for (let r = row(p[1]); r <= row(q[1]); r++) {
        const at = (y: number) => {
          const t = q[1] > p[1] ? (y - p[1]) / (q[1] - p[1]) : 0;
          return p[0] + (q[0] - p[0]) * Math.min(1, Math.max(0, t));
        };
        // A level side is all in one row; any other enters and leaves it.
        const xs =
          q[1] > p[1]
            ? [at(top + r * step), at(top + (r + 1) * step)]
            : [p[0], q[0]];
        const span = spans[r]!;
        span[0] = Math.min(span[0]!, ...xs);
        span[1] = Math.max(span[1]!, ...xs);
      }
    });
  return spans.flatMap(([x0, x1], r) => {
    const box: Box = [x0!, top + r * step, x1!, top + (r + 1) * step];
    const seen = x1! >= x0! && cut(grow(box, pen), clip);
    return seen ? [seen] : [];
  });
}
const cornersOf = (b: Box): Point[] => [
  [b[0], b[1]],
  [b[2], b[3]],
];

/** Where a plain outline puts ink. */
export function partsOf(o: Outline, pen: number, filled: boolean): Box[] {
  const box = boxOfOutline(o, pen);
  if (o.geom === "line") {
    if (o.width < 0.01 || o.height < 0.01) return [box];
    const all = piecesOf([lineEnds(o)], pen, box);
    return all.length > MAX_PIECES ? [box] : all;
  }
  if (filled || o.geom === "ellipse") return [box];
  // A frame: its four sides, wide enough to hold a rounded corner's curve.
  const side = 2 * pen + (o.radius ?? 0) * 0.3;
  const [x0, y0, x1, y1] = box;
  return [
    [x0, y0, x1, Math.min(y1, y0 + side)],
    [x0, Math.max(y0, y1 - side), x1, y1],
    [x0, y0, Math.min(x1, x0 + side), y1],
    [Math.max(x0, x1 - side), y0, x1, y1],
  ];
}

export function inkOfShape(shape: NativeShape): Ink {
  const pen = shape.stroke ? shape.stroke.width / 2 : 0;
  const filled = !!shape.fill;
  const { fill, stroke, ...outline } = shape;
  return {
    shape,
    outline,
    pen,
    filled,
    box: boxOfOutline(outline, pen),
    parts: partsOf(outline, pen, filled),
    colors: [fill, stroke].flatMap((p) => (p ? [p.color] : [])),
  };
}

/**
 * A rectangle's fill or a level line, shortened to an upright clip: what the
 * clip leaves of it is again one. Null when it is not.
 */
function shortened(o: Outline, state: PathState, pen: number, clip: Box) {
  if (o.geom === "rect") {
    const seen = cut(boxOfOutline(o), clip);
    return (
      seen && {
        outline: {
          geom: "rect" as const,
          x: seen[0],
          y: seen[1],
          width: seen[2] - seen[0],
          height: seen[3] - seen[1],
        },
        width: 0,
      }
    );
  }
  const level = o.height < 0.02;
  if (o.geom !== "line" || (!level && o.width >= 0.02)) return null;
  // A flat end is cut flat; a round one shows only on a thick line.
  if (state.cap === "round" && pen > 0.5) return null;
  const past = state.cap === "square" ? pen : 0;
  const band: Box = level
    ? [o.x - past, o.y - pen, o.x + o.width + past, o.y + pen]
    : [o.x - pen, o.y - past, o.x + pen, o.y + o.height + past];
  const seen = cut(band, clip);
  if (!seen) return null;
  const [w, h] = [seen[2] - seen[0], seen[3] - seen[1]];
  return {
    outline: {
      geom: "line" as const,
      x: level ? seen[0] : seen[0] + w / 2,
      y: level ? seen[1] + h / 2 : seen[1],
      width: level ? w : 0,
      height: level ? 0 : h,
    },
    width: level ? h : w,
  };
}

/** One painted path. `seen` is the box of what it shows on the page. */
export function inkOfPath(
  path: ArrayLike<number>,
  paint: PathPaint,
  state: PathState,
  seen: Box,
): Ink {
  const { fills, strokes } = paint;
  const { ctm } = state;
  const [sx, sy] = [Math.hypot(ctm[0]!, ctm[1]!), Math.hypot(ctm[2]!, ctm[3]!)];
  const width = Math.max(state.lineWidth * Math.max(sx, sy), paint.minPen);
  const pen = strokes ? width / 2 : 0;
  const all =
    path.length <= MAX_MEASURED_NUMBERS ? subpathsOf(path, ctm) : null;
  const colors = [
    ...(fills ? [state.fill] : []),
    ...(strokes ? [state.stroke] : []),
  ];
  const picture: Ink = {
    shape: null,
    outline: null,
    pen,
    filled: fills,
    box: seen,
    parts: [seen],
    colors: colors.every((c) => c !== null) ? (colors as string[]) : null,
  };
  if (!all || all.length === 0) return picture;
  const plain =
    path.length <= MAX_PATH_NUMBERS && !state.indirect && !state.patterned
      ? plainOutline(all, paint)
      : null;
  if (!plain) {
    const parts = fills
      ? rowsOf(
          all.map((s) => s.flat),
          pen,
          state.clip,
        )
      : piecesOf(
          all.map(({ flat, closed }) =>
            closed || paint.closes ? [...flat, flat[0]!] : flat,
          ),
          pen,
          state.clip,
        );
    return parts.length === 0 || parts.length > MAX_PIECES
      ? picture
      : { ...picture, parts };
  }
  const need = boxOfOutline(plain, pen);
  const whole = within(need, state.clip, 0.1);
  const less =
    whole || (fills && strokes)
      ? null
      : shortened(plain, state, pen, state.clip);
  if (!whole && !less) return picture;
  const shown = less ? boxOfOutline(less.outline, less.width / 2) : need;
  if (!state.clipShapes.every((c) => containsRect(c, shown))) return picture;
  const outline = less ? less.outline : plain;
  const line = less ? less.width : width;
  const ink: Ink = {
    ...picture,
    outline,
    pen: strokes ? line / 2 : 0,
    box: shown,
    parts: partsOf(outline, strokes ? line / 2 : 0, fills),
  };
  const evenPen =
    Math.abs(sx - sy) <= 0.01 * sx &&
    Math.abs(ctm[0]! * ctm[2]! + ctm[1]! * ctm[3]!) <= 0.01 * sx * sy;
  // Ends that only meet leave a notch in a thick frame's corner.
  const notch =
    all[0]!.meets && !paint.closes && width > 2 && state.cap !== "square";
  if (
    !state.normalBlend ||
    (fills && (state.fill === null || state.fillAlpha < MIN_ALPHA)) ||
    (strokes &&
      (state.stroke === null ||
        state.strokeAlpha < MIN_ALPHA ||
        !evenPen ||
        notch ||
        state.dash.some((d) => d > 0)))
  )
    return ink;
  return inkOfShape({
    ...outline,
    fill: fills ? { color: state.fill!, alpha: state.fillAlpha } : null,
    stroke: strokes
      ? {
          color: state.stroke!,
          alpha: state.strokeAlpha,
          width: line,
          cap: less ? "flat" : state.cap,
          join: state.join,
          miterLimit: state.miterLimit,
        }
      : null,
  });
}
