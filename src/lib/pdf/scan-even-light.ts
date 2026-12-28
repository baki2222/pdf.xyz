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
 *     level (a table, a black photo), is not paper: no lift;
 *  5. paper has marks darker than itself, never lighter. A grey place with
 *     lighter ones is a photograph, or print with white letters: no lift. Where such places are more than the paper,
 *     the page is a picture and nothing on it is lifted.
 *
 * What it cannot tell apart, by construction: a plain grey area with nothing
 * light in it that runs off the page's edge looks like shade and turns white.
 * So does one whose white letters stand within about 4 mm of the paper.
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
function fillHollows(grid: Float32Array, cols: number): Float32Array {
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

/** Neighbouring blocks this near in level are one place. */
const SAME_PLACE = 0.08;
/** A pixel this much over the paper's level is no paper. */
const LIGHTER = 0.15;
/** A block with this share of such pixels is marked. */
const MARKED_SHARE = 0.03;
/** More marked blocks than this are writing; fewer may be dust or glare. */
const MARKS = 5;
/** Places smaller than this many blocks are the soft edge of another. */
const EDGE_ONLY = 24;

/**
 * `grid` without its narrow bright spots: whatever is under `2r + 1` cells
 * wide and stands alone sinks to the level around it. A tip of the lit paper
 * keeps its level, because it hangs together with the rest.
 */
function dropSpots(
  grid: Float32Array,
  cols: number,
  rows: number,
  r: number,
): Float32Array {
  const out = neighbours(grid, cols, rows, r, Math.min);
  const queue: number[][] = Array.from({ length: 256 }, () => []);
  for (let i = 0; i < out.length; i++) queue[out[i]!]!.push(i);
  for (let level = 255; level >= 0; level--)
    for (const i of queue[level]!) {
      if (out[i] !== level) continue;
      const rise = (n: number) => {
        const v = Math.min(level, grid[n]!);
        if (v <= out[n]!) return;
        out[n] = v;
        queue[v]!.push(n);
      };
      if (i % cols > 0) rise(i - 1);
      if (i % cols < cols - 1) rise(i + 1);
      if (i >= cols) rise(i - cols);
      if (i < out.length - cols) rise(i + cols);
    }
  return out;
}

/**
 * Take the lift back (`light` becomes 1) from the places that are print and
 * not paper in shade. False when the page as a whole is a picture.
 */
function keepPictures(
  light: Float32Array,
  plane: Uint8Array,
  levels: Float32Array,
  coloured: Uint8Array,
  block: number,
  width: number,
  height: number,
): boolean {
  const cols = Math.ceil(width / block);
  const rows = Math.ceil(height / block);
  const span = Math.round((Math.max(width, height) / block) * PRINT_SPAN);
  // Gaps closed by one cell only: by more, a white title on a grey band grows
  // together with the paper under the band.
  const ground = dropSpots(
    closeGaps(levels, cols, rows, 1),
    cols,
    rows,
    Math.max(1, span),
  );
  const lighter = new Float32Array(light.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const cell = Math.floor(y / block) * cols + Math.floor(x / block);
      if (plane[y * width + x]! > ground[cell]! * (1 + LIGHTER))
        lighter[cell]! += 1;
    }
  // Light from beyond a shadow's edge is no mark on the paper in it.
  const around = neighbours(ground, cols, rows, 2, Math.max);
  const area = block * block;

  const placeOf = new Int32Array(light.length).fill(-1);
  const isPrint: boolean[] = [];
  let paper = 0;
  let print = 0;
  for (let start = 0; start < light.length; start++) {
    if (placeOf[start]! >= 0) continue;
    const id = isPrint.length;
    const cells = [start];
    placeOf[start] = id;
    let marked = 0;
    // `cells` grows while it is read, until the place has no more neighbours.
    for (const i of cells) {
      if (
        lighter[i]! > area * MARKED_SHARE &&
        around[i]! < ground[i]! * (1 + LIGHTER)
      )
        marked++;
      const x = i % cols;
      for (const [is, n] of [
        [x > 0, i - 1],
        [x < cols - 1, i + 1],
        [i >= cols, i - cols],
        [i < light.length - cols, i + cols],
      ] as const)
        if (
          is &&
          placeOf[n]! < 0 &&
          Math.abs(ground[n]! - ground[i]!) <= SAME_PLACE * ground[i]!
        ) {
          placeOf[n] = id;
          cells.push(n);
        }
    }
    const big = cells.length >= EDGE_ONLY;
    isPrint.push(big && marked > MARKS);
    for (const i of cells)
      if (isPrint[id] || coloured[i]) print++;
      else paper++;
  }
  if (print > paper) return false;

  // Two blocks wider, so no light rim is left round a picture.
  const kept = neighbours(
    Float32Array.from(placeOf, (id) => (isPrint[id] ? 1 : 0)),
    cols,
    rows,
    2,
    Math.max,
  );
  for (let i = 0; i < light.length; i++) if (kept[i]) light[i] = 1;
  return true;
}

/** The level of the paper: gaps under `2r + 1` cells and hollows filled. */
function closeGaps(
  levels: Float32Array,
  cols: number,
  rows: number,
  r: number,
): Float32Array {
  const wide = neighbours(levels, cols, rows, r, Math.max);
  return fillHollows(neighbours(wide, cols, rows, r, Math.min), cols);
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
  const closed = closeGaps(levels, cols, rows, r);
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
  const coloured = new Uint8Array(cols * rows);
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
    if (tint > COLOURED) coloured[i] = 1;
    const share = Math.min(closed[i]!, widened[i]!) / paper;
    const lift =
      between(share, NOT_PAPER, SHADE) * (1 - between(tint, NEUTRAL, COLOURED));
    light[i] = 1 - Math.max(0, 1 - share) * lift;
    deepest = Math.min(deepest, light[i]!);
  }
  if (deepest > EVEN) return;
  if (!keepPictures(light, plane, levels, coloured, block, width, height))
    return;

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
