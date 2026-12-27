/**
 * The numbers of one page of an SVG: matrices, boxes and path outlines, with
 * a path's place worked into its points (`./page-svg` says why).
 */
import { PageRefusedError } from "./scan";

/** `[a, b, c, d, e, f]`, as SVG's `matrix()` has them. */
export type Matrix = readonly [number, number, number, number, number, number];
/** `[x0, y0, x1, y1]`, or null for a box around nothing. */
export type Box = readonly [number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `inner` first, then `outer`. */
export const times = (o: Matrix, i: Matrix): Matrix => [
  o[0] * i[0] + o[2] * i[1],
  o[1] * i[0] + o[3] * i[1],
  o[0] * i[2] + o[2] * i[3],
  o[1] * i[2] + o[3] * i[3],
  o[0] * i[4] + o[2] * i[5] + o[4],
  o[1] * i[4] + o[3] * i[5] + o[5],
];

const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;

/** Every number of a list such as `matrix(...)` or `0 0 612 792`. */
export const numbersOf = (list: string): number[] =>
  (list.match(NUMBER) ?? []).map(Number);

/**
 * A point further away than this is put here. PDFs do have such points: a clip
 * "to everything", a band drawn from one end of the world to the other. The
 * page is drawn as it was, for what is seen of them is a straight edge.
 */
const FAR = 1e12;
function place(n: number): number {
  if (Number.isNaN(n)) throw new PageRefusedError("unreadable");
  return Math.min(FAR, Math.max(-FAR, n));
}

/** `matrix(a,b,c,d,e,f)`; absent is no change, anything else refuses. */
export function matrixOf(value: string | undefined): Matrix {
  if (value === undefined) return IDENTITY;
  const inside = /^matrix\(([-+.,\s\de]*)\)$/i.exec(value);
  const numbers = inside ? numbersOf(inside[1]!) : [];
  if (numbers.length !== 6 || !numbers.every(Number.isFinite))
    throw new PageRefusedError("unreadable");
  return numbers as unknown as Matrix;
}

/**
 * The factor a matrix makes lengths longer by, or null when it is not the same
 * in every direction: a line's width then has no one number.
 */
export function scaleOf([a, b, c, d]: Matrix): number | null {
  const x = Math.hypot(a, b);
  const y = Math.hypot(c, d);
  const near = 1e-3 * Math.max(x, y);
  return Math.abs(x - y) <= near && Math.abs(a * c + b * d) <= near * x
    ? Math.sqrt(x * y)
    : null;
}

/** The factor lengths are longer by, all directions together. */
export const sizeOf = ([a, b, c, d]: Matrix): number =>
  Math.sqrt(Math.abs(a * d - b * c));

/** Half as long again in one direction as in another, or more. */
const STRETCHED = 1.5;
/** Does a matrix make lengths much longer in one direction than in another? */
export const isStretched = ([a, b, c, d]: Matrix): boolean =>
  a * a + b * b + c * c + d * d >
  (STRETCHED + 1 / STRETCHED) * Math.abs(a * d - b * c);

/** An outline: absolute commands, and their points one after the other. */
export interface Outline {
  readonly ops: string;
  readonly points: readonly number[];
}

const POINTS: Readonly<Record<string, number>> = { M: 1, L: 1, C: 3, Z: 0 };

/** `d`, as mutool writes it: absolute M, L, H, V, C, Q and Z only. */
export function outlineOf(d: string): Outline {
  let ops = "";
  const points: number[] = [];
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  const push = (px: number, py: number) => {
    x = place(px);
    y = place(py);
    points.push(x, y);
  };
  let at = 0;
  while (at < d.length) {
    const op = d[at]!;
    if (op === " " || op === "\n") {
      at++;
      continue;
    }
    let end = at + 1;
    while (end < d.length && !/[A-DF-Zf-z]/i.test(d[end]!)) end++;
    const n = numbersOf(d.slice(at + 1, end));
    at = end;
    const each = { M: 2, L: 2, H: 1, V: 1, C: 6, Q: 4, Z: 0 }[op];
    if (
      each === undefined ||
      (each === 0 ? n.length > 0 : n.length === 0 || n.length % each !== 0) ||
      (ops === "" && op !== "M")
    )
      throw new PageRefusedError("unreadable");
    if (op === "Z") {
      ops += "Z";
      x = startX;
      y = startY;
      continue;
    }
    for (let i = 0; i < n.length; i += each) {
      if (op === "C") {
        ops += "C";
        push(n[i]!, n[i + 1]!);
        push(n[i + 2]!, n[i + 3]!);
        push(n[i + 4]!, n[i + 5]!);
      } else if (op === "Q") {
        const [cx, cy, ex, ey] = [n[i]!, n[i + 1]!, n[i + 2]!, n[i + 3]!];
        const [sx, sy] = [x, y];
        ops += "C";
        push(sx + (2 / 3) * (cx - sx), sy + (2 / 3) * (cy - sy));
        push(ex + (2 / 3) * (cx - ex), ey + (2 / 3) * (cy - ey));
        push(ex, ey);
      } else {
        // More pairs after an M are lines, as in SVG.
        ops += op === "M" && i === 0 ? "M" : "L";
        push(op === "V" ? x : n[i]!, op === "H" ? y : n[i + each - 1]!);
        if (op === "M" && i === 0) {
          startX = x;
          startY = y;
        }
      }
    }
  }
  return { ops, points };
}

export function moved({ ops, points }: Outline, m: Matrix): Outline {
  if (m === IDENTITY) return { ops, points };
  const out = new Array<number>(points.length);
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i]!;
    const y = points[i + 1]!;
    out[i] = place(m[0] * x + m[2] * y + m[4]);
    out[i + 1] = place(m[1] * x + m[3] * y + m[5]);
  }
  return { ops, points: out };
}

/** The box around a path's points: never smaller than the path. */
export function boxOf(points: readonly number[]): Box | null {
  if (points.length === 0) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    x0 = Math.min(x0, points[i]!);
    x1 = Math.max(x1, points[i]!);
    y0 = Math.min(y0, points[i + 1]!);
    y1 = Math.max(y1, points[i + 1]!);
  }
  return [x0, y0, x1, y1];
}

export const rectangle = ([x0, y0, x1, y1]: Box): Outline => ({
  ops: "MLLLZ",
  points: [x0, y0, x1, y0, x1, y1, x0, y1],
});

/** A thousandth of a point is a third of a thousandth of a millimetre. */
const PLACES = 1000;
/** Two edges nearer than this are one edge. */
export const TOUCH = 0.02;

/**
 * The box an outline IS, when it is one straight upright rectangle: the clips
 * and backgrounds a PDF is full of.
 */
export function rectangleOf({ ops, points }: Outline): Box | null {
  if (!/^MLLL?L?Z?$/.test(ops)) return null;
  const p = [...points];
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;
  if (p.length === 10) {
    if (!near(p[0]!, p[8]!) || !near(p[1]!, p[9]!)) return null;
    p.length = 8;
  }
  if (p.length !== 8) return null;
  const across =
    near(p[1]!, p[3]!) &&
    near(p[2]!, p[4]!) &&
    near(p[5]!, p[7]!) &&
    near(p[6]!, p[0]!);
  const down =
    near(p[0]!, p[2]!) &&
    near(p[3]!, p[5]!) &&
    near(p[4]!, p[6]!) &&
    near(p[7]!, p[1]!);
  return across || down ? boxOf(p) : null;
}

export function overlap(a: Box, b: Box): Box | null {
  const box: Box = [
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ];
  return box[0] > box[2] || box[1] > box[3] ? null : box;
}

/** Is `inner` inside `outer`, give or take a hair? */
export const holds = (outer: Box, inner: Box): boolean =>
  inner[0] >= outer[0] - TOUCH &&
  inner[1] >= outer[1] - TOUCH &&
  inner[2] <= outer[2] + TOUCH &&
  inner[3] <= outer[3] + TOUCH;

/** Shortest text of a number to a thousandth; `.5`, as mutool has it. */
export function short(n: number): string {
  return trim(Math.round(n * PLACES) / PLACES);
}

/** For the four factors of a matrix, which a thousandth is too coarse for. */
export function fine(n: number): string {
  return trim(Number(n.toPrecision(7)));
}

function trim(n: number): string {
  if (n === 0) return "0";
  // A number this small would come out as `1e-7`, which some readers refuse.
  const text = Math.abs(n) < 1e-6 ? n.toFixed(9) : String(n);
  return text.replace(/^(-?)0\./, "$1.");
}

/**
 * A program that adds up steps in short numbers is a thousandth of a point off
 * at this distance, and at a million times it by a whole page.
 */
const STEPS_UP_TO = 1e4;

/** `d`, each point told from the one before: about half as long. */
export function pathData({ ops, points }: Outline): string {
  if (points.some((n) => Math.abs(n) > STEPS_UP_TO))
    return farPathData({ ops, points });
  const parts: string[] = [];
  // In thousandths, so that what is rounded away never adds up.
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let i = 0;
  let last = "";
  const step = (n: number) => trim(n / PLACES);
  for (const op of ops) {
    if (op === "Z") {
      parts.push("z");
      x = startX;
      y = startY;
      last = "z";
      continue;
    }
    const at = (k: number) => Math.round(points[i + k]! * PLACES);
    if (op === "M") {
      x = at(0);
      y = at(1);
      startX = x;
      startY = y;
      parts.push(`M${step(x)} ${step(y)}`);
    } else if (op === "L") {
      const dx = at(0) - x;
      const dy = at(1) - y;
      if (dy === 0) parts.push(`h${step(dx)}`);
      else if (dx === 0) parts.push(`v${step(dy)}`);
      else parts.push(`${last === "l" ? " " : "l"}${step(dx)} ${step(dy)}`);
      last = dx === 0 || dy === 0 ? "" : "l";
      x += dx;
      y += dy;
      i += 2;
      continue;
    } else {
      const c = [0, 1, 2, 3, 4, 5].map((k) => step(at(k) - (k % 2 ? y : x)));
      parts.push((last === "c" ? " " : "c") + c.join(" "));
      x = at(4);
      y = at(5);
    }
    last = op === "C" ? "c" : "";
    i += 2 * POINTS[op]!;
  }
  return parts.join("");
}

/** The same with every point told from the page's corner. */
function farPathData({ ops, points }: Outline): string {
  let i = 0;
  return Array.from(ops, (op) => {
    const n = 2 * POINTS[op]!;
    const part = points
      .slice(i, i + n)
      .map(short)
      .join(" ");
    i += n;
    return op + part;
  }).join("");
}
