/** Where a drawing lands on its page. Points throughout; no I/O. */
import {
  DEFAULT_DENSITY,
  PAPER_MARGIN_POINTS,
  PAPER_POINTS,
  type SvgToPdfOptions,
} from "@/lib/jobs/svg-to-pdf-options";

/** The longest side of a page most PDF readers open (200 inches). */
export const MAX_PAGE_POINTS = 14_400;
export const POINTS_PER_PX = 0.75;

/**
 * Chromium rounds a sheet to a quarter of a point and a page may not be cut
 * short by that, so it prints on a little more than the page and `./join`
 * trims it to the exact size.
 */
export const SPARE_POINTS = 4;

export interface DrawingLayout {
  page: { width: number; height: number };
  /** The drawing on it, from the top left. */
  box: { x: number; y: number; width: number; height: number };
  /** Its scale, when it had to be made smaller than was asked for. */
  shrunkTo?: number;
}

/**
 * `width` and `height` are the drawing's own size in CSS px, above 0.
 * `pixels`: the file gives them in px, so `options.density` says how long one is.
 */
export function layOut(
  width: number,
  height: number,
  options: SvgToPdfOptions,
  pixels = false,
): DrawingLayout {
  const point =
    POINTS_PER_PX *
    (pixels ? Number(DEFAULT_DENSITY) / Number(options.density) : 1);
  const w = width * point;
  const h = height * point;
  if (options.page === "drawing") {
    const scale = Math.min(1, MAX_PAGE_POINTS / Math.max(w, h));
    const page = { width: w * scale, height: h * scale };
    return {
      page,
      box: { x: 0, y: 0, ...page },
      ...(scale < 1 ? { shrunkTo: scale } : {}),
    };
  }
  const [short, long] = PAPER_POINTS[options.page];
  const sideways =
    options.turn === "landscape" || (options.turn === "auto" && w > h);
  const page = sideways
    ? { width: long, height: short }
    : { width: short, height: long };
  const room = Math.min(
    (page.width - 2 * PAPER_MARGIN_POINTS) / w,
    (page.height - 2 * PAPER_MARGIN_POINTS) / h,
  );
  const scale = options.fit === "own" ? Math.min(1, room) : room;
  const box = { width: w * scale, height: h * scale };
  return {
    page,
    box: {
      x: (page.width - box.width) / 2,
      y: (page.height - box.height) / 2,
      ...box,
    },
    ...(options.fit === "own" && scale < 1 ? { shrunkTo: scale } : {}),
  };
}
