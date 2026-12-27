import { describe, expect, it } from "vitest";
import {
  glyphsByRun,
  insideRun,
  type Mat,
  type RunGeometry,
  type SeenGlyph,
} from "./page-content";

/**
 * Which glyphs a run is made of is asked for every run of a page. The glyphs
 * are sorted by place for that, so that a page with thousands of runs is not
 * read once for each. The answer has to be the one that reading all of them
 * gives.
 */

/** Every glyph asked about every run: the rule itself. */
function byReadingAll(glyphs: readonly SeenGlyph[], run: RunGeometry) {
  const [a, b, c, d, e, f] = run.transform;
  const det = a * d - b * c;
  const starts = new Set<object>();
  for (const { from, goes, stretch } of glyphs) {
    const [x, y] = [from.x - e, from.y - f];
    const along = (d * x - c * y) / det;
    const up = (a * y - b * x) / det;
    if (goes !== "alone" && Math.abs(along) <= 0.1 && Math.abs(up) <= 0.1)
      starts.add(stretch);
  }
  const out: SeenGlyph[] = [];
  let last = false;
  for (const g of glyphs) {
    const taken: boolean =
      g.goes === "with the last"
        ? last
        : (g.goes !== "no width" || run.width === 0) &&
          (starts.size === 0 || starts.has(g.stretch)) &&
          insideRun(run, g.x, g.y);
    if (g.goes !== "alone") last = taken;
    if (taken) out.push(g);
  }
  return out;
}

/** The same numbers every time. */
function numbers(seed: number) {
  let s = seed;
  return (from: number, to: number) => {
    s = (s * 48271) % 2147483647;
    return from + (s / 2147483647) * (to - from);
  };
}

describe("glyphsByRun", () => {
  it("gives a run the glyphs that reading all of them gives it", () => {
    const pick = numbers(7);
    const goes = ["by place", "with the last", "alone", "no width"] as const;
    let taken = 0;
    for (let page = 0; page < 60; page++) {
      const stretches = Array.from({ length: 12 }, () => ({}));
      const glyphs: SeenGlyph[] = [];
      const runs: RunGeometry[] = [];
      for (const stretch of stretches) {
        const angle = page % 3 === 0 ? pick(0, 7) : 0;
        const size = pick(2, 40);
        const flip = page % 5 === 0 ? -1 : 1;
        const [cos, sin] = [Math.cos(angle) * size, Math.sin(angle) * size];
        const [e, f] = [pick(-300, 900), pick(-300, 900)];
        const transform: Mat = [cos, sin, -sin * flip, cos * flip, e, f];
        const at = (u: number, v: number) => ({
          x: e + u * cos - v * sin * flip,
          y: f + u * sin + v * cos * flip,
        });
        const count = Math.round(pick(1, 9));
        for (let i = 0; i < count; i++)
          glyphs.push({
            ...at(i * 0.5 + 0.25, pick(-0.4, 1)),
            from: at(i * 0.5, 0),
            goes: goes[Math.max(0, Math.floor(pick(-6, 4)))]!,
            stretch,
          });
        runs.push({ transform, width: count * 0.5 * size });
        runs.push({ transform, width: 0 });
        // One that starts where no stretch does.
        runs.push({
          transform: [cos, sin, -sin * flip, cos * flip, e + size / 3, f],
          width: size,
        });
      }
      const of = glyphsByRun(glyphs, (g) => g);
      for (const run of runs) {
        const own = of(run);
        taken += own.length;
        expect(own).toEqual(byReadingAll(glyphs, run));
        own.forEach((g, i) => expect(g).toBe(byReadingAll(glyphs, run)[i]));
      }
    }
    expect(taken).toBeGreaterThan(1000);
  });

  it("gives no glyph to a run whose matrix has no inverse", () => {
    const g: SeenGlyph = {
      x: 0,
      y: 0,
      from: { x: 0, y: 0 },
      goes: "by place",
      stretch: {},
    };
    const flat: RunGeometry = { transform: [1, 0, 1, 0, 0, 0], width: 1 };
    expect(glyphsByRun([g], (x) => x)(flat)).toEqual([]);
  });

  it("looks at the glyphs near a run, not at all of the page", () => {
    let looks = 0;
    const count = 2000;
    const place = (i: number) => [(i % 40) * 30, Math.floor(i / 40) * 30];
    const glyphs = Array.from({ length: count }, (_, i): SeenGlyph => {
      const [e, f] = place(i) as [number, number];
      return {
        get x() {
          looks++;
          return e + 3;
        },
        y: f + 3,
        from: { x: e, y: f },
        goes: "by place",
        stretch: {},
      };
    });
    const of = glyphsByRun(glyphs, (g) => g);
    for (let i = 0; i < count; i++) {
      const [e, f] = place(i) as [number, number];
      expect(of({ transform: [10, 0, 0, 10, e, f], width: 6 })).toHaveLength(1);
    }
    expect(looks).toBeLessThan(count * 10);
  });

  describe("with the text of the run", () => {
    // Two letters of half an em from each start, and a mark that ends them.
    const word = (e: number): (SeenGlyph & { text: string })[] => {
      const stretch = {};
      return [..."abc"].map((text, i) => ({
        x: e + i * 5 + 2,
        y: 3,
        from: { x: e + i * 5, y: 0 },
        goes: "by place" as const,
        stretch,
        text,
      }));
    };
    const texts = (own: { text: string }[]) => own.map((g) => g.text).join("");
    const run = (str: string): RunGeometry => ({
      transform: [10, 0, 0, 10, 0, 0],
      width: 4,
      str,
    });

    it("takes all its letters, however short pdf.js says it is", () => {
      const of = glyphsByRun(
        word(0),
        (g) => g,
        (g) => g.text,
      );
      expect(texts(of(run("abc")))).toBe("abc");
      expect(texts(of(run("ab")))).toBe("ab");
      // Turned round, as pdf.js gives a line that runs to the left.
      expect(texts(of(run("cba")))).toBe("abc");
      // Not its letters: only what its width holds.
      expect(texts(of(run("abd")))).toBe("a");
      expect(texts(of({ ...run("abc"), str: undefined }))).toBe("a");
    });

    it("does not spell out a pile of copies", () => {
      const pile = Array.from({ length: 400 }, () => word(0)).flat();
      let read = 0;
      const of = glyphsByRun(
        pile,
        (g) => g,
        (g) => {
          read++;
          return g.text;
        },
      );
      for (let i = 0; i < 400; i++) expect(of(run("abc"))).toHaveLength(400);
      expect(read).toBe(0);
    });
  });
});
