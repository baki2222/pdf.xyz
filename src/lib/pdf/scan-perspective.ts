/**
 * Scan to PDF's crop and straighten (audit scan-to-pdf#1): the four corners a
 * reader puts on the page in a photo, and the mapping that makes that
 * four-sided shape a flat rectangle. Pure functions over pixels, no DOM;
 * `scan-browser.ts` does the drawing around them and loads this file only
 * when a page has corners, so a scan that uses none never fetches it.
 *
 * Corners are kept as fractions of the photo as it stands UPRIGHT (its EXIF
 * orientation applied) and before the page's own quarter turns. The order of
 * work is fixed: EXIF, corners, quarter turns, clean-up.
 *
 * The page's proportions come from the photo: its width is the longer of the
 * top and bottom sides, its height the longer of the left and right. A page
 * shot at a steep angle therefore comes out a little short in the direction
 * it was tilted; the lines on it are straight and parallel either way.
 */

export interface ScanPoint {
  x: number;
  y: number;
}

/** Top left, top right, bottom right, bottom left. */
export type ScanCorners = readonly [ScanPoint, ScanPoint, ScanPoint, ScanPoint];

/** The corners of the photo itself: nothing cropped, nothing straightened. */
export const WHOLE_PHOTO: ScanCorners = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

const map4 = (
  corners: ScanCorners,
  of: (p: ScanPoint) => ScanPoint,
): ScanCorners => [
  of(corners[0]),
  of(corners[1]),
  of(corners[2]),
  of(corners[3]),
];

/**
 * The least each corner must turn, as the cross product of its two sides: a
 * tenth of the photo by a twentieth. Below it (or negative) the corner is
 * dented, crossed or flat, and there is no page to straighten.
 */
const MIN_CORNER = 0.005;

/**
 * Whether the four corners enclose a page: four points inside the photo, in
 * order, every one turning the same way. Takes anything, because a saved
 * scan is read back from storage.
 */
export function isUsableCorners(corners: unknown): corners is ScanCorners {
  if (!Array.isArray(corners) || corners.length !== 4) return false;
  const points = corners as (Partial<ScanPoint> | null)[];
  // Not `x < 0 || x > 1`, which a NaN passes.
  if (
    !points.every(
      (p) =>
        typeof p?.x === "number" &&
        typeof p.y === "number" &&
        p.x >= 0 &&
        p.x <= 1 &&
        p.y >= 0 &&
        p.y <= 1,
    )
  )
    return false;
  return (points as ScanPoint[]).every((p, i, all) => {
    const before = all[(i + 3) % 4]!;
    const after = all[(i + 1) % 4]!;
    return (
      (p.x - before.x) * (after.y - p.y) - (p.y - before.y) * (after.x - p.x) >=
      MIN_CORNER
    );
  });
}

/** Whether the corners are the photo's own: nothing to do. */
export function isWholePhoto(corners: ScanCorners): boolean {
  return corners.every(
    (p, i) =>
      Math.abs(p.x - WHOLE_PHOTO[i]!.x) < 0.001 &&
      Math.abs(p.y - WHOLE_PHOTO[i]!.y) < 0.001,
  );
}

/**
 * The corners after `turns` quarter turns clockwise of the photo, named again
 * from the top left of what is then seen.
 */
export function turnCorners(corners: ScanCorners, turns: number): ScanCorners {
  let out = corners;
  for (let i = 0; i < turns % 4; i += 1) {
    const [a, b, c, d] = map4(out, (p) => ({ x: 1 - p.y, y: p.x }));
    out = [d, a, b, c];
  }
  return out;
}

const distance = (a: ScanPoint, b: ScanPoint) =>
  Math.hypot(a.x - b.x, a.y - b.y);

const inPixels = (corners: ScanCorners, width: number, height: number) =>
  map4(corners, (p) => ({ x: p.x * width, y: p.y * height }));

/** The straightened page's size, its long side at most `maxSide`. */
export function straightenedSize(
  corners: ScanCorners,
  width: number,
  height: number,
  maxSide: number,
): { width: number; height: number } {
  const [a, b, c, d] = inPixels(corners, width, height);
  const across = Math.max(distance(a, b), distance(d, c));
  const down = Math.max(distance(a, d), distance(b, c));
  const scale = Math.min(1, maxSide / Math.max(across, down));
  return {
    width: Math.max(1, Math.round(across * scale)),
    height: Math.max(1, Math.round(down * scale)),
  };
}

/**
 * The part of the photo to read: the box around the corners, scaled to the
 * page's own size, with the corners moved into it. A 48 megapixel photo is
 * 192 MB of pixels; this reads only what the page needs of it.
 */
export function cropRegion(
  corners: ScanCorners,
  width: number,
  height: number,
  maxSide: number,
): {
  source: { x: number; y: number; width: number; height: number };
  width: number;
  height: number;
  corners: ScanCorners;
} {
  const px = inPixels(corners, width, height);
  const xs = px.map((p) => p.x);
  const ys = px.map((p) => p.y);
  const x = Math.floor(Math.min(...xs));
  const y = Math.floor(Math.min(...ys));
  const w = Math.max(1, Math.min(width, Math.ceil(Math.max(...xs))) - x);
  const h = Math.max(1, Math.min(height, Math.ceil(Math.max(...ys))) - y);
  const across = Math.max(distance(px[0], px[1]), distance(px[3], px[2]));
  const down = Math.max(distance(px[0], px[3]), distance(px[1], px[2]));
  const scale = Math.min(1, maxSide / Math.max(across, down));
  const outW = Math.max(1, Math.round(w * scale));
  const outH = Math.max(1, Math.round(h * scale));
  return {
    source: { x, y, width: w, height: h },
    width: outW,
    height: outH,
    corners: map4(px, (p) => ({
      x: ((p.x - x) * outW) / w,
      y: ((p.y - y) * outH) / h,
    })),
  };
}

/**
 * The page inside `corners` (in the source's pixels) as a flat `outWidth` x
 * `outHeight` picture: each page pixel is looked up in the photo through the
 * square-to-quadrilateral projective map (Heckbert, 1989), between pixels by
 * bilinear interpolation. Opaque.
 */
export function straightenPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  corners: ScanCorners,
  outWidth: number,
  outHeight: number,
): Uint8ClampedArray<ArrayBuffer> {
  const [p0, p1, p2, p3] = corners;
  const dx1 = p1.x - p2.x;
  const dy1 = p1.y - p2.y;
  const dx2 = p3.x - p2.x;
  const dy2 = p3.y - p2.y;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / den;
  const h = (dx1 * sy - sx * dy1) / den;
  const a = p1.x - p0.x + g * p1.x;
  const b = p3.x - p0.x + h * p3.x;
  const d = p1.y - p0.y + g * p1.y;
  const e = p3.y - p0.y + h * p3.y;

  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  const right = width - 1;
  const bottom = height - 1;
  let o = 0;
  for (let row = 0; row < outHeight; row += 1) {
    const v = (row + 0.5) / outHeight;
    for (let col = 0; col < outWidth; col += 1) {
      const u = (col + 0.5) / outWidth;
      const w = g * u + h * v + 1;
      const x = Math.min(right, Math.max(0, (a * u + b * v + p0.x) / w - 0.5));
      const y = Math.min(bottom, Math.max(0, (d * u + e * v + p0.y) / w - 0.5));
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const fx = x - x0;
      const fy = y - y0;
      const i = (y0 * width + x0) * 4;
      const ix = x0 < right ? 4 : 0;
      const iy = y0 < bottom ? width * 4 : 0;
      for (let c = 0; c < 3; c += 1) {
        const top = rgba[i + c]! * (1 - fx) + rgba[i + ix + c]! * fx;
        const low = rgba[i + iy + c]! * (1 - fx) + rgba[i + iy + ix + c]! * fx;
        out[o + c] = top * (1 - fy) + low * fy;
      }
      out[o + 3] = 255;
      o += 4;
    }
  }
  return out;
}
