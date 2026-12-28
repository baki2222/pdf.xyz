/**
 * Evens the light on a photo of paper, for Scan to PDF's Document clean-up
 * (sweep finding pictures-2, 2026-12-28). One stretch for the whole page
 * leaves paper in a shadow grey, because its brightest paper sets white.
 *
 * Each pixel is divided by the brightness of the paper AROUND it. That is
 * read on a grid of blocks, 160 along the page:
 *
 *  1. a block's level is a high percentile, so print hardly lowers it;
 *  2. brightest then darkest neighbour ("closing") removes strokes and lines
 *     of print but leaves the edge of a hard shadow where it was;
 *  3. a dark place with lighter paper all round it is a picture or a box, not
 *     shade (the shadow of a hand or phone comes in from the page's side), so
 *     it takes the level of the paper around it and keeps its tones;
 *  4. a strongly coloured place, or one under about a third of the paper's
 *     level (a table, a black photo), is not paper: no lift.
 *
 * What it cannot tell apart, by construction: a plain grey picture that runs
 * off the page's edge looks like shade and is lightened.
 *
 * Pure: the preview and the full page run the same code at two sizes.
 */

/** Blocks along the page's long side. */
const GRID = 160;
/** Closing radius, as a share of the long side: 9 mm of an A4 page. */
const PRINT_SPAN = 1 / 32;
/** Share of the paper's level: no lift under the first, full above the second. */
const NOT_PAPER = 0.28;
const SHADE = 0.4;
/** Colour against the paper's own: full lift under the first, none above. */
const NEUTRAL = 0.2;
const COLOURED = 0.35;
/** A block this near its surroundings' level holds no print to speak of. */
const PLAIN = 0.8;
/** Shade shallower than this is left to the contrast stretch alone. */
const EVEN = 0.97;

const between = (v: number, from: number, to: number) =>
  Math.max(0, Math.min(1, (v - from) / (to - from)));

/** The value `share` of the samples in `histogram` are at or below. */
function percentile(histogram: Uint32Array, count: number, share: number) {
  let v = 0;
  for (let seen = histogram[0]!; seen < count * share && v < 255;)
    seen += histogram[++v]!;
  return v;
}

/** `grid` with each cell the `pick` of its neighbours up to `r` away. */
function neighbours(
  grid: Float32Array,
  cols: number,
  rows: number,
  r: number,
  pick: (a: number, b: number) => number,
): Float32Array {
  const pass = (from: Float32Array, step: number, along: number) => {
    const out = new Float32Array(from.length);
    for (let i = 0; i < from.length; i++) {
      const at = step === 1 ? i % cols : Math.floor(i / cols);
      let v = from[i]!;
      const last = Math.min(along - 1, at + r) - at;
      for (let d = Math.max(0, at - r) - at; d <= last; d++)
        v = pick(v, from[i + d * step]!);
      out[i] = v;
    }
    return out;
  };
  return pass(pass(grid, 1, cols), cols, rows);
}

/**
 * Raise every hollow that has no way out to the grid's side to the level of
 * its rim: cells are taken from the sides inwards, darkest first.
 */
function fillHollows(
  grid: Float32Array,
  cols: number,
  rows: number,
): Float32Array {
  const out = new Float32Array(grid.length);
  const seen = new Uint8Array(grid.length);
  const queue: number[][] = Array.from({ length: 256 }, () => []);
  const add = (i: number, level: number) => {
    if (seen[i]) return;
    seen[i] = 1;
    out[i] = Math.max(level, grid[i]!);
    queue[out[i]!]!.push(i);
  };
  for (let i = 0; i < grid.length; i++) {
    const x = i % cols;
    if (x === 0 || x === cols - 1 || i < cols || i >= grid.length - cols)
      add(i, 0);
  }
  for (const [level, cells] of queue.entries())
    // `cells` grows while it is read: a cell adds neighbours at its own level.
    for (const i of cells) {
      if (i % cols > 0) add(i - 1, level);
      if (i % cols < cols - 1) add(i + 1, level);
      if (i >= cols) add(i - cols, level);
      if (i < grid.length - cols) add(i + cols, level);
    }
  return out;
}

/**
 * Lift the shade in `plane` (the luminance of `rgba`), in place. A page in
 * even light is left exactly as it was.
 */
export function evenLight(
  plane: Uint8Array,
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): void {
  const long = Math.max(width, height);
  const block = Math.max(1, Math.ceil(long / GRID));
  const cols = Math.ceil(width / block);
  const rows = Math.ceil(height / block);
  const levels = new Float32Array(cols * rows);
  const colour = new Float32Array(cols * rows * 3);
  const histogram = new Uint32Array(256);
  for (let by = 0; by < rows; by++)
    for (let bx = 0; bx < cols; bx++) {
      histogram.fill(0);
      const x1 = Math.min(width, (bx + 1) * block);
      const y1 = Math.min(height, (by + 1) * block);
      const cell = by * cols + bx;
      for (let y = by * block; y < y1; y++)
        for (let x = bx * block; x < x1; x++)
          histogram[plane[y * width + x]!]! += 1;
      const count = (x1 - bx * block) * (y1 - by * block);
      const level = percentile(histogram, count, 0.9);
      levels[cell] = level;
      // The colour of what is brightest here: the paper, not the ink on it.
      let n = 0;
      for (let y = by * block; y < y1; y++)
        for (let x = bx * block; x < x1; x++) {
          const i = y * width + x;
          if (plane[i]! < level) continue;
          n++;
          for (let c = 0; c < 3; c++) colour[cell * 3 + c]! += rgba[i * 4 + c]!;
        }
      for (let c = 0; c < 3; c++) colour[cell * 3 + c]! /= n;
    }

  const r = Math.max(1, Math.round((long / block) * PRINT_SPAN));
  const closed = fillHollows(
    neighbours(
      neighbours(levels, cols, rows, r, Math.max),
      cols,
      rows,
      r,
      Math.min,
    ),
    cols,
    rows,
  );
  histogram.fill(0);
  for (const v of closed) histogram[v]! += 1;
  const paper = percentile(histogram, closed.length, 0.95);
  if (paper === 0) return;

  // The lit paper's own colour: a warm lamp is not a coloured picture.
  const white = [0, 0, 0];
  for (let i = 0; i < closed.length; i++)
    if (closed[i]! >= paper)
      for (let c = 0; c < 3; c++) white[c]! += colour[i * 3 + c]!;

  // Two blocks wider than the shade, so its edge itself is inside the lift. A
  // table beside the page is no shade and must not widen into it.
  const dark = paper * SHADE;
  const widened = neighbours(
    closed.map((v) => (v < dark ? 255 : v)),
    cols,
    rows,
    2,
    Math.min,
  );
  let deepest = 1;
  const light = new Float32Array(cols * rows);
  for (let i = 0; i < light.length; i++) {
    // Colour over the block and its neighbours, blocks of print left out: a
    // line of coloured ink is not a coloured picture.
    const sum = [0, 0, 0];
    const [bx, by] = [i % cols, Math.floor(i / cols)];
    for (let y = Math.max(0, by - 2); y <= Math.min(rows - 1, by + 2); y++)
      for (let x = Math.max(0, bx - 2); x <= Math.min(cols - 1, bx + 2); x++) {
        const at = y * cols + x;
        if (levels[at]! < closed[at]! * PLAIN) continue;
        for (let c = 0; c < 3; c++) sum[c]! += colour[at * 3 + c]!;
      }
    const balanced = sum.map((v, c) => v / (white[c]! || 1));
    const tint = 1 - Math.min(...balanced) / (Math.max(...balanced) || 1);
    const share = Math.min(closed[i]!, widened[i]!) / paper;
    const lift =
      between(share, NOT_PAPER, SHADE) * (1 - between(tint, NEUTRAL, COLOURED));
    light[i] = 1 - Math.max(0, 1 - share) * lift;
    deepest = Math.min(deepest, light[i]!);
  }
  if (deepest > EVEN) return;

  // Between block centres the light runs in a straight line.
  const place = (at: number, last: number) => {
    const b = Math.max(0, Math.min(last, (at + 0.5) / block - 0.5));
    const low = Math.min(Math.floor(b), Math.max(0, last - 1));
    return { low, high: Math.min(last, low + 1), part: b - low };
  };
  const across = Array.from({ length: width }, (_, x) => place(x, cols - 1));
  const row = new Float32Array(cols);
  for (let y = 0; y < height; y++) {
    const v = place(y, rows - 1);
    for (let c = 0; c < cols; c++)
      row[c] =
        light[v.low * cols + c]! * (1 - v.part) +
        light[v.high * cols + c]! * v.part;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      // Never past the paper's level: the stretch after this sets white.
      if (plane[i]! >= paper) continue;
      const h = across[x]!;
      const l = row[h.low]! * (1 - h.part) + row[h.high]! * h.part;
      plane[i] = Math.min(paper, Math.round(plane[i]! / l));
    }
  }
}
