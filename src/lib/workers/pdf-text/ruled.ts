/**
 * What a page draws that could be a table: its level and upright lines, and
 * everything else that is neither a picture nor text. All of it is in
 * poppler's `-bbox-layout` frame, as the words are (2026-12-27).
 */

/** x0, y0, x1, y1: points from the top left. */
export type DrawnBox = readonly [number, number, number, number];

/** A stroke, or a filled rectangle as thin as one, as a reader sees it. */
export interface DrawnLine {
  box: DrawnBox;
  /** How thick it is drawn, points. */
  width: number;
  /** RRGGBB, as it looks on white: a 20% black line is CCCCCC. */
  color: string;
  /** Its place in the order of painting. */
  op: number;
}

/** Drawing that is no such line: a fill, a curve, a slanted stroke. */
export interface DrawnMark {
  box: DrawnBox;
  op: number;
  /** A rectangle in one solid colour: nothing under it is seen. */
  solid?: true;
}

export interface PageRules {
  lines: readonly DrawnLine[];
  marks: readonly DrawnMark[];
}
