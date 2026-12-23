/**
 * The page geometry that the Create Forms field finder (`./form-detect-paths`)
 * and PDF to HTML's pictures (`./reflow-pictures`) both read an operator list
 * with. In a file of its own: while the pictures took it from the finder, the
 * finder's walker became a chunk that both tools had to fetch.
 */
export type Matrix = [number, number, number, number, number, number];

/** Edges within this many points of level or plumb count as axis-aligned. */
export const AXIS_EPS = 0.01;

/** `m` then `ctm`: pdf.js's `Util.transform(ctm, m)`, the PDF `cm` rule. */
export function concat(ctm: readonly number[], m: readonly number[]): Matrix {
  return [
    ctm[0]! * m[0]! + ctm[2]! * m[1]!,
    ctm[1]! * m[0]! + ctm[3]! * m[1]!,
    ctm[0]! * m[2]! + ctm[2]! * m[3]!,
    ctm[1]! * m[2]! + ctm[3]! * m[3]!,
    ctm[0]! * m[4]! + ctm[2]! * m[5]! + ctm[4]!,
    ctm[1]! * m[4]! + ctm[3]! * m[5]! + ctm[5]!,
  ];
}
