/**
 * Where the page's corners probably are, for Scan to PDF's crop and
 * straighten (audit scan-to-pdf#1). A SUGGESTION: the corner editor opens on
 * it and the reader checks it, and nothing is cropped until they press Apply.
 * When the photo does not clearly show a light page on a darker surface this
 * says so with null, and the editor opens on the whole photo.
 *
 * The steps: brightness, lightly blurred; the cut between dark and light
 * that best splits the photo (Otsu); the largest light patch, thin dark lines
 * across it filled in; its outline;
 * and that outline cut down to the four sides that add the least to it. It is
 * then believed only if the patch really is four-sided, each side is a sharp
 * step from light to dark, and all four corners are in the photo. A soft
 * shadow across the paper is not such a step; the edge of a hard, dark one is,
 * and is then suggested as the page's edge. That is one reason the reader is
 * asked to check.
 *
 * Meant for a small copy of the photo (a few hundred pixels a side).
 */
import {
  isUsableCorners,
  type ScanCorners,
  type ScanPoint,
} from "./scan-perspective";

/** The light patch must differ from the rest by this much (of 255). */
const MIN_CONTRAST = 30;
/** The step down across each side, from the page to the desk. */
const MIN_STEP = 24;
/** The share of the photo a page may fill. More, and there is no desk. */
const MIN_AREA = 0.08;
const MAX_AREA = 0.95;
/** How much of the four-sided shape the patch's outline must fill. */
const MIN_FIT = 0.92;
/**
 * How far outside the photo a corner may be found, as a share of it: the
 * search's own error. Beyond it the page runs out of the photo there, and no
 * four corners inside it fit.
 */
const MAX_OUTSIDE = 0.01;
/** How much of its outline the patch fills (print on the page is not light). */
const MIN_SOLID = 0.6;

function blurredBrightness(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): Float32Array {
  const gray = new Float32Array(w * h);
  for (let i = 0, p = 0; i < gray.length; i += 1, p += 4)
    gray[i] = 0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      let sum = 0;
      let n = 0;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy += 1)
        for (
          let xx = Math.max(0, x - 1);
          xx <= Math.min(w - 1, x + 1);
          xx += 1
        ) {
          sum += gray[yy * w + xx]!;
          n += 1;
        }
      out[y * w + x] = sum / n;
    }
  return out;
}

/** Each pixel's lightest (or darkest) neighbour within `r`, along x then y. */
function spread(
  gray: Float32Array,
  w: number,
  h: number,
  r: number,
  pick: (a: number, b: number) => number,
): Float32Array {
  let from = gray;
  for (const [step, along] of [
    [1, w],
    [w, h],
  ] as const) {
    const to = new Float32Array(from.length);
    for (let i = 0; i < from.length; i += 1) {
      const at = step === 1 ? i % w : Math.floor(i / w);
      let v = from[i]!;
      for (let k = -Math.min(r, at); k <= Math.min(r, along - 1 - at); k += 1)
        v = pick(v, from[i + k * step]!);
      to[i] = v;
    }
    from = to;
  }
  return from;
}

/**
 * The brightness with thin dark marks filled in, so a table ruled right
 * across the paper does not cut it into separate light patches.
 */
function withoutLines(gray: Float32Array, w: number, h: number): Float32Array {
  const r = Math.round(Math.max(w, h) / 100);
  return spread(spread(gray, w, h, r, Math.max), w, h, r, Math.min);
}

/** The brightness that best splits the photo in two, or null when flat. */
function lightCut(gray: Float32Array): number | null {
  const hist = new Uint32Array(256);
  for (const v of gray) hist[Math.round(v)]! += 1;
  let total = 0;
  for (let v = 0; v < 256; v += 1) total += v * hist[v]!;
  let best = 0;
  let cut: number | null = null;
  let below = 0;
  let sumBelow = 0;
  for (let v = 0; v < 255; v += 1) {
    below += hist[v]!;
    sumBelow += v * hist[v]!;
    const above = gray.length - below;
    if (below === 0 || above === 0) continue;
    const gap = (total - sumBelow) / above - sumBelow / below;
    const score = below * above * gap * gap;
    if (score > best) {
      best = score;
      cut = gap >= MIN_CONTRAST ? v : null;
    }
  }
  return cut;
}

/** The largest light patch: its size, and the ends of each of its rows. */
function largestPatch(gray: Float32Array, w: number, h: number, cut: number) {
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  let best: { size: number; ends: ScanPoint[] } | null = null;
  for (let start = 0; start < seen.length; start += 1) {
    if (seen[start] || gray[start]! <= cut) continue;
    const min = new Map<number, number>();
    const max = new Map<number, number>();
    let size = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % w;
      const y = (i - x) / w;
      size += 1;
      min.set(y, Math.min(min.get(y) ?? x, x));
      max.set(y, Math.max(max.get(y) ?? x, x));
      for (const [ok, j] of [
        [x > 0, i - 1],
        [x < w - 1, i + 1],
        [y > 0, i - w],
        [y < h - 1, i + w],
      ] as const)
        if (ok && !seen[j] && gray[j]! > cut) {
          seen[j] = 1;
          stack.push(j);
        }
    }
    if (best && size <= best.size) continue;
    // The outer corners of each row's end pixels.
    const ends = [...min].flatMap(([y, x]) => {
      const last = max.get(y)! + 1;
      return [
        { x, y },
        { x, y: y + 1 },
        { x: last, y },
        { x: last, y: y + 1 },
      ];
    });
    best = { size, ends };
  }
  return best;
}

const cross = (o: ScanPoint, a: ScanPoint, b: ScanPoint) =>
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** The convex outline, clockwise on screen (Andrew's monotone chain). */
function outline(points: ScanPoint[]): ScanPoint[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (list: ScanPoint[]) => {
    const out: ScanPoint[] = [];
    for (const p of list) {
      while (out.length > 1 && cross(out.at(-2)!, out.at(-1)!, p) <= 0)
        out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half(sorted.reverse())];
}

const area = (poly: readonly ScanPoint[]) =>
  Math.abs(
    poly.reduce((sum, p, i) => {
      const q = poly[(i + 1) % poly.length]!;
      return sum + p.x * q.y - q.x * p.y;
    }, 0),
  ) / 2;

/** Where the lines a-b and c-d meet, or null when they run apart. */
function meet(a: ScanPoint, b: ScanPoint, c: ScanPoint, d: ScanPoint) {
  const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den;
  // Beyond b: the side between b and c is dropped, not folded back.
  if (t < 1) return null;
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

/** Drop the side that adds the least, until four are left. */
function fourSides(hull: ScanPoint[]): ScanPoint[] | null {
  let poly = hull;
  while (poly.length > 4) {
    let least = Infinity;
    let next: ScanPoint[] | null = null;
    const n = poly.length;
    for (let i = 0; i < n; i += 1) {
      const b = poly[i]!;
      const c = poly[(i + 1) % n]!;
      const at = meet(poly[(i + n - 1) % n]!, b, poly[(i + 2) % n]!, c);
      if (!at) continue;
      const added = Math.abs(cross(b, c, at)) / 2;
      if (added >= least) continue;
      least = added;
      next = poly.flatMap((p, k) =>
        k === i ? [at] : k === (i + 1) % n ? [] : [p],
      );
    }
    if (!next) return null;
    poly = next;
  }
  return poly.length === 4 ? poly : null;
}

export function suggestCorners(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): ScanCorners | null {
  const gray = blurredBrightness(rgba, w, h);
  const cut = lightCut(gray);
  if (cut === null) return null;
  const patch = largestPatch(withoutLines(gray, w, h), w, h, cut);
  if (!patch) return null;
  const hull = outline(patch.ends);
  const filled = area(hull);
  const quad = fourSides(hull);
  if (!quad) return null;
  const share = filled / (w * h);
  if (
    share < MIN_AREA ||
    share > MAX_AREA ||
    patch.size / filled < MIN_SOLID ||
    filled / area(quad) < MIN_FIT
  )
    return null;

  // Every side must be a sharp step down to the desk. A side with nothing
  // beyond it is the photo's own edge: the page runs on past it, and the two
  // corners there are not the page's. Where the desk is a strip too thin to
  // look `near` px across, the photo's last pixel is read instead, and it must
  // be darker all along: light anywhere there is the page leaving the photo.
  const step = Math.max(2, Math.max(w, h) / 50);
  const near = step / 2;
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i]!;
    const b = quad[(i + 1) % 4]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 1) return null;
    // Outwards: the outline runs clockwise on screen.
    const nx = (b.y - a.y) / length;
    const ny = -(b.x - a.x) / length;
    let sum = 0;
    let n = 0;
    for (let t = 0.1; t < 0.95; t += 0.1) {
      const x = a.x + t * (b.x - a.x);
      const y = a.y + t * (b.y - a.y);
      const at = (k: number) => {
        const px = Math.floor(x + k * nx);
        const py = Math.floor(y + k * ny);
        return px >= 0 && py >= 0 && px < w && py < h
          ? gray[py * w + px]!
          : null;
      };
      const inside = at(-near);
      if (inside === null) continue;
      let outside = at(near);
      if (outside === null) {
        const px = Math.floor(Math.min(w - 1, Math.max(0, x + near * nx)));
        const py = Math.floor(Math.min(h - 1, Math.max(0, y + near * ny)));
        outside = gray[py * w + px]!;
        // On a dark line of the page itself there is nothing to compare.
        if (inside > cut && inside - outside < MIN_STEP / 2) return null;
      }
      sum += inside - outside;
      n += 1;
    }
    if (n === 0 || sum / n < MIN_STEP) return null;
  }

  if (
    quad.some(
      (p) =>
        Math.max(-p.x / w, p.x / w - 1, -p.y / h, p.y / h - 1) > MAX_OUTSIDE,
    )
  )
    return null;

  // Named from the top left: the corner nearest the photo's own.
  let first = 0;
  quad.forEach((p, i) => {
    if (p.x / w + p.y / h < quad[first]!.x / w + quad[first]!.y / h) first = i;
  });
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const corners = [0, 1, 2, 3].map((i) => {
    const p = quad[(first + i) % 4]!;
    return { x: clamp(p.x / w), y: clamp(p.y / h) };
  });
  return isUsableCorners(corners) ? corners : null;
}
