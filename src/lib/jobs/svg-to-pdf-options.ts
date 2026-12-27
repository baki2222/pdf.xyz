/**
 * SVG to PDF's choices, in the words the panel uses, and the parser the job
 * route and the worker run. Import-light on purpose: the panel imports it.
 */
import { apiError, type ParseResult } from "./responses";

export { SVG_TO_PDF_TOOL } from "@/lib/workers/svg-to-pdf/tools";

/** One job, one PDF: at most this many drawings (`JOB_LIMITS.maxInputFiles`). */
export const MAX_DRAWINGS = 20;

export const DRAWING_PAGES = ["drawing", "a4", "letter", "a3"] as const;
export type DrawingPage = (typeof DRAWING_PAGES)[number];
export const DRAWING_PAGE_LABEL: Readonly<Record<DrawingPage, string>> = {
  drawing: "Same as the drawing",
  a4: "A4",
  letter: "Letter",
  a3: "A3",
};
/** Upright, in points. */
export const PAPER_POINTS: Readonly<
  Record<Exclude<DrawingPage, "drawing">, readonly [number, number]>
> = {
  a4: [595.276, 841.89],
  letter: [612, 792],
  a3: [841.89, 1190.551],
};
/** The empty edge on A4, Letter and A3: 10 mm. */
export const PAPER_MARGIN_POINTS = (10 / 25.4) * 72;

export const DRAWING_TURNS = ["auto", "portrait", "landscape"] as const;
export type DrawingTurn = (typeof DRAWING_TURNS)[number];
export const DRAWING_TURN_LABEL: Readonly<Record<DrawingTurn, string>> = {
  auto: "By the drawing",
  portrait: "Upright",
  landscape: "Sideways",
};

export const DRAWING_FITS = ["fit", "own"] as const;
export type DrawingFit = (typeof DRAWING_FITS)[number];
export const DRAWING_FIT_LABEL: Readonly<Record<DrawingFit, string>> = {
  fit: "Fill the page",
  own: "Its own size, in the middle",
};

/** What the job route says when no running worker prints drawings. */
export const DRAWINGS_NOT_RUNNING_MESSAGE =
  "Our server can't turn SVG files into a PDF right now. Nothing was processed.";

export interface SvgToPdfOptions {
  page: DrawingPage;
  turn: DrawingTurn;
  fit: DrawingFit;
}
export const DEFAULT_SVG_TO_PDF_OPTIONS: SvgToPdfOptions = {
  page: "drawing",
  turn: "auto",
  fit: "fit",
};

export function parseSvgToPdfOptions(
  options: Record<string, unknown>,
): ParseResult<SvgToPdfOptions> {
  const chosen = {
    page: options.page ?? DEFAULT_SVG_TO_PDF_OPTIONS.page,
    turn: options.turn ?? DEFAULT_SVG_TO_PDF_OPTIONS.turn,
    fit: options.fit ?? DEFAULT_SVG_TO_PDF_OPTIONS.fit,
  };
  const known: Record<keyof SvgToPdfOptions, readonly unknown[]> = {
    page: DRAWING_PAGES,
    turn: DRAWING_TURNS,
    fit: DRAWING_FITS,
  };
  for (const name of ["page", "turn", "fit"] as const)
    if (!known[name].includes(chosen[name])) {
      const field = `options.${name}`;
      const message = `\`${field}\` must be one of: ${known[name].join(", ")}.`;
      return {
        ok: false,
        error: apiError("invalid_request", message, [{ field, message }]),
      };
    }
  return { ok: true, value: chosen as SvgToPdfOptions };
}

/** Only what differs from the defaults travels. */
export function svgToPdfOptionsBag(
  options: SvgToPdfOptions,
): Record<string, unknown> {
  if (options.page === "drawing") return {};
  return {
    page: options.page,
    ...(options.turn !== "auto" ? { turn: options.turn } : {}),
    ...(options.fit !== "fit" ? { fit: options.fit } : {}),
  };
}
