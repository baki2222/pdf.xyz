// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  cropScene,
  gridErrors,
  gridScene,
  type Scene,
} from "@/tests/scan-scene";
import {
  WHOLE_PHOTO,
  cropRegion,
  isUsableCorners,
  isWholePhoto,
  straightenPixels,
  straightenedSize,
  turnCorners,
  type ScanCorners,
} from "./scan-perspective";
import { suggestCorners } from "./scan-page-edges";
import scanContent from "@/lib/tools/content/scan-to-pdf";

/**
 * Scan to PDF's corner straightening (audit scan-to-pdf#1), on a photo a
 * pinhole camera drew (`src/tests/scan-scene.ts`), so the mapping is checked
 * against real perspective and not against its own inverse.
 */

const q = (...n: number[]): ScanCorners =>
  [0, 1, 2, 3].map((i) => ({
    x: n[i * 2]!,
    y: n[i * 2 + 1]!,
  })) as unknown as ScanCorners;

const grayOf = (rgba: ArrayLike<number>) =>
  Uint8Array.from({ length: rgba.length / 4 }, (_, i) => rgba[i * 4]!);

const straighten = (scene: Scene, corners: ScanCorners) => {
  const size = straightenedSize(corners, scene.width, scene.height, 2400);
  const rgba = straightenPixels(
    scene.rgba,
    scene.width,
    scene.height,
    corners.map((p) => ({
      x: p.x * scene.width,
      y: p.y * scene.height,
    })) as unknown as ScanCorners,
    size.width,
    size.height,
  );
  return { ...size, gray: grayOf(rgba) };
};

describe("straightenPixels", () => {
  const scene = gridScene();

  it("makes the grid's lines straight, parallel and evenly spaced", () => {
    const page = straighten(scene, scene.corners);
    const { skew, off } = gridErrors(page.gray, page.width, page.height);
    // 0.15% of the page is about 2 px here.
    expect(skew).toBeLessThan(0.0015);
    expect(off).toBeLessThan(0.0025);
    // The desk is gone: every corner of the page is paper.
    for (const [x, y] of [
      [3, 3],
      [page.width - 4, 3],
      [page.width - 4, page.height - 4],
      [3, page.height - 4],
    ] as const)
      expect(page.gray[y * page.width + x]).toBeGreaterThan(200);
  });

  it("control: a plain rectangular crop of the same page leaves the lines leaning", () => {
    const xs = scene.corners.map((p) => p.x);
    const ys = scene.corners.map((p) => p.y);
    const [l, r, t, b] = [
      Math.min(...xs),
      Math.max(...xs),
      Math.min(...ys),
      Math.max(...ys),
    ];
    const page = straighten(scene, q(l, t, r, t, r, b, l, b));
    expect(gridErrors(page.gray, page.width, page.height).skew).toBeGreaterThan(
      0.02,
    );
  });

  it("with the corners at the photo's own corners, returns the photo's pixels", () => {
    const w = 5;
    const h = 4;
    const rgba = Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : (i * 7) % 256,
    );
    expect(
      straightenPixels(rgba, w, h, q(0, 0, w, 0, w, h, 0, h), w, h),
    ).toEqual(rgba);
  });
});

describe("sizes", () => {
  // The first version took the longer of each pair of sides, which made an
  // A4 page shot at 30 degrees a quarter too short (measured 2026-12-23).
  it.each([
    ["at 15 degrees", { tiltX: 15, tiltY: 0, spin: 2 }, 0.01],
    ["at 30 degrees", { tiltX: 30, tiltY: 0, spin: 5, away: 1.2 }, 0.01],
    ["from the side", { tiltX: 0, tiltY: 25, spin: -4, away: 1.2 }, 0.01],
    ["both ways", { tiltX: 28, tiltY: -18, away: 1.2 }, 0.01],
    ["a wider lens", { tiltX: 30, tiltY: 0, away: 1.2, lens: 0.65 }, 0.05],
    ["a longer lens", { tiltX: 30, tiltY: 0, away: 1.2, lens: 1 }, 0.07],
  ])("gives an A4 page its own proportions: %s", (_, angle, within) => {
    const scene = gridScene({ width: 300, height: 400, ...angle });
    const size = straightenedSize(scene.corners, 6000, 8000, 2400);
    const ratio = size.height / size.width;
    expect(Math.abs(ratio / (297 / 210) - 1)).toBeLessThan(within);
  });

  // Another lens is where the page's length comes out wrong, and the tool page
  // says by how much. As first written it said "a little" for what is a third
  // (review, 2026-12-23). A phone's 0.5x, 2x and 3x are 13, 52 and 77 mm in
  // 35 mm terms, whose frame is 43.27 mm across; a 4:3 photo is 1.25 of its
  // long side across, and the main camera's 26 mm gives the 0.75 assumed.
  const lensOf = (mm: number) => (mm * 1.25) / 43.27;
  const tooLong = (mm: number, tiltX: number) => {
    const angle = { tiltX, tiltY: 0, spin: 0, away: 1.2, lens: lensOf(mm) };
    const { corners } = gridScene({ width: 300, height: 400, ...angle });
    const size = straightenedSize(corners, 6000, 8000, 2400);
    return size.height / size.width / (297 / 210) - 1;
  };

  it("the tool page states how far off another lens is at 30 degrees", () => {
    expect(Math.abs(tooLong(26, 30))).toBeLessThan(0.01);
    const answer = scanContent.faqs.find((f) => /straighten it/.test(f.q))!.a;
    expect(answer).toContain("about a third too long");
    expect(Math.abs(tooLong(13, 30) - 1 / 3)).toBeLessThan(0.04);
    expect(answer).toContain("about a tenth too short");
    for (const zoom of [52, 77])
      expect(Math.abs(tooLong(zoom, 30) + 1 / 10)).toBeLessThan(0.025);
    // "From straight above, any lens gives the right shape."
    expect(answer).toContain("straight above");
    for (const mm of [13, 52, 77])
      expect(Math.abs(tooLong(mm, 0))).toBeLessThan(0.005);
  });

  it("a crop with square corners keeps its own shape exactly", () => {
    expect(
      straightenedSize(
        q(0.1, 0.2, 0.6, 0.2, 0.6, 0.9, 0.1, 0.9),
        1000,
        500,
        2400,
      ),
    ).toEqual({ width: 500, height: 350 });
  });

  it("caps the long side, and never enlarges", () => {
    expect(straightenedSize(WHOLE_PHOTO, 8000, 6000, 2400)).toEqual({
      width: 2400,
      height: 1800,
    });
    expect(straightenedSize(WHOLE_PHOTO, 80, 60, 2400)).toEqual({
      width: 80,
      height: 60,
    });
  });

  it("reads only the part of the photo the corners enclose, at the page's scale", () => {
    // A quarter of a 48 MP photo: not 192 MB of pixels.
    const region = cropRegion(
      q(0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75),
      8000,
      6000,
      2400,
    );
    expect(region.source).toEqual({
      x: 2000,
      y: 1500,
      width: 4000,
      height: 3000,
    });
    expect(region.width).toBe(2400);
    expect(region.height).toBe(1800);
    expect(region.corners[0]).toEqual({ x: 0, y: 0 });
    expect(region.corners[2]).toEqual({ x: 2400, y: 1800 });
  });
});

describe("corners that make no page are refused", () => {
  it("takes a square, a keystone and a small receipt", () => {
    expect(isUsableCorners(WHOLE_PHOTO)).toBe(true);
    expect(isUsableCorners(q(0.3, 0.1, 0.7, 0.1, 0.95, 0.9, 0.05, 0.9))).toBe(
      true,
    );
    expect(isUsableCorners(q(0.4, 0.4, 0.5, 0.4, 0.5, 0.6, 0.4, 0.6))).toBe(
      true,
    );
  });

  it.each([
    ["crossed", q(0.9, 0.1, 0.1, 0.1, 0.9, 0.9, 0.1, 0.9)],
    ["mirrored", q(1, 0, 0, 0, 0, 1, 1, 1)],
    ["dented", q(0, 0, 1, 0, 0.3, 0.3, 0, 1)],
    ["flattened to a line", q(0, 0, 1, 0, 1, 0.001, 0, 0.001)],
    ["tiny", q(0.5, 0.5, 0.52, 0.5, 0.52, 0.52, 0.5, 0.52)],
    ["outside the photo", q(-0.2, 0, 1, 0, 1, 1, 0, 1)],
    ["not numbers", q(Number.NaN, 0, 1, 0, 1, 1, 0, 1)],
  ])("refuses %s", (_, corners) => {
    expect(isUsableCorners(corners)).toBe(false);
  });

  it("refuses what is not four points at all (a damaged saved scan)", () => {
    for (const bad of [undefined, null, 4, "x", [], [{ x: 0, y: 0 }], {}])
      expect(isUsableCorners(bad)).toBe(false);
  });
});

describe("turnCorners", () => {
  it("a quarter turn clockwise moves each corner with the photo, and names them again from the top left", () => {
    const turned = turnCorners(q(0.1, 0.2, 0.9, 0.1, 0.8, 0.7, 0.2, 0.9), 1);
    // The photo's bottom left (0.2, 0.9) is now the top left.
    expect(turned[0].x).toBeCloseTo(0.1);
    expect(turned[0].y).toBeCloseTo(0.2);
    expect(turned[1].x).toBeCloseTo(0.8);
    expect(turned[1].y).toBeCloseTo(0.1);
    expect(isUsableCorners(turned)).toBe(true);
  });

  it("turned and turned back, for every turn, is where it began", () => {
    const from = q(0.1, 0.2, 0.9, 0.1, 0.8, 0.7, 0.2, 0.9);
    for (const n of [0, 1, 2, 3] as const) {
      const back = turnCorners(turnCorners(from, n), ((4 - n) % 4) as 0);
      back.forEach((p, i) => {
        expect(p.x).toBeCloseTo(from[i]!.x);
        expect(p.y).toBeCloseTo(from[i]!.y);
      });
    }
  });

  it("knows the whole photo, whichever way it is turned", () => {
    expect(isWholePhoto(WHOLE_PHOTO)).toBe(true);
    expect(isWholePhoto(turnCorners(WHOLE_PHOTO, 3))).toBe(true);
    expect(isWholePhoto(q(0.01, 0, 1, 0, 1, 1, 0, 1))).toBe(false);
  });
});

describe("suggestCorners", () => {
  const suggestFor = (scene: Scene) =>
    suggestCorners(scene.rgba, scene.width, scene.height);

  it.each([
    ["the default angle", {}],
    ["nearly straight above", { tiltX: 4, tiltY: 3, spin: -2 }],
    ["turned on the desk", { spin: 24, away: 1.35 }],
    ["tilted the other way", { tiltX: -24, tiltY: 20, spin: -9, away: 1.35 }],
  ])("finds the page close to where it is: %s", (_, angle) => {
    const scene = gridScene({ width: 240, height: 320, ...angle });
    // Health: the whole sheet is in the photo.
    for (const p of scene.corners.flatMap((c) => [c.x, c.y]))
      expect(Math.abs(p - 0.5)).toBeLessThan(0.49);
    const found = suggestFor(scene);
    expect(found).not.toBeNull();
    found!.forEach((p, i) => {
      expect(Math.abs(p.x - scene.corners[i]!.x)).toBeLessThan(0.02);
      expect(Math.abs(p.y - scene.corners[i]!.y)).toBeLessThan(0.02);
    });
  });

  // Lines ruled to the paper's edges cut it into separate light patches; the
  // served build suggested a part of the page for it (e2e, 2026-12-23).
  it("finds the whole page when lines run right across it", () => {
    const scene = gridScene({ width: 480, height: 640, away: 1.25 });
    const found = suggestFor(scene);
    expect(found).not.toBeNull();
    found!.forEach((p, i) => {
      expect(Math.abs(p.x - scene.corners[i]!.x)).toBeLessThan(0.01);
      expect(Math.abs(p.y - scene.corners[i]!.y)).toBeLessThan(0.01);
    });
  });

  // The corners were first held to the photo's edges one by one: applied, that
  // cut a wedge off the page, and the lines still leaned (review, 2026-12-23).
  it.each([
    ["the right one", { away: 0.8, spin: 20, tiltX: 3, tiltY: 3 }],
    ["one, turned further", { away: 0.85, spin: 25, tiltX: 3, tiltY: 3 }],
    ["one, from an angle", { away: 0.85, spin: 12, tiltX: 20, tiltY: 5 }],
    ["three", { away: 0.75, spin: -15, tiltX: 10, tiltY: 0 }],
    ["all", { away: 0.7, spin: 10, tiltX: 3, tiltY: 3 }],
  ])("suggests nothing when a corner is outside the photo: %s", (_, angle) => {
    const scene = gridScene({ width: 240, height: 320, ...angle });
    // Health: a corner is outside, by more than the search's own error.
    const beyond = scene.corners.flatMap((c) => [c.x, c.y]);
    expect(Math.max(...beyond.map((v) => Math.abs(v - 0.5)))).toBeGreaterThan(
      0.52,
    );
    expect(suggestFor(scene)).toBeNull();
  });

  // The photo's own edge closed the shape: two handles sat on it, where the
  // page has no corners, and applied, the lines fanned out (second review,
  // 2026-12-23).
  it.each(["left", "top", "right", "bottom"] as const)(
    "suggests nothing when the page runs off the photo's %s, and finds it when it stops short",
    (side) => {
      for (const spin of [0, 7, -12]) {
        const angle = { tiltX: 5, tiltY: -4, spin, away: 1.15 };
        const scene = gridScene({ width: 240, height: 320, ...angle });
        const across = side === "left" || side === "right";
        const at = scene.corners.map((p) => (across ? p.x : p.y));
        const [from, to] = [Math.min(...at), Math.max(...at)];
        const near = side === "left" || side === "top";
        const cutAt = (share: number) =>
          suggestFor(
            cropScene(scene, {
              [side]: near
                ? from + share * (to - from)
                : to - share * (to - from),
            }),
          );
        // Health: the crop is not what stops it, only the page's missing side.
        expect(cutAt(-0.05), `whole, spin ${spin}`).not.toBeNull();
        for (const share of [0.05, 0.1, 0.3])
          expect(cutAt(share), `${share} cut, spin ${spin}`).toBeNull();
      }
    },
  );

  // A strip of desk thinner than the step check looks across was read as no
  // desk at all, and the whole suggestion was dropped (third review,
  // 2026-12-23).
  it.each(["left", "top", "right", "bottom"] as const)(
    "finds a page with only a thin strip of desk at the photo's %s, and nothing when it is turned across that edge",
    (side) => {
      const across = side === "left" || side === "right";
      const near = side === "left" || side === "top";
      const cut = (spin: number, strip: number) => {
        const angle = { tiltX: 0, tiltY: 0, spin, away: 1.15 };
        const scene = gridScene({ width: 240, height: 320, ...angle });
        const at = scene.corners.map((p) => (across ? p.x : p.y));
        const px = strip / (across ? 240 : 320);
        return cropScene(scene, {
          [side]: near ? Math.min(...at) - px : Math.max(...at) + px,
        });
      };
      for (const strip of [1, 2, 3, 4]) {
        const scene = cut(0, strip);
        const found = suggestFor(scene);
        expect(found, `${strip} px`).not.toBeNull();
        // The strip itself may be taken for paper, and no more than it.
        found!.forEach((p, i) => {
          const { x, y } = scene.corners[i]!;
          expect(Math.abs(p.x - x) * scene.width).toBeLessThan(strip + 1);
          expect(Math.abs(p.y - y) * scene.height).toBeLessThan(strip + 1);
        });
      }
      // Desk along part of the side only: the page leaves the photo there.
      for (const spin of [-3, 3])
        expect(suggestFor(cut(spin, -3)), `turned ${spin}`).toBeNull();
    },
  );

  // Not wanted, but true, and the guide says it: the reader checks.
  it("a soft shadow is not taken for an edge; a hard, dark one is", () => {
    const shaded = (dark: number, soft: number) => {
      const scene = gridScene({
        width: 240,
        height: 320,
        ...{ tiltX: 5, tiltY: 0, spin: 0, away: 1.3 },
      });
      for (let i = 0; i < scene.rgba.length; i += 1) {
        const into = ((i >> 2) % 240) - 125;
        const depth = Math.min(1, Math.max(0, into / soft));
        if (i % 4 !== 3) scene.rgba[i]! *= 1 - (1 - dark) * depth;
      }
      return suggestFor(scene)![1].x - scene.corners[1]!.x;
    };
    expect(Math.abs(shaded(0.8, 1))).toBeLessThan(0.02);
    expect(Math.abs(shaded(0.7, 60))).toBeLessThan(0.02);
    expect(shaded(0.55, 1)).toBeLessThan(-0.15);
  });

  const flat = (w: number, h: number, at: (x: number, y: number) => number) =>
    Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) =>
      i % 4 === 3 ? 255 : at((i >> 2) % w, Math.floor((i >> 2) / w)),
    );

  it("suggests nothing when it is not sure", () => {
    // A page on a desk of almost its own brightness.
    expect(suggestFor(gridScene({ width: 240, height: 320, desk: 222 }))).toBe(
      null,
    );
    // The page fills the photo: text on paper, no desk.
    expect(
      suggestCorners(
        flat(240, 320, (x, y) => (y % 16 < 4 && x > 20 && x < 220 ? 40 : 230)),
        240,
        320,
      ),
    ).toBeNull();
    // Light falling away across the paper is not an edge.
    expect(
      suggestCorners(
        flat(240, 320, (x) => 80 + (x / 240) * 160),
        240,
        320,
      ),
    ).toBeNull();
    // A bright round lamp is not a page.
    expect(
      suggestCorners(
        flat(240, 320, (x, y) =>
          Math.hypot(x - 120, y - 160) < 80 ? 240 : 60,
        ),
        240,
        320,
      ),
    ).toBeNull();
    // A box of light: found when it is a page's size and brightness, and
    // not when it is a business card's size, a bright frame around something
    // dark, or hardly lighter than the desk.
    const box =
      (half: number, light = 230, desk = 90, hole = 0) =>
      (x: number, y: number) => {
        const out = Math.max(Math.abs(x - 120) / 3, Math.abs(y - 160) / 4);
        return out < half && out >= hole ? light : desk;
      };
    const of = (at: (x: number, y: number) => number) =>
      suggestCorners(flat(240, 320, at), 240, 320);
    expect(of(box(30))).not.toBeNull();
    expect(of(box(9))).toBeNull();
    expect(of(box(30, 230, 90, 26))).toBeNull();
    expect(of(box(30, 228, 200))).toBeNull();
    // One flat colour.
    expect(
      suggestCorners(
        flat(24, 32, () => 128),
        24,
        32,
      ),
    ).toBeNull();
  });
});
