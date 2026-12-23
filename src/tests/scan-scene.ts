/**
 * A photo of a printed grid lying on a desk, taken at an angle, for Scan to
 * PDF's corner straightening (audit scan-to-pdf#1). Drawn by a pinhole
 * camera: each photo pixel's ray is intersected with the tilted page plane.
 * None of `scan-perspective.ts`'s mapping is used, so a test that straightens
 * this photo checks that mapping against real perspective, not against itself.
 */
export interface Scene {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** The page's corners in the photo, 0..1: top left, then clockwise. */
  corners: [Pt, Pt, Pt, Pt];
}
interface Pt {
  x: number;
  y: number;
}

/** The sheet is A4, in millimetres. */
const PAGE_W = 210;
const PAGE_H = 297;
/** The grid: lines at every sixth of the page's width and height. */
export const GRID_CELLS = 6;
const LINE_MM = 2;

export const PAPER = 232;
export const INK = 40;
export const DESK = 96;

type V3 = [number, number, number];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The page's gray at (X, Y) mm from its top left corner. */
function pageGray(x: number, y: number): number {
  // A solid block in the top left cell tells which way up the page is.
  if (x > 8 && x < 27 && y > 10 && y < 40) return INK;
  for (let i = 1; i < GRID_CELLS; i += 1) {
    if (Math.abs(x - (i * PAGE_W) / GRID_CELLS) < LINE_MM / 2) return INK;
    if (Math.abs(y - (i * PAGE_H) / GRID_CELLS) < LINE_MM / 2) return INK;
  }
  return PAPER;
}

export function gridScene({
  width = 1200,
  height = 1600,
  tiltX = 28,
  tiltY = -18,
  spin = 6,
  away = 1,
  lens = 0.75,
  desk = DESK,
}: {
  width?: number;
  height?: number;
  /** Degrees the camera is off straight-above, about each axis. */
  tiltX?: number;
  tiltY?: number;
  /** Degrees the sheet is turned on the desk. */
  spin?: number;
  /** How far off the camera is; at 1 the sheet about fills the photo. */
  away?: number;
  /** Focal length over the photo's long side; a phone's is about 0.75. */
  lens?: number;
  desk?: number;
} = {}): Scene {
  const rad = Math.PI / 180;
  const [ca, sa] = [Math.cos(tiltX * rad), Math.sin(tiltX * rad)];
  const [cb, sb] = [Math.cos(tiltY * rad), Math.sin(tiltY * rad)];
  const [cg, sg] = [Math.cos(spin * rad), Math.sin(spin * rad)];
  // Rx * Ry * Rz: the page's own X, Y and normal, in the camera's axes.
  const about = (v: V3): V3 => {
    const z: V3 = [cg * v[0] - sg * v[1], sg * v[0] + cg * v[1], v[2]];
    const y: V3 = [cb * z[0] + sb * z[2], z[1], -sb * z[0] + cb * z[2]];
    return [y[0], ca * y[1] - sa * y[2], sa * y[1] + ca * y[2]];
  };
  const ex = about([1, 0, 0]);
  const ey = about([0, 1, 0]);
  const n = about([0, 0, 1]);
  const t: V3 = [0, 0, 440 * lens * away];
  const f = Math.max(width, height) * lens;
  const project = (x: number, y: number): Pt => {
    const p = [0, 1, 2].map(
      (k) => (x - PAGE_W / 2) * ex[k]! + (y - PAGE_H / 2) * ey[k]! + t[k]!,
    );
    return {
      x: ((f * p[0]!) / p[2]! + width / 2) / width,
      y: ((f * p[1]!) / p[2]! + height / 2) / height,
    };
  };
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let py = 0; py < height; py += 1) {
    for (let px = 0; px < width; px += 1) {
      const d: V3 = [
        (px + 0.5 - width / 2) / f,
        (py + 0.5 - height / 2) / f,
        1,
      ];
      const k = dot(t, n) / dot(d, n);
      const q: V3 = [k * d[0] - t[0], k * d[1] - t[1], k * d[2] - t[2]];
      const x = dot(q, ex) + PAGE_W / 2;
      const y = dot(q, ey) + PAGE_H / 2;
      const on = x >= 0 && x <= PAGE_W && y >= 0 && y <= PAGE_H;
      // The desk has a grain, so it is not one flat value.
      const v = on ? pageGray(x, y) : desk + 8 * Math.sin(px / 9 + py / 31);
      const i = (py * width + px) * 4;
      rgba[i] = v;
      rgba[i + 1] = v;
      rgba[i + 2] = v;
      rgba[i + 3] = 255;
    }
  }
  return {
    width,
    height,
    rgba,
    corners: [
      project(0, 0),
      project(PAGE_W, 0),
      project(PAGE_W, PAGE_H),
      project(0, PAGE_H),
    ],
  };
}

/** The same photo framed tighter: the kept part, as shares of it. */
export function cropScene(
  scene: Scene,
  { left = 0, top = 0, right = 1, bottom = 1 },
): Scene {
  const x0 = Math.round(left * scene.width);
  const y0 = Math.round(top * scene.height);
  const width = Math.round(right * scene.width) - x0;
  const height = Math.round(bottom * scene.height) - y0;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const from = ((y + y0) * scene.width + x0) * 4;
    rgba.set(scene.rgba.subarray(from, from + width * 4), y * width * 4);
  }
  const at = (p: Pt): Pt => ({
    x: (p.x * scene.width - x0) / width,
    y: (p.y * scene.height - y0) / height,
  });
  const [a, b, c, d] = scene.corners;
  return { width, height, rgba, corners: [at(a), at(b), at(c), at(d)] };
}

/**
 * How straight and how even the grid is on a page image: for each of the ten
 * grid lines, its position (0..1) read at several places along it. `skew` is
 * the most one line wanders along its length, `off` the most a line is from
 * the sixth it belongs on. A line not found reads as 1.
 */
export function gridErrors(
  gray: ArrayLike<number>,
  width: number,
  height: number,
): { skew: number; off: number } {
  let skew = 0;
  let off = 0;
  for (const vertical of [true, false]) {
    const long = vertical ? width : height;
    const across = vertical ? height : width;
    const at = (a: number, b: number) =>
      vertical ? gray[b * width + a]! : gray[a * width + b]!;
    for (let i = 1; i < GRID_CELLS; i += 1) {
      const want = i / GRID_CELLS;
      const seen: number[] = [];
      // Halfway between the crossing lines, so only this line is met.
      for (let c = 1; c < GRID_CELLS; c += 1) {
        const b = Math.round(((c + 0.5) / GRID_CELLS) * across);
        let sum = 0;
        let weight = 0;
        for (
          let a = Math.round((want - 0.07) * long);
          a < (want + 0.07) * long;
          a += 1
        ) {
          const dark = Math.max(0, 150 - at(a, b));
          sum += dark * (a + 0.5);
          weight += dark;
        }
        seen.push(weight > 0 ? sum / weight / long : want + 1);
      }
      skew = Math.max(skew, Math.max(...seen) - Math.min(...seen));
      for (const s of seen) off = Math.max(off, Math.abs(s - want));
    }
  }
  return { skew, off };
}

/** The scene as a 24-bit BMP file, for a browser's picker. */
export function sceneBmp({ width, height, rgba }: Scene): Buffer {
  const row = Math.ceil((width * 3) / 4) * 4;
  const out = Buffer.alloc(54 + row * height);
  out.write("BM", 0, "ascii");
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(row * height, 34);
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const to = 54 + (height - 1 - y) * row + x * 3;
      const from = (y * width + x) * 4;
      out[to] = rgba[from + 2]!;
      out[to + 1] = rgba[from + 1]!;
      out[to + 2] = rgba[from]!;
    }
  return out;
}
