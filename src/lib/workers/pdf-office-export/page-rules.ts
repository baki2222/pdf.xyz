/**
 * The lines a page draws, for PDF to Word's tables (2026-12-27): strokes, the
 * edges of stroked rectangles, and filled rectangles as thin as a line, which
 * is how Word, Excel and browsers print a border.
 *
 * Two readers each know half of it. `@/lib/pdf/form-detect-paths` knows where
 * the page's paths are; `./page-scan` knows which of them show (layers, clips)
 * and in what paint. They read the same operators, so an operator's place in
 * the list joins the two. A line too faint to see on white paper is no line,
 * but on a page with words like that it is one where it is drawn on a colour:
 * a table with a dark heading often has white lines (since later that day).
 *
 * Comments and form fields a reader's program draws over the page are not the
 * page's own drawing, and are left out.
 */
import {
  scanPaths,
  colourLum,
  type OpsLike,
  type Rect,
} from "@/lib/pdf/form-detect-paths";
import { mixed } from "../pdf-text/cell-fills";
import type {
  DrawnBox,
  DrawnLine,
  DrawnMark,
  PageRules,
} from "../pdf-text/ruled";
import { rulesOfGrids } from "../pdf-text/ruled";
import { mapBox } from "./media-frame";
import type { PageGrounds } from "./page-grounds";
import { contrast } from "./paper";

/** What a path is painted in, its groups' transparency included. */
export interface PathPaint {
  /**
   * It is not simply laid over what is there: it is mixed with it in some
   * other way (a blend mode), or cut to a shape that is no rectangle.
   */
  odd?: true;
  /** RRGGBB; null for a gradient or a pattern. */
  fill: string | null;
  fillAlpha: number;
  stroke: string | null;
  strokeAlpha: number;
}

/** A filled rectangle at most this thick is a line, points. */
const MAX_LINE_WIDTH = 4;
/** A stroke is level or upright when its ends differ by less, points. */
const STRAIGHT = 0.5;
/** A table takes three lines each way (`../pdf-text/ruled`). */
const MIN_LINES_EACH_WAY = 3;
/**
 * A line this light cannot be seen on white paper. The palest border web pages
 * are given, F3F4F6, is just under it; form fields' own limit was over it.
 */
const UNSEEN_LUM = 0.965;
/** What a pale line is drawn on is looked at this far beside it, points. */
const BESIDE_LINE = 0.75;
/** ... this far from its ends, and at places in between, so many parts. */
const NEAR_END = 4;
const LINE_PLACES = 8;
/** A white line between two rows of the palest tint has this much contrast. */
const LINE_CONTRAST = 1.03;
/** The colour of a line drawn in a gradient or a pattern. */
const UNKNOWN_COLOR = "000000";

/** An element of the page reader's, as much of it as is asked for here. */
interface PageElement {
  kind: "image" | "text" | "vector";
  op: number;
  box: DrawnBox;
  paint?: PathPaint;
  masked?: true;
  inMask?: true;
}

/**
 * The page's lines and its other drawing, or undefined when it has too few
 * lines for a table or more paths than are read. `base` maps the PDF's own
 * points to the page as shown, `frame` that to poppler's, and `page` is the
 * page as shown: of what is drawn past its edge nobody sees anything.
 * `grounds` is what is painted behind each place of it.
 */
export function pageRules(
  ol: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> },
  OPS: unknown,
  elements: readonly PageElement[],
  base: readonly number[],
  frame: readonly number[] | undefined,
  page: DrawnBox,
  grounds?: PageGrounds,
): PageRules | undefined {
  const {
    constructPath: path,
    stroke,
    closeStroke,
  } = OPS as Record<string, number>;
  const painted = new Map<number, PageElement>();
  const others: PageElement[] = [];
  const pictures: PageElement[] = [];
  for (const el of elements) {
    if (el.kind === "image" && !el.inMask) pictures.push(el);
    if (el.kind !== "vector") continue;
    if (ol.fnArray[el.op] !== path) others.push(el);
    else if (el.paint) painted.set(el.op, el);
  }
  if (painted.size === 0) return undefined;
  const { segs, rects, curves, capped } = scanPaths(
    ol.fnArray,
    ol.argsArray,
    OPS as OpsLike,
    {},
    true,
  );
  if (capped) return undefined;

  const scale = Math.hypot(base[0]!, base[1]!);
  const lines: DrawnLine[] = [];
  const marks: DrawnMark[] = [];
  const place = (x0: number, y0: number, x1: number, y1: number) =>
    mapBox(frame, mapBox(base, [x0, y0, x1, y1]));
  const shown = mapBox(frame, page);
  /** Is a line of this colour told from what is behind it, somewhere? */
  const isOnColour = (
    own: DrawnBox,
    width: number,
    seen: string,
    op: number,
  ) => {
    if (!grounds?.hasUnseenWords) return false;
    const [x0, y0, x1, y1] = mapBox(base, own);
    const level = x1 - x0 > y1 - y0;
    const [from, to] = level ? [x0, x1] : [y0, y1];
    const across = level ? (y0 + y1) / 2 : (x0 + x1) / 2;
    const beside = (width * scale) / 2 + BESIDE_LINE;
    // A dark heading is a small part of a line down a long table.
    const end = Math.min(NEAR_END, (to - from) / 2);
    const places = [from + end, to - end];
    for (let k = 1; k < LINE_PLACES; k++)
      places.push(from + (k / LINE_PLACES) * (to - from));
    return places.some((at) =>
      [across - beside, across + beside].some((by) => {
        const { color } = level
          ? grounds.at(at, by, op)
          : grounds.at(by, at, op);
        return color !== null && contrast(seen, color) >= LINE_CONTRAST;
      }),
    );
  };
  const line = (
    own: DrawnBox,
    width: number,
    color: string | null,
    alpha: number,
    op: number,
  ) => {
    const seen = mixed(color ?? UNKNOWN_COLOR, alpha, "FFFFFF");
    const pale = colourLum([seen]) >= UNSEEN_LUM;
    if (pale && !isOnColour(own, width, seen, op)) return;
    const whole = place(...own);
    const box = [
      Math.max(whole[0], shown[0]),
      Math.max(whole[1], shown[1]),
      Math.min(whole[2], shown[2]),
      Math.min(whole[3], shown[3]),
    ] as const;
    if (box[0] > box[2] || box[1] > box[3]) return;
    lines.push({
      box,
      width: width * scale,
      color: seen,
      op,
      ...(pale ? { pale } : {}),
    });
  };
  /** Strokes cover nothing of what is inside them. */
  const outline = (op: number) => {
    const how = (ol.argsArray[op] as unknown[] | undefined)?.[0];
    return how === stroke || how === closeStroke
      ? { outline: true as const }
      : {};
  };
  /** Operators with ink that is neither a line nor a rectangle. */
  const crooked = new Set<number>();

  for (const s of segs) {
    const paint = painted.get(s.op!)?.paint;
    if (!paint) continue;
    const straight =
      Math.abs(s.x0 - s.x1) < STRAIGHT || Math.abs(s.y0 - s.y1) < STRAIGHT;
    if (!s.stroked || !straight) crooked.add(s.op!);
    else
      line(
        [
          Math.min(s.x0, s.x1),
          Math.min(s.y0, s.y1),
          Math.max(s.x0, s.x1),
          Math.max(s.y0, s.y1),
        ],
        s.width,
        paint.stroke,
        paint.strokeAlpha,
        s.op!,
      );
  }
  /**
   * A browser draws a cell's border as one shape, a rectangle with another
   * one cut out of it. (Two that lie in each other and are both filled would
   * look like the outer one alone, and nothing is drawn so.)
   */
  const isHoleIn = (a: Rect | undefined, b: Rect | undefined) =>
    a !== undefined &&
    b !== undefined &&
    a.op === b.op &&
    a.filled &&
    a.x0 >= b.x0 &&
    a.y0 >= b.y0 &&
    a.x1 <= b.x1 &&
    a.y1 <= b.y1 &&
    (a.x1 - a.x0) * (a.y1 - a.y0) < (b.x1 - b.x0) * (b.y1 - b.y0);
  for (const [k, r] of rects.entries()) {
    const el = painted.get(r.op!);
    const paint = el?.paint;
    if (!el || !paint) continue;
    const { x0, y0, x1, y1 } = r;
    const thin = Math.min(x1 - x0, y1 - y0);
    if (thin * scale <= MAX_LINE_WIDTH) {
      const width = Math.max(thin, r.stroked ? r.width : 0);
      const [color, alpha] = r.filled
        ? [paint.fill, paint.fillAlpha]
        : [paint.stroke, paint.strokeAlpha];
      line([x0, y0, x1, y1], width, color, alpha, r.op!);
      continue;
    }
    if (r.filled && paint.fillAlpha > 0) {
      const beside = [rects[k - 1], rects[k + 1]];
      if (beside.some((o) => isHoleIn(r, o))) continue;
      const hole = beside.find((o) => isHoleIn(o, r));
      const plain = paint.fill !== null && !paint.odd && !el.masked;
      marks.push({
        box: place(x0, y0, x1, y1),
        op: r.op!,
        ...(plain ? { color: paint.fill! } : {}),
        ...(plain && paint.fillAlpha < 1 ? { alpha: paint.fillAlpha } : {}),
        ...(hole ? { hole: place(hole.x0, hole.y0, hole.x1, hole.y1) } : {}),
      });
    }
    if (!r.stroked) continue;
    for (const edge of [
      [x0, y0, x1, y0],
      [x0, y1, x1, y1],
      [x0, y0, x0, y1],
      [x1, y0, x1, y1],
    ] as const)
      line(edge, r.width, paint.stroke, paint.strokeAlpha, r.op!);
  }
  const level = lines.filter(
    ({ box }) => box[2] - box[0] > box[3] - box[1],
  ).length;
  if (Math.min(level, lines.length - level) < MIN_LINES_EACH_WAY)
    return undefined;

  for (const c of curves)
    if (painted.has(c.op!))
      marks.push({
        box: place(c.x0, c.y0, c.x1, c.y1),
        op: c.op!,
        ...outline(c.op!),
      });
  // Their boxes are on the page as shown already.
  for (const op of crooked) others.push(painted.get(op)!);
  for (const el of others)
    marks.push({ box: mapBox(frame, el.box), op: el.op, ...outline(el.op) });
  for (const el of pictures)
    marks.push({ box: mapBox(frame, el.box), op: el.op, picture: true });
  return rulesOfGrids({ lines, marks, page: shown });
}
