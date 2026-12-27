/**
 * What stands behind a place of the page (`./page-grounds`, 2026-12-27): what
 * the engine's own test (`./docx-paper.engine.test.ts`) cannot draw.
 */
import { describe, expect, it } from "vitest";
import { GROUND_WORK, pageGrounds, type GroundElement } from "./page-grounds";
import type { ScannedTextLine } from "./page-scan";

const BOX = [0, 0, 100, 100] as const;
const text = (color: string, op = 1e9): GroundElement => ({
  kind: "text",
  op,
  box: BOX,
  line: { runs: [{ text: "word", color }] } as unknown as ScannedTextLine,
});
/** pdf.js's own path data: move, three lines, close. */
const SQUARE = [0, 0, 0, 1, 100, 0, 1, 100, 100, 1, 0, 100, 4];
const fill = (op: number, color: string, alpha = 1): GroundElement => ({
  kind: "vector",
  op,
  box: BOX,
  filled: {
    data: SQUARE,
    ctm: [1, 0, 0, 1, 0, 0],
    evenOdd: false,
    color,
    alpha,
    clips: () => [],
  },
});
const image = (op: number): GroundElement => ({ kind: "image", op, box: BOX });
const seen = (...elements: GroundElement[]) =>
  pageGrounds([...elements, text("FFFFFF")]).at(50, 50, 1e9).color;

describe("the ground behind a place", () => {
  it("is white paper, or the last solid thing painted", () => {
    expect(seen()).toBe("FFFFFF");
    expect(seen(fill(1, "112233"), fill(2, "445566"))).toBe("445566");
  });

  it("is not known on a picture, until something solid covers it", () => {
    expect(seen(fill(1, "112233"), image(2))).toBeNull();
    expect(seen(image(1), fill(2, "445566"))).toBe("445566");
    expect(seen(image(1), fill(2, "445566", 0.5))).toBeNull();
  });

  it("is not a shape that is only stroked, nor one inside a mask", () => {
    const only = { kind: "vector", op: 2, box: BOX } as const;
    expect(seen(fill(1, "112233"), { ...only, strokedOnly: true })).toBe(
      "112233",
    );
    expect(seen(fill(1, "112233"), { ...image(2), inMask: true })).toBe(
      "112233",
    );
    expect(
      seen(fill(1, "112233"), { ...fill(2, "000000"), masked: true }),
    ).toBe(null);
  });

  it("is not looked for on a page whose words can all be seen", () => {
    const grounds = pageGrounds([fill(1, "112233"), text("000000")]);
    expect(grounds.hasUnseenWords).toBe(false);
  });

  it("ends its work: past the page's share nothing is known", () => {
    // Shapes that are seen through, so each one is asked.
    const many = Array.from({ length: 2000 }, (_, k) =>
      fill(k, "112233", 0.01),
    );
    const grounds = pageGrounds([...many, text("FFFFFF")]);
    expect(grounds.at(50, 50, 1e9).color).not.toBeNull();
    // At least one step for every shape, at every place.
    let places = 0;
    while (grounds.at(50, 50, 1e9).color !== null) places += 1;
    expect(places).toBeGreaterThan(0);
    expect(places).toBeLessThanOrEqual(GROUND_WORK / many.length);
  });
});
