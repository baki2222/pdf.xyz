// @native-canvas
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cairoFont,
  chromeFont,
  dvipsFont,
  dvipsScale,
  matplotlibFont,
  ownUnitPdf,
  pdftexFont,
  type OwnFont,
  type OwnRun,
} from "@/tests/own-unit-pdfs";
import { readDrawnGlyphs } from "../pdf-text/drawn-glyphs";
import { scanPdfPages, type ScannedRun } from "./page-scan";

/**
 * Words in a font with units of its own keep the size, weight and slant they
 * have on the page. Until 2026-12-27 such a font was read as if it had 1,000
 * units: Chrome's own bold at 24 pt was 11.7 pt and not bold, a page of LaTeX's
 * bitmap letters 120 pt.
 */
const runsOf = async (bytes: Uint8Array): Promise<ScannedRun[]> => {
  const { pages } = await scanPdfPages(bytes);
  return pages.flatMap((p) =>
    p.items.flatMap((i) => (i.kind === "text" ? i.runs : [])),
  );
};
const one = async (run: Partial<OwnRun> & Pick<OwnRun, "font">) => {
  const runs = await runsOf(
    await ownUnitPdf([{ text: "Hamburg", size: 12, x: 60, y: 700, ...run }]),
  );
  expect(runs.map((r) => r.text)).toEqual([run.text ?? "Hamburg"]);
  return runs[0]!;
};

describe("the size a person would name", () => {
  const SIZES = [5, 8, 10, 12, 17.28, 24];
  const TEXTS = ["Hamburg", "average", "QUARTERLY", "1984"];
  const makers: [string, (size: number) => Omit<OwnRun, "text" | "x" | "y">][] =
    [
      ["Chrome", (size) => ({ font: chromeFont(), size })],
      ["pdfTeX", (size) => ({ font: pdftexFont(size), size })],
      ["pdfTeX, 300 dpi", (size) => ({ font: pdftexFont(size, 300), size })],
      [
        "dvips",
        (size) => ({ font: dvipsFont(size), size: 1, matrix: dvipsScale() }),
      ],
      [
        "dvips, 1200 dpi",
        (size) => ({
          font: dvipsFont(size, 1200),
          size: 1,
          matrix: dvipsScale(1200),
        }),
      ],
      ["cairo", (size) => ({ font: cairoFont(), size })],
      [
        "cairo, size in the matrix",
        (size) => ({ font: cairoFont(), size: 1, matrix: [size, 0, 0, size] }),
      ],
      ["Matplotlib", (size) => ({ font: matplotlibFont(), size })],
    ];
  it.each(makers)("%s", async (_, how) => {
    for (const size of SIZES)
      for (const text of TEXTS) {
        const got = (await one({ ...how(size), text })).size;
        expect(
          Math.abs(got / size - 1),
          `${text} ${size}: ${got}`,
        ).toBeLessThan(0.05);
      }
  });

  it("a maker who says it is believed to the last digit", async () => {
    // A face with letters half as high as others at the same size.
    const font = { ...chromeFont(), units: 2048 * 0.5 };
    expect((await one({ font, text: "HAMBURG" })).size).toBe(12);
  });

  it("without a box the letters' own drawing is measured", async () => {
    for (const font of [
      { ...dvipsFont(12), noBounds: true },
      { ...dvipsFont(12), noBounds: true, bitmap: false },
    ])
      expect(
        (await one({ font, size: 1, matrix: dvipsScale() })).size,
      ).toBeCloseTo(12, 0);
  });

  it("the judge of the gaps between letters has the same size", async () => {
    const bytes = await ownUnitPdf([
      { text: "Hamburg", font: chromeFont(), size: 24, x: 60, y: 700 },
      {
        text: "average",
        font: dvipsFont(12),
        size: 1,
        matrix: dvipsScale(),
        x: 60,
        y: 600,
      },
    ]);
    const sizes: number[] = [];
    await readDrawnGlyphs(
      bytes,
      [{ pageNumber: 1, width: 595, height: 842 }],
      Date.now() + 60_000,
      async (_, glyphs) => {
        for (const g of glyphs ?? []) if (g) sizes.push(g.size);
      },
    );
    expect(sizes).toHaveLength(14);
    for (const s of sizes.slice(0, 7)) expect(s).toBeCloseTo(24, 5);
    for (const s of sizes.slice(7)) expect(Math.abs(s - 12)).toBeLessThan(0.6);
  });
});

describe("the weight and the slant", () => {
  const plain = { bold: false, italic: false };
  const looks = async (font: OwnFont, more: Partial<OwnRun> = {}) => {
    const { bold, italic } = await one({ font, ...more });
    return { bold, italic };
  };

  it("control: a plain font is neither", async () => {
    expect(await looks(chromeFont())).toEqual(plain);
    const says = { name: "AAAAAA+Sample", weight: 500, angle: 0 };
    expect(await looks(chromeFont({ says }))).toEqual(plain);
  });

  it("a bold drawn by going round the outlines, whatever the file says", async () => {
    const says = { name: "AAAAAA+Sample", weight: 400 };
    expect(await looks(chromeFont({ wentRound: true, says }))).toEqual({
      bold: true,
      italic: false,
    });
  });

  it("the weight in the descriptor, from 600", async () => {
    for (const [weight, bold] of [
      [500, false],
      [600, true],
      [700, true],
    ] as const)
      expect(
        (await looks(chromeFont({ says: { name: "AAAAAA+Sample", weight } })))
          .bold,
      ).toBe(bold);
    const flags = 4 | (1 << 18);
    expect(
      (await looks(chromeFont({ says: { name: "AAAAAA+Sample", flags } })))
        .bold,
    ).toBe(true);
  });

  it("a slant in the text matrix, in the outlines, or in the descriptor", async () => {
    const slant = { bold: false, italic: true };
    const leaning = await one({
      font: chromeFont(),
      matrix: [1, 0, 0.25, 1],
    });
    expect(leaning).toMatchObject(slant);
    // As high as beside it: not the length of its leaning upright.
    expect(leaning.size).toBeCloseTo(12, 6);
    expect(await looks(chromeFont({ lean: 0.3 }))).toEqual(slant);
    expect(await looks({ ...cairoFont(), lean: 0.3 })).toEqual(slant);
    expect(
      await looks(chromeFont({ says: { name: "AAAAAA+S", angle: -12 } })),
    ).toEqual(slant);
  });

  it("a slant to the left, or a mirrored line, is not italic", async () => {
    expect(await looks(chromeFont({ lean: -0.3 }))).toEqual(plain);
    expect(await looks(chromeFont(), { matrix: [1, 0, -0.25, 1] })).toEqual(
      plain,
    );
  });

  it("the family of the descriptor, and the class of its letters", async () => {
    const font = chromeFont({
      mono: true,
      says: { name: "AAAAAA+TrebuchetMS", family: "Harbour Sans" },
    });
    expect(await one({ font, text: "mill" })).toMatchObject({
      family: "Harbour Sans",
      fontClass: "mono",
    });
  });

  it("two fonts of one name that disagree: only their shapes speak", async () => {
    const font = (weight: number) =>
      chromeFont({ says: { name: "AAAAAA+Sample", family: "Sample", weight } });
    const runs = await runsOf(
      await ownUnitPdf([
        { text: "Hamburg", font: font(400), size: 12, x: 60, y: 700 },
        { text: "Hamburg", font: font(700), size: 12, x: 60, y: 600 },
        { text: "Hamburgs", font: font(700), size: 12, x: 60, y: 500 },
      ]),
    );
    expect(runs.map((r) => [r.family, r.bold])).toEqual([
      ["Sample", false],
      ["Sample", false],
      ["Sample", true],
    ]);
  });
});

/** Printed by Chrome on Linux, whose machine had only a regular Noto Sans. */
describe("a page Chrome printed with bold of its own", () => {
  it("the headings and the bold words, and nothing else", async () => {
    const runs = await runsOf(
      new Uint8Array(
        readFileSync(
          join(
            process.cwd(),
            "src/tests/fixtures/paragraphs/chrome-report.pdf",
          ),
        ),
      ),
    );
    expect(
      runs.filter((r) => r.bold).map((r) => [r.text, Math.round(r.size)]),
    ).toEqual([
      ["Library roof repairs", 15],
      ["What we found", 15],
      ["one rafter near the chimney", 11],
      ["What it would cost", 15],
      ["What we suggest", 15],
    ]);
    expect(runs.length).toBeGreaterThan(30);
    expect(runs.some((r) => r.italic)).toBe(false);
  });
});
