// @vitest-environment node
/**
 * Which painted path is a shape PowerPoint draws exactly.
 *
 * Every kind stands beside a near miss that must stay a picture: a shape that
 * is almost the page's is a page that is almost right, and the visitor sees it
 * only when the slide is on a wall. The paths are written as pdf.js hands them
 * over (`[0, x, y]` move, `[1, …]` line, `[2, …]` curve, `[4]` close).
 */
import { describe, expect, it } from "vitest";
import {
  distanceTo,
  inkOfPath,
  MIN_CURVED_SIDE,
  outlineOf,
  type PathPaint,
  type PathState,
} from "./native-shapes";

const PAGE = [1, 0, 0, 1, 0, 0] as const;
const FILL: PathPaint = {
  fills: true,
  strokes: false,
  closes: false,
  minPen: 0.36,
};
const LINE: PathPaint = { ...FILL, fills: false, strokes: true };

type Point = readonly [number, number];
const poly = (...points: Point[]) => [
  ...points.flatMap(([x, y], k) => [k ? 1 : 0, x, y]),
  4,
];
const box = (x: number, y: number, w: number, h: number) =>
  poly([x, y], [x + w, y], [x + w, y + h], [x, y + h]);
const turned = (path: number[], degrees: number) => {
  const t = (degrees * Math.PI) / 180;
  const [c, s] = [Math.cos(t), Math.sin(t)];
  return { path, m: [c, s, -s, c, 0, 0] };
};

/** The usual share of the radius a curve's handle reaches. */
const KAPPA = 0.5523;
/** A box with a radius for each corner, clockwise from the top left. */
function rounded(
  [x, y, w, h]: readonly [number, number, number, number],
  [a, b, c, d]: readonly [number, number, number, number],
  /** Each corner as this many curves: one or two. */
  curves: 1 | 2 = 1,
): number[] {
  const arc = (cx: number, cy: number, r: number, from: number) => {
    const out: number[] = [];
    const step = Math.PI / 2 / curves;
    const k = (4 / 3) * Math.tan(step / 4) * r;
    for (let j = 0; j < curves; j++) {
      const [s, e] = [from + j * step, from + (j + 1) * step];
      const at = (t: number): Point => [
        cx + r * Math.cos(t),
        cy + r * Math.sin(t),
      ];
      const [p, q] = [at(s), at(e)];
      out.push(
        2,
        p[0] - k * Math.sin(s),
        p[1] + k * Math.cos(s),
        q[0] + k * Math.sin(e),
        q[1] - k * Math.cos(e),
        ...q,
      );
    }
    return out;
  };
  const up = -Math.PI / 2;
  return [
    ...[0, x + a, y],
    ...[1, x + w - b, y],
    ...arc(x + w - b, y + b, b, up),
    ...[1, x + w, y + h - c],
    ...arc(x + w - c, y + h - c, c, 0),
    ...[1, x + d, y + h],
    ...arc(x + d, y + h - d, d, -up),
    ...[1, x, y + a],
    ...arc(x + a, y + a, a, Math.PI),
    4,
  ];
}
/** An oval of four curves. `flat` pulls every handle in by this much. */
function oval(cx: number, cy: number, a: number, b: number, handle = KAPPA) {
  const [p, q] = [a * handle, b * handle];
  return [
    ...[0, cx + a, cy],
    ...[2, cx + a, cy + q, cx + p, cy + b, cx, cy + b],
    ...[2, cx - p, cy + b, cx - a, cy + q, cx - a, cy],
    ...[2, cx - a, cy - q, cx - p, cy - b, cx, cy - b],
    ...[2, cx + p, cy - b, cx + a, cy - q, cx + a, cy],
  ];
}
/** PowerPoint's own print of a rounded box of 170 by 90 (2026-12-26). */
const POWERPOINT_CORNERS = [
  ...[0, 40, 325, 2, 40, 333.28, 46.716, 340, 55, 340, 1, 195, 340],
  ...[2, 203.28, 340, 210, 333.28, 210, 325, 1, 210, 265],
  ...[2, 210, 256.72, 203.28, 250, 195, 250, 1, 55, 250],
  ...[2, 46.716, 250, 40, 256.72, 40, 265, 4],
];

describe("a path that is one of the four shapes, and its near miss", () => {
  it.each([
    ["a right-angled box", box(100, 50, 200, 80), "rect"],
    [
      "a box whose last side is not drawn back",
      box(9, 9, 90, 30).slice(0, -1),
      "rect",
    ],
    ["a circle", oval(100, 100, 40, 40), "ellipse"],
    ["an oval", oval(200, 100, 90, 30), "ellipse"],
    ["PowerPoint's rounded box", POWERPOINT_CORNERS, "roundRect"],
    [
      "a browser's rounded box",
      rounded([10, 10, 200, 60], [8, 8, 8, 8]),
      "roundRect",
    ],
    [
      "corners drawn as two curves each",
      rounded([10, 10, 200, 60], [12, 12, 12, 12], 2),
      "roundRect",
    ],
    ["a pill", rounded([10, 10, 200, 60], [30, 30, 30, 30]), "roundRect"],
  ])("%s", (_, path, geom) => {
    expect(outlineOf(path, PAGE, FILL)?.geom).toBe(geom);
  });

  it.each([
    [
      "a box pushed askew by 2 degrees",
      poly([100, 50], [300, 50], [302.8, 130], [102.8, 130]),
    ],
    ["four corners that cross", poly([0, 0], [90, 90], [90, 0], [0, 90])],
    ["five corners", poly([0, 0], [90, 0], [90, 40], [45, 60], [0, 40])],
    [
      "an egg, over half a point off an oval",
      oval(100, 100, 40, 40, KAPPA + 0.03),
    ],
    [
      "one corner rounder than the others",
      rounded([10, 10, 200, 60], [8, 8, 8, 14]),
    ],
    ["one square corner", rounded([10, 10, 200, 60], [10, 10, 10, 0])],
    [
      "corners cut straight",
      poly(
        ...([
          [18, 10],
          [202, 10],
          [210, 18],
          [210, 62],
          [202, 70],
          [18, 70],
          [10, 62],
          [10, 18],
        ] as Point[]),
      ),
    ],
    ["two boxes in one path", [...box(0, 0, 50, 50), ...box(60, 0, 50, 50)]],
    [
      "a frame: a box with a hole",
      [...box(0, 0, 50, 50), ...box(9, 9, 20, 20)],
    ],
    ["a small round dot, as letters and icons have", oval(50, 50, 5, 5)],
    ["no path at all", []],
  ])("not %s", (_, path) => {
    expect(outlineOf(path, PAGE, FILL)).toBeNull();
  });

  it("a box turned by 2 degrees is none; turned by a quarter it is one", () => {
    const two = turned(box(100, 50, 200, 80), 2);
    expect(outlineOf(two.path, two.m, FILL)).toBeNull();
    const quarter = turned(box(100, 50, 200, 80), 90);
    const got = outlineOf(quarter.path, quarter.m, FILL)!;
    expect(got.geom).toBe("rect");
    expect([got.x, got.y, got.width, got.height].map(Math.round)).toEqual([
      -130, 100, 80, 200,
    ]);
  });

  it("the outline is the path's: box, radius, and which way a line runs", () => {
    expect(outlineOf(POWERPOINT_CORNERS, PAGE, FILL)).toMatchObject({
      x: 40,
      y: 250,
      width: 170,
      height: 90,
      radius: expect.closeTo(15, 0),
    });
    const at = (...p: number[]) =>
      outlineOf([0, ...p.slice(0, 2), 1, ...p.slice(2)], PAGE, LINE);
    expect(at(10, 20, 110, 70)).toEqual({
      geom: "line",
      x: 10,
      y: 20,
      width: 100,
      height: 50,
    });
    // The page's y runs down, so this one goes up to the right.
    expect(at(110, 20, 10, 70)).toMatchObject({ geom: "line", rising: true });
    expect(at(10, 20, 110, 20)).toMatchObject({ height: 0 });
  });

  it("a line that is filled paints nothing PowerPoint would", () => {
    expect(outlineOf([0, 0, 0, 1, 90, 90], PAGE, FILL)).toBeNull();
  });

  it("three drawn sides of a box are no box when only stroked", () => {
    const open = box(0, 0, 90, 40).slice(0, -1);
    expect(outlineOf(open, PAGE, LINE)).toBeNull();
    expect(outlineOf(open, PAGE, { ...LINE, closes: true })?.geom).toBe("rect");
  });

  it("a curved shape is one from twelve points on", () => {
    const [ok, small] = [MIN_CURVED_SIDE / 2 + 0.1, MIN_CURVED_SIDE / 2 - 0.1];
    expect(outlineOf(oval(50, 50, ok, ok), PAGE, FILL)?.geom).toBe("ellipse");
    expect(outlineOf(oval(50, 50, small, small), PAGE, FILL)).toBeNull();
  });
});

describe("how far a point is from an outline", () => {
  const shape = { x: 0, y: 0, width: 100, height: 60 };
  it.each([
    [{ geom: "rect" as const, ...shape }, [110, 30], 10],
    [{ geom: "rect" as const, ...shape }, [50, 30], -30],
    [
      { geom: "roundRect" as const, ...shape, radius: 10 },
      [0, 0],
      10 * Math.SQRT2 - 10,
    ],
    [{ geom: "ellipse" as const, ...shape }, [100, 30], 0],
    [{ geom: "ellipse" as const, ...shape }, [50, 63], 3],
    [{ geom: "line" as const, ...shape, height: 0 }, [50, 4], 4],
  ])("%j from %j", (outline, point, want) => {
    expect(distanceTo(outline, point as [number, number])).toBeCloseTo(want, 1);
  });
});

describe("what the painter had set decides whether it is a shape", () => {
  const PLAIN: PathState = {
    ctm: PAGE,
    clip: [0, 0, 400, 300],
    clipShapes: [],
    fill: "336699",
    stroke: "AA0000",
    fillAlpha: 1,
    strokeAlpha: 1,
    lineWidth: 3,
    cap: "flat",
    join: "miter",
    miterLimit: 10,
    dash: [],
    normalBlend: true,
    indirect: false,
    patterned: false,
  };
  const BOTH: PathPaint = { ...FILL, strokes: true };
  const path = box(100, 50, 200, 80);
  const inkOf = (state: Partial<PathState>, paint = BOTH, p = path) =>
    inkOfPath(p, paint, { ...PLAIN, ...state }, [98, 48, 302, 132]);

  it("CONTROL: a plain box with a border is one shape", () => {
    expect(inkOf({}).shape).toEqual({
      geom: "rect",
      x: 100,
      y: 50,
      width: 200,
      height: 80,
      fill: { color: "336699", alpha: 1 },
      stroke: {
        color: "AA0000",
        alpha: 1,
        width: 3,
        cap: "flat",
        join: "miter",
        miterLimit: 10,
      },
    });
  });

  it.each<[string, Partial<PathState>]>([
    ["a gradient", { fill: null }],
    ["a gradient border", { stroke: null }],
    ["a pattern that can hold detail", { patterned: true, fill: null }],
    ["a dashed border", { dash: [4, 2] }],
    ["a blend mode", { normalBlend: false }],
    ["a mask or a group", { indirect: true }],
    ["a clip that cuts it", { clip: [0, 0, 200, 300] }],
    ["a pen wider one way than the other", { ctm: [1, 0, 0, 3, 0, 0] }],
    ["paint nobody can see", { fillAlpha: 0.01 }],
  ])("not with %s", (_, state) => {
    expect(inkOf(state).shape).toBeNull();
  });

  it("half clear stays half clear, and dashes of no length are a solid line", () => {
    expect(inkOf({ fillAlpha: 0.5 }).shape?.fill?.alpha).toBe(0.5);
    expect(inkOf({ dash: [0, 0] }).shape).not.toBeNull();
  });

  it("a gradient in a plain outline keeps its outline; a pattern does not", () => {
    expect(inkOf({ fill: null }).outline?.geom).toBe("rect");
    expect(inkOf({ fill: null, patterned: true }).outline).toBeNull();
  });

  it("a box and a level line are shortened to the clip, a slanted one is not", () => {
    const clip: PathState["clip"] = [0, 0, 200, 300];
    expect(inkOf({ clip }, FILL).shape).toMatchObject({ x: 100, width: 100 });
    const line = (y: number) => [0, 100, 60, 1, 300, y];
    expect(inkOf({ clip }, LINE, line(60)).shape).toMatchObject({
      geom: "line",
      width: 100,
    });
    expect(inkOf({ clip }, LINE, line(90)).shape).toBeNull();
    // Nor is one whose clip is not upright.
    const polys = [[0, 0, 400, 0, 0, 300]];
    expect(
      inkOf({ clipShapes: [{ polys, evenOdd: false }] }, FILL).shape,
    ).toBeNull();
  });

  it("a hairline is as wide as the page shows it", () => {
    expect(inkOf({ lineWidth: 0 }).shape?.stroke?.width).toBe(BOTH.minPen);
    expect(
      inkOf({ lineWidth: 2, ctm: [0.5, 0, 0, 0.5, 0, 0] }).shape?.stroke?.width,
    ).toBe(1);
  });

  it("an arrow's head is measured row by row, not by its box", () => {
    // Its tip reaches down to 112; at its left corner it ends at 100.
    const head = poly([90, 100], [102, 100], [96, 112]);
    const { parts } = inkOf({}, FILL, head);
    const at = (x: number, y: number) =>
      parts.some((b) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]);
    expect(at(96, 111)).toBe(true);
    expect(at(91, 111)).toBe(false);
  });
});
