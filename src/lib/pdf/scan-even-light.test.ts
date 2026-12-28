/**
 * Scan to PDF's Document clean-up on UNEVEN light (sweep finding pictures-2,
 * 2026-12-28). One contrast stretch for the whole page set white by its
 * brightest paper, so paper in a shadow stayed grey: 159 at the far side of a
 * 35% fall-off and 163 under a 30% shadow, measured on the built page.
 *
 * Every photo here is drawn by this file (paper, text strokes, light, sensor
 * noise from a fixed seed); no camera photo is in the repo.
 */
import { describe, expect, it } from "vitest";
import { documentPlane, luminance } from "./scan-enhance";
import { evenLight } from "./scan-even-light";

const W = 420;
const H = 594;

/** Repeatable noise in [-1, 1). */
function noise() {
  let s = 12345;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 1073741824 - 1;
  };
}

type Rgb = readonly [number, number, number];
const PAPER: Rgb = [214, 210, 202];

/** Lines of 2 px strokes, as print is: ink on under a quarter of a line. */
const isInk = (x: number, y: number) =>
  x > 30 && x < W - 30 && y % 14 < 6 && x % 6 < 2 && y > 20 && y < H - 20;

interface Scene {
  /** Light on the paper at (x, y), 0..1. */
  light?: (x: number, y: number) => number;
  /** What is printed at (x, y), as reflectance; undefined is paper or text. */
  print?: (x: number, y: number) => Rgb | undefined;
  ink?: number;
}

function photo({ light = () => 1, print, ink = 40 }: Scene) {
  const rgba = new Uint8ClampedArray(W * H * 4);
  const next = noise();
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const base =
        print?.(x, y) ?? (isInk(x, y) ? ([ink, ink, ink] as const) : PAPER);
      const l = light(x, y);
      const n = next() * 4;
      const p = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) rgba[p + c] = base[c]! * l + n;
      rgba[p + 3] = 255;
    }
  return rgba;
}

/** Mean of the plane over a box, over pixels `of` picks. */
function mean(
  plane: Uint8Array,
  [x0, y0, x1, y1]: readonly [number, number, number, number],
  of: (x: number, y: number) => boolean,
) {
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++)
      if (of(x, y)) {
        sum += plane[y * W + x]!;
        n++;
      }
  expect(n).toBeGreaterThan(50);
  return sum / n;
}
const paper = (x: number, y: number) => !isInk(x, y);
const clean = (scene: Scene) => documentPlane(photo(scene), W, H);

describe("Document clean-up, uneven light", () => {
  it("control: evenly lit paper is white and its text dark", () => {
    const out = clean({});
    expect(mean(out, [0, 0, W, H], paper)).toBeGreaterThan(240);
    expect(mean(out, [0, 0, W, H], isInk)).toBeLessThan(20);
  });

  for (const fall of [0.15, 0.35, 0.5])
    it(`light falling ${fall * 100}% to one side: the far side is white too`, () => {
      const out = clean({ light: (x) => 1 - (fall * x) / W });
      const near = mean(out, [0, 0, 60, H], paper);
      const far = mean(out, [W - 60, 0, W, H], paper);
      expect(near).toBeGreaterThan(235);
      expect(far).toBeGreaterThan(235);
      expect(mean(out, [W - 90, 0, W, H], isInk)).toBeLessThan(60);
    });

  for (const depth of [0.2, 0.35, 0.5])
    it(`a hard ${depth * 100}% shadow over a corner: white, with no edge left`, () => {
      const inShade = (x: number, y: number) => x * 0.6 + y < 300;
      const out = clean({ light: (x, y) => (inShade(x, y) ? 1 - depth : 1) });
      expect(mean(out, [0, 0, 200, 150], paper)).toBeGreaterThan(235);
      expect(mean(out, [0, 400, W, H], paper)).toBeGreaterThan(235);
      expect(mean(out, [40, 0, 200, 150], isInk)).toBeLessThan(70);
      // Along the edge, both sides: no grey or black line.
      const edge = (x: number, y: number) =>
        paper(x, y) && Math.abs(x * 0.6 + y - 300) < 6;
      expect(mean(out, [0, 0, W, H], edge)).toBeGreaterThan(225);
    });

  it("a soft shadow is lifted as well", () => {
    const out = clean({
      light: (x, y) => 1 - 0.4 / (1 + Math.exp((x + y - 350) / 25)),
    });
    expect(mean(out, [0, 0, 150, 150], paper)).toBeGreaterThan(235);
    expect(mean(out, [0, 0, W, H], paper)).toBeGreaterThan(235);
  });
});

describe("Document clean-up keeps what is not shade", () => {
  /** A printed grey picture: bands of 170, 120, 70 and 30, 60 px each. */
  const bands = (x0: number, y0: number) => (x: number, y: number) => {
    if (x < x0 || x >= x0 + 200 || y < y0 || y >= y0 + 240) return undefined;
    const v = [170, 120, 70, 30][Math.floor((y - y0) / 60)]!;
    return [v, v, v] as const;
  };
  const tones = (out: Uint8Array, x0: number, y0: number) =>
    [0, 1, 2, 3].map((i) =>
      mean(
        out,
        [x0 + 20, y0 + i * 60 + 10, x0 + 180, y0 + i * 60 + 50],
        () => true,
      ),
    );

  it("a grey picture inside the page keeps its tones, also on a page in shade", () => {
    for (const light of [undefined, (x: number) => 1 - (0.3 * x) / W]) {
      const t = tones(clean({ print: bands(110, 180), light }), 110, 180);
      expect(t[0]).toBeGreaterThan(150);
      expect(t[0]).toBeLessThan(235);
      for (let i = 1; i < 4; i++) expect(t[i]! + 25).toBeLessThan(t[i - 1]!);
      expect(t[3]).toBeLessThan(40);
    }
  });

  it("a coloured picture that reaches the page's edge is not turned white", () => {
    const sky = (x: number, y: number) =>
      y < 200 ? ([70, 120, 190] as const) : undefined;
    const out = clean({ print: sky });
    expect(mean(out, [0, 0, W, 190], () => true)).toBeLessThan(170);
    expect(mean(out, [0, 260, W, H], paper)).toBeGreaterThan(235);
  });

  /**
   * Attack on the first version, 2026-12-28: every grey area at the page's
   * edge was lifted to white as if it were shade, and white letters on it
   * went with it. Paper in shade holds nothing brighter than itself.
   */
  it("white letters on a grey band across the top stay readable", () => {
    const letter = (x: number, y: number) =>
      x > 60 && x < 130 && y > 20 && y < 34 && x % 7 < 3;
    const band = (x: number, y: number) => {
      if (y >= 60) return undefined;
      const v = letter(x, y) ? 214 : 112;
      return [v, v, v] as const;
    };
    const out = clean({ print: band });
    const on = mean(out, [0, 0, W, 56], letter);
    // The whole band: lifted round the word, it cut the outer letters off.
    const off = mean(out, [0, 0, W, 56], (x, y) => !letter(x, y));
    expect(on - off).toBeGreaterThan(80);
    // Control: the paper under it is as white as ever.
    expect(mean(out, [0, 80, W, H], paper)).toBeGreaterThan(240);
  });

  /** Detail at three sizes, as a black and white photograph has. */
  const detail = (x: number, y: number) => {
    const v =
      110 +
      35 * Math.sin(x / 23) * Math.cos(y / 31) +
      35 * Math.sin(x / 5 + y / 9) +
      20 * Math.cos(x / 2.5 - y / 3);
    return [v, v, v] as const;
  };

  it("a grey photograph that runs off the page keeps its tones", () => {
    const top = 400;
    const out = clean({
      print: (x, y) => (y >= top ? detail(x, y) : undefined),
    });
    expect(mean(out, [0, top + 20, W, H], () => true)).toBeLessThan(130);
    expect(mean(out, [0, 0, W, top - 10], paper)).toBeGreaterThan(240);
  });

  it("a coloured picture that is the whole page is not lifted in patches", () => {
    const rgba = photo({
      print: (x, y) => [
        120 + 90 * Math.sin(x / 90),
        115 + 80 * Math.sin(y / 80),
        110 + 70 * Math.cos((x + y) / 110),
      ],
    });
    const before = luminance(rgba);
    const after = before.slice();
    evenLight(after, rgba, W, H);
    expect(Buffer.from(after).equals(Buffer.from(before))).toBe(true);
  });

  it("a photograph that is the whole page is left to the stretch alone", () => {
    const rgba = photo({ print: detail });
    const before = luminance(rgba);
    const after = before.slice();
    evenLight(after, rgba, W, H);
    expect(Buffer.from(after).equals(Buffer.from(before))).toBe(true);
  });

  it("a dark table round the page stays dark", () => {
    const table = (x: number, y: number) =>
      x < 60 || y < 60 || x >= W - 60 || y >= H - 60
        ? ([45, 45, 48] as const)
        : undefined;
    const out = clean({ print: table });
    expect(mean(out, [0, 0, 50, H], () => true)).toBeLessThan(40);
    expect(mean(out, [80, 80, W - 80, H - 80], paper)).toBeGreaterThan(235);
  });

  it("a page in shade on that table is white right up to its edge", () => {
    const onTable = (x: number, y: number) =>
      x < 60 || y < 60 || x >= W - 60 || y >= H - 60;
    const out = clean({
      print: (x, y) => (onTable(x, y) ? [45, 45, 48] : undefined),
      light: (x) => 1 - (0.45 * x) / W,
    });
    const rim = (x: number, y: number) =>
      !onTable(x, y) && x >= W - 68 && paper(x, y);
    expect(mean(out, [0, 70, W, H - 70], rim)).toBeGreaterThan(225);
  });

  it("a page in even light is not touched at all", () => {
    const rgba = photo({ print: bands(110, 180) });
    const before = luminance(rgba);
    const after = before.slice();
    evenLight(after, rgba, W, H);
    expect(Buffer.from(after).equals(Buffer.from(before))).toBe(true);
    // Control: the same page in uneven light is.
    const shaded = photo({ light: (x) => 1 - (0.35 * x) / W });
    const plane = luminance(shaded);
    evenLight(plane, shaded, W, H);
    expect(Buffer.from(plane).equals(Buffer.from(luminance(shaded)))).toBe(
      false,
    );
  });

  it("faint print stays readable, in light and in shade", () => {
    const out = clean({
      ink: 165,
      light: (x) => 1 - (0.35 * x) / W,
    });
    for (const box of [
      [30, 0, 130, H],
      [W - 130, 0, W - 30, H],
    ] as const) {
      const gap = mean(out, box, paper) - mean(out, box, isInk);
      expect(gap).toBeGreaterThan(90);
    }
  });
});

it("refuses pixels that do not fit the size", () => {
  expect(() => documentPlane(new Uint8ClampedArray(16), 3, 3)).toThrow(
    RangeError,
  );
});
