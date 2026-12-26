/**
 * The lines a page draws, for PDF to Word's tables (2026-12-27): strokes, the
 * edges of stroked rectangles, and filled rectangles as thin as a line, which
 * is how Word, Excel and browsers print a border.
 *
 * Two readers each know half of it. `@/lib/pdf/form-detect-paths` knows where
 * the page's paths are; `./page-scan` knows which of them show (layers, clips)
 * and in what paint. They read the same operators, so an operator's place in
 * the list joins the two. A line too faint to see on white paper is no line.
 *
 * Comments and form fields a reader's program draws over the page are not the
 * page's own drawing, and are left out.
 */
import {
  NEAR_WHITE_LUM,
  scanPaths,
  colourLum,
  type OpsLike,
} from "@/lib/pdf/form-detect-paths";
import type {
  DrawnBox,
  DrawnLine,
  DrawnMark,
  PageRules,
} from "../pdf-text/ruled";
import { mapBox } from "./media-frame";

/** What a path is painted in, its groups' transparency included. */
export interface PathPaint {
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
/** The colour of a line drawn in a gradient or a pattern. */
const UNKNOWN_COLOR = "000000";

/** `color` at `alpha` on white paper. */
function onWhite(color: string, alpha: number): string {
  if (alpha >= 1) return color.toUpperCase();
  return [0, 2, 4]
    .map((i) => {
      const level = parseInt(color.slice(i, i + 2), 16);
      return Math.round(255 + (level - 255) * Math.max(0, alpha))
        .toString(16)
        .padStart(2, "0");
    })
    .join("")
    .toUpperCase();
}

/** An element of the page reader's, as much of it as is asked for here. */
interface PageElement {
  kind: "image" | "text" | "vector";
  op: number;
  box: DrawnBox;
  paint?: PathPaint;
  masked?: true;
}

/**
 * The page's lines and its other drawing, or undefined when it has too few
 * lines for a table or more paths than are read. `base` maps the PDF's own
 * points to the page as shown, `frame` that to poppler's.
 */
export function pageRules(
  ol: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> },
  OPS: unknown,
  elements: readonly PageElement[],
  base: readonly number[],
  frame: readonly number[] | undefined,
): PageRules | undefined {
  const path = (OPS as { constructPath: number }).constructPath;
  const painted = new Map<number, PageElement>();
  const others: PageElement[] = [];
  for (const el of elements) {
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
  const line = (
    box: DrawnBox,
    width: number,
    color: string | null,
    alpha: number,
    op: number,
  ) => {
    const seen = onWhite(color ?? UNKNOWN_COLOR, alpha);
    if (colourLum([seen]) >= NEAR_WHITE_LUM) return;
    lines.push({ box, width: width * scale, color: seen, op });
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
        place(s.x0, s.y0, s.x1, s.y1),
        s.width,
        paint.stroke,
        paint.strokeAlpha,
        s.op!,
      );
  }
  for (const r of rects) {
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
      line(place(x0, y0, x1, y1), width, color, alpha, r.op!);
      continue;
    }
    if (r.filled && paint.fillAlpha > 0) {
      const solid = paint.fill !== null && paint.fillAlpha >= 1 && !el.masked;
      marks.push({
        box: place(x0, y0, x1, y1),
        op: r.op!,
        ...(solid ? { solid } : {}),
      });
    }
    if (!r.stroked) continue;
    for (const edge of [
      place(x0, y0, x1, y0),
      place(x0, y1, x1, y1),
      place(x0, y0, x0, y1),
      place(x1, y0, x1, y1),
    ])
      line(edge, r.width, paint.stroke, paint.strokeAlpha, r.op!);
  }
  const level = lines.filter(
    ({ box }) => box[2] - box[0] > box[3] - box[1],
  ).length;
  if (Math.min(level, lines.length - level) < MIN_LINES_EACH_WAY)
    return undefined;

  for (const c of curves)
    if (painted.has(c.op!))
      marks.push({ box: place(c.x0, c.y0, c.x1, c.y1), op: c.op! });
  // Their boxes are on the page as shown already.
  for (const op of crooked) others.push(painted.get(op)!);
  for (const el of others)
    marks.push({ box: mapBox(frame, el.box), op: el.op });
  return { lines, marks };
}
