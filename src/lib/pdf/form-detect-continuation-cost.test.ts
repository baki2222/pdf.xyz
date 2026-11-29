/**
 * The continuation lines' cost (`continuationLines`: a multi-line
 * "Address:" field's line under its labelled line inherits its label): a
 * same-run size ratio, never a wall-clock bound, in a file of its own as
 * S4's, S5's, S6's and the checkbox grids' are.
 *
 * WHAT IS TIMED. N "Address:" fields down one column, each a labelled
 * line and one continuation line under it from the margin. Every
 * continuation asks both of its searches: is there text between it and
 * the labelled line, and does it have a label of its own on its row. Each
 * read the whole page once per continuation line, the shape #401 removed
 * from the checkbox grids (review of #401, backlog item 24).
 */
import { describe, expect, it } from "vitest";
import { expectRatioBelow } from "@/tests/time-bound";
import {
  classifyPage,
  type CardPage,
  type CardSeg,
  type CardText,
} from "./form-detect";

const txt = (str: string, x: number, y: number, width: number): CardText => ({
  str,
  x,
  y,
  width,
  size: 10,
  upright: true,
});

const hseg = (x0: number, x1: number, y: number): CardSeg => ({
  x0,
  y0: y,
  x1,
  y1: y,
  width: 1,
  stroked: true,
  filled: false,
  lum: 0,
});

/**
 * The time-boxed convention of form-detect-boxes-cost.test.ts (copied, not
 * imported): each function runs again and again for SAMPLE_MS per sample,
 * the samples INTERLEAVED, 3 of them, after one untimed warm-up of the
 * first; each side keeps its best time per call.
 */
const SAMPLE_MS = 100;

interface Timed<T> {
  ms: number;
  calls: number;
  got: T;
}

function interleavedBest<T>(fns: readonly (() => T)[], reps = 3): Timed<T>[] {
  fns[0]!();
  const out = fns.map(() => ({ ms: Infinity, calls: 0, got: undefined as T }));
  for (let k = 0; k < reps; k++)
    fns.forEach((fn, i) => {
      const side = out[i]!;
      let calls = 0;
      let ms = 0;
      const t0 = performance.now();
      do {
        side.got = fn();
        calls++;
        ms = performance.now() - t0;
      } while (ms < SAMPLE_MS);
      if (ms / calls < side.ms) {
        side.ms = ms / calls;
        side.calls = calls;
      }
    });
  return out;
}

/** SMALL against SMALL x K fields: linear reads about K. */
const SMALL = 100;
const K = 256;

/** The proposals a page returns at most (the rest are counted as capped). */
const PAGE_CAP = 60;

/** Lines per field: the labelled one and its continuation. */
const PER_FIELD = 2;

/**
 * n "Address:" fields, 60 pt apart: the label (72..116), its line
 * (120..400) on the label's baseline, and a continuation (72..400) 24 pt
 * under it, inside DETECT.CONTINUATION_BELOW (28).
 */
function fields(n: number): CardPage {
  const segs: CardSeg[] = [];
  const text: CardText[] = [];
  for (let i = 0; i < n; i++) {
    const y = 100 + 60 * i + 24;
    text.push(txt("Address:", 72, y, 44));
    segs.push(hseg(120, 400, y));
    segs.push(hseg(72, 400, y - 24));
  }
  return {
    page: 1,
    width: 612,
    height: 200 + 60 * n,
    segs,
    rects: [],
    text,
    widgets: [],
    imageCover: 0,
  };
}

describe("cost of continuation lines stays linear in the page's fields", () => {
  it("health: two fields give four Address lines, the continuations included", () => {
    const result = classifyPage(fields(2));
    expect(result.proposals.map((p) => p.label)).toEqual([
      "Address",
      "Address",
      "Address",
      "Address",
    ]);
  });

  it("256x the fields cost under CONTINUATION_BOUND x the time (same run, interleaved, time-boxed)", () => {
    const small = fields(SMALL);
    const large = fields(SMALL * K);
    const [a, b] = interleavedBest([
      () => classifyPage(small),
      () => classifyPage(large),
    ]);
    for (const [result, n] of [
      [a!.got, SMALL],
      [b!.got, SMALL * K],
    ] as const) {
      expect(result.proposals).toHaveLength(PAGE_CAP);
      expect(result.counts.capped).toBe(PER_FIELD * n - PAGE_CAP);
      for (const p of result.proposals) expect(p.label).toBe("Address");
      expect(result.excluded).toEqual([]);
    }
    expectRatioBelow("continuation lines", b!.ms, a!.ms, CONTINUATION_BOUND, {
      mode: "measure",
      detail: `${b!.calls} / ${a!.calls} calls`,
    });
  }, 180_000);
});

/**
 * The bound, measured 2026-11-29 (Windows 11, Node 24) on 100 against
 * 25,600 fields (256x): 2x over the worst reading of the fixed code, and at
 * least 1.5x under the lowest reading of each mutant it sees. Fixed and
 * mutant runs alternated. Each mutant puts ONE whole-page read back:
 *
 *  - Fixed (both searches read a baseline band): 316, 310, 303, 309. The
 *    worst is 316, so the bound is at least 632.
 *  - Mutant O, the own-row search reading `p.text`: 1790, 1841, 1865,
 *    1855, red 4 of 4. Lowest / 1.5 = 1193.
 *  - Mutant B, the text-between search reading `p.text`: 4787, red.
 *  - main ca0e5b08's file, with both reads: 6171, red.
 *  The window is 632 to 1193, so CONTINUATION_BOUND is 800.
 *  - At 64x, mutant O did not separate from the fixed code (150-154
 *    against 74-79, where mutant B read 320-334 and main 429-440), which
 *    is why K is 256.
 *
 * MEASURE MODE: #390 holds a new bound to a CI calibration that does not
 * exist yet, so this one records and does not fail. It is listed in
 * src/tests/wall-clock-pending.ts and names NO witness: the health checks
 * above say what the page returns, and the labels are identical with the
 * whole-page reads or without them.
 */
const CONTINUATION_BOUND = 800;
