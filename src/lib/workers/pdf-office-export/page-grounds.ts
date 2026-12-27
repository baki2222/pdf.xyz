/**
 * What a page's words stand on, for PDF to Word (2026-12-27): the colour that
 * is painted behind them when they are painted.
 *
 * Asked only of a page with words that could not be seen on white
 * (`./paper`), so every other page costs nothing and reads as it did. Each
 * run of such a page is looked at in places along its middle
 * ({@link SAMPLE_PT}), and in each of them everything painted before it is
 * laid over white paper, in order. A path is asked by its own outline, so a
 * pill, a circle and a slanted band answer as they look.
 *
 * No one colour can be said of a picture, a gradient, a stencil, a blend and
 * what is painted through a mask: there the answer is null, until something
 * solid covers them. So it is past the page's {@link GROUND_WORK}: a word
 * without a known ground is written in a colour that can be read.
 */
import { mixed } from "../pdf-text/cell-fills";
import { isUnseen, PAPER } from "./paper";
import { flattenPath, insideShape, type ClipShape } from "./picture-pixels";
import type { ScannedTextLine } from "./page-scan";

type Box = readonly [number, number, number, number];

/** A filled path, as the page reader met it. */
export interface FilledPath {
  /** pdf.js's path data, and the matrix it is under. */
  data: ArrayLike<number>;
  ctm: readonly number[];
  evenOdd: boolean;
  /** RRGGBB; null for a gradient, a pattern or a blend. */
  color: string | null;
  alpha: number;
  /** What cuts it, besides its box. */
  clips: () => readonly ClipShape[];
}

/** One thing painted, in the order of painting. */
export interface GroundElement {
  kind: "image" | "text" | "vector";
  op: number;
  box: Box;
  filled?: FilledPath;
  /** A path that is only stroked: it lies behind no word. */
  strokedOnly?: true;
  masked?: true;
  inMask?: true;
  line?: ScannedTextLine;
  /** The glyphs of its line: where each starts along it, and its operator. */
  glyphOps?: readonly { from: number; op: number }[];
}

/** What stands behind a run at one place, in the page's points. */
export interface GroundSample {
  x: number;
  y: number;
  /** RRGGBB; null when it is no one colour. */
  color: string | null;
  /** It goes on beside the words, as a band across the page does. */
  wide?: true;
}

/** Points from one place looked at to the next, and how many a run has. */
export const SAMPLE_PT = 3;
const MAX_SAMPLES = 200;
/** A ground this much of the page wide is a band, and not a label's own. */
export const BAND_SHARE = 0.4;
/**
 * A ground over this much of the page is the page's own colour. A Word page
 * is white, so what stands on it is written as on white paper: a slide in
 * white on navy is black on white, not a page of navy stripes.
 */
export const PAGE_SHARE = 0.85;
/** One for every shape and place looked at, and for every side of a path. */
export const GROUND_WORK = 20_000_000;
/** A path of more numbers than this is a drawing: its colour is not known. */
const MAX_PATH_NUMBERS = 20_000;

/** What is seen at a place: its colour, and the last solid thing's box. */
interface Seen {
  color: string | null;
  box: Box | null;
}

export interface PageGrounds {
  /** What is seen at a place just before operator `op` paints. */
  at(x: number, y: number, op: number): Seen;
  /** The page has words that cannot be seen on white. */
  hasUnseenWords: boolean;
}

interface Paint {
  op: number;
  box: Box;
  /** Null: not known. */
  color: string | null;
  alpha: number;
  covers: (x: number, y: number) => boolean;
}

const isShown = (r: ScannedTextLine["runs"][number]) =>
  !r.invisible && r.text.trim() !== "";
/** Drawn in a colour nobody would see on white. */
const isLost = (r: ScannedTextLine["runs"][number]) =>
  isShown(r) && r.color !== null && isUnseen(r.color);

export function pageGrounds(elements: readonly GroundElement[]): PageGrounds {
  const hasUnseenWords = elements.some((el) => el.line?.runs.some(isLost));
  let work = GROUND_WORK;
  const paints: Paint[] = [];
  if (hasUnseenWords)
    for (const el of elements) {
      if (el.kind === "text" || el.inMask || el.strokedOnly) continue;
      const { filled, box, op } = el;
      const [x0, y0, x1, y1] = box;
      const inBox = (x: number, y: number) =>
        x >= x0 && x <= x1 && y >= y0 && y <= y1;
      if (!filled || filled.data.length > MAX_PATH_NUMBERS) {
        paints.push({ op, box, color: null, alpha: 1, covers: inBox });
        continue;
      }
      let shapes: readonly ClipShape[] | null = null;
      let sides = 0;
      paints.push({
        op,
        box,
        color: el.masked ? null : filled.color,
        alpha: filled.alpha,
        covers: (x, y) => {
          if (!inBox(x, y)) return false;
          if (!shapes) {
            const { data, ctm, evenOdd } = filled;
            shapes = [{ polys: flattenPath(data, ctm), evenOdd }];
            shapes = [...shapes, ...filled.clips()];
            for (const s of shapes)
              for (const p of s.polys) sides += p.length >> 1;
          }
          work -= sides;
          return shapes.every((s) => insideShape(s, x, y));
        },
      });
    }
  const at = (x: number, y: number, op: number): Seen => {
    // From the top down, to the first thing nothing is seen through.
    const over: Paint[] = [];
    let under: Seen = { color: PAPER, box: null };
    let lo = 0;
    for (let hi = paints.length; lo < hi;) {
      const mid = (lo + hi) >> 1;
      if (paints[mid]!.op < op) lo = mid + 1;
      else hi = mid;
    }
    for (let k = lo - 1; k >= 0; k--) {
      work -= 1;
      if (work < 0) return { color: null, box: null };
      const paint = paints[k]!;
      if (paint.alpha <= 0 || !paint.covers(x, y)) continue;
      if (paint.color === null || paint.alpha >= 1) {
        under = { color: paint.color, box: paint.box };
        break;
      }
      over.push(paint);
    }
    for (const paint of over.reverse())
      under = {
        color:
          under.color === null
            ? null
            : mixed(paint.color!, paint.alpha, under.color),
        box: paint.box,
      };
    return under;
  };
  return { at, hasUnseenWords };
}

const areaOf = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);

/** Give every run of the page's words what it stands on (`ScannedRun.on`). */
export function setGrounds(
  elements: readonly GroundElement[],
  grounds: PageGrounds,
  page: Box,
): void {
  if (!grounds.hasUnseenWords) return;
  for (const { line, glyphOps } of elements) {
    if (!line || !glyphOps) continue;
    const turn = (line.rotation * Math.PI) / 180;
    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
    const cx = line.x + line.width / 2;
    const cy = line.y + line.height / 2;
    let glyph = 0;
    for (const run of line.runs) {
      const { offset = 0, extent = 0 } = run;
      if (!isShown(run)) continue;
      const n = Math.min(
        MAX_SAMPLES,
        Math.max(1, Math.ceil(extent / SAMPLE_PT) || 1),
      );
      run.on = Array.from({ length: n }, (_, k): GroundSample => {
        const along = offset + ((k + 0.5) / n) * extent;
        while (glyphOps[glyph + 1] && glyphOps[glyph + 1]!.from <= along)
          glyph += 1;
        const u = along - line.width / 2;
        const [x, y] = [cx + u * cos, cy + u * sin];
        const seen = grounds.at(x, y, glyphOps[glyph]!.op);
        const { box } = seen;
        const color =
          box && areaOf(box) >= PAGE_SHARE * areaOf(page) ? PAPER : seen.color;
        const wide =
          box !== null && box[2] - box[0] >= BAND_SHARE * (page[2] - page[0]);
        return { x, y, color, ...(wide ? { wide: true as const } : {}) };
      });
    }
  }
}
