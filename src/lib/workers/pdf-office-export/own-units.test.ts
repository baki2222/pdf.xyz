// @native-canvas
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as pdfLib from "pdf-lib";
import { describe, expect, it } from "vitest";
import { ownFacts } from "@/lib/pdf/own-unit-facts";
import { shapeOf } from "@/lib/pdf/own-unit-fonts";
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
import { familyOf, scanPdfPages, type ScannedRun } from "./page-scan";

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

  // Review of 2026-12-27: each of these was larger or smaller than before the
  // letters were asked, or a hundredth of its size.
  it("letters that say nothing sensible are outvoted by their widths", async () => {
    const thousand = matplotlibFont();
    const odd: [string, OwnFont][] = [
      ["bars six times the size", { ...thousand, reach: [0, 6] }],
      ["a box of one unit", { ...thousand, box: [0, 0, 1, 1] }],
      ["a box as large as a sheet", { ...thousand, box: [0, -9e4, 9e4, 9e4] }],
      ["bars in units of the size", { ...cairoFont(), reach: [0, 2.4] }],
    ];
    for (const [what, font] of odd)
      expect((await one({ font, text: "HARBOUR 12" })).size, what).toBeCloseTo(
        12,
      );
    // In pixels neither is 1: the widths are nearer than such a box.
    const wrong = { ...dvipsFont(12), box: [0, 0, 5e4, 5e4] } as OwnFont;
    const { size } = await one({ font: wrong, size: 1, matrix: dvipsScale() });
    expect(size).toBeGreaterThan(9);
    expect(size).toBeLessThan(16);
  });

  it("letters that hang below the line are measured downwards", async () => {
    // Large signs of arithmetic, under the codes of letters.
    const signs = { ...pdftexFont(12), reach: [-1.1, 0.02] } as OwnFont;
    expect((await one({ font: signs, text: "PXR" })).size).toBe(12);
    // Turned by the font, and back by the text.
    const { units } = dvipsFont(12);
    const font = { ...dvipsFont(12), matrix: [1, -1], headUp: true } as OwnFont;
    const turned = await one({ font, size: 1, matrix: [0.12, 0, 0, -0.12] });
    expect(units).toBe(100);
    expect(Math.abs(turned.size - 12)).toBeLessThan(0.6);
  });

  it("a font of points or brackets alone is not a hundredth of its size", async () => {
    for (const text of ["...", "..", ","]) {
      const run = { font: dvipsFont(12), text, size: 1, matrix: dvipsScale() };
      const { size } = await one(run);
      expect(size, text).toBeGreaterThan(7);
      expect(size, text).toBeLessThan(18);
      expect((await one({ font: chromeFont(), text })).size).toBe(12);
    }
  });

  it("letters that a matrix makes flat are not seen, and not text", async () => {
    const flat = { ...matplotlibFont(), matrix: [0.001, 0] } as OwnFont;
    const page = (font: OwnFont) =>
      ownUnitPdf([{ text: "Hamburg", font, size: 12, x: 60, y: 700 }]);
    expect(await runsOf(await page(flat))).toEqual([]);
    expect(await runsOf(await page(matplotlibFont()))).toHaveLength(1);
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

  it("a slant to the left is not italic, mirrored or not", async () => {
    expect(await looks(chromeFont({ lean: -0.3 }))).toEqual(plain);
    for (const matrix of [
      [1, 0, -0.25, 1],
      [-1, 0, 0.25, 1],
      [1, 0, -0.25, -1],
      [1, 0, 0, -1],
    ] as const)
      expect(await looks(chromeFont(), { matrix: [...matrix] })).toEqual(plain);
  });

  it("an italic seen in a mirror is one, and no larger", async () => {
    for (const matrix of [
      [-1, 0, -0.25, 1],
      [1, 0, 0.25, -1],
    ] as const) {
      const run = await one({ font: chromeFont(), matrix: [...matrix] });
      expect(run).toMatchObject({ bold: false, italic: true });
      expect(run.size).toBeCloseTo(12, 6);
    }
  });

  it("a slant in the font's own matrix", async () => {
    const italic = async (skew: number) =>
      (await looks({ ...matplotlibFont(), skew })).italic;
    expect(await italic(0.00025)).toBe(true);
    expect(await italic(0)).toBe(false);
    expect(await italic(-0.00025)).toBe(false);
  });

  // Of a stroke thinner than the pen the inner line comes out on its far side:
  // Kunstler Script and Parchment, as Chrome 149 draws them bold.
  it("a bold of hair strokes, whose inner line lies outside", async () => {
    const hair = chromeFont({ wentRound: true, hair: true });
    expect((await looks(hair)).bold).toBe(true);
    // Two outlines and one apart from them are no such thing.
    const apart = chromeFont({ wentRound: true, innerOff: 0.1 });
    expect((await looks(apart)).bold).toBe(false);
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

  it("one line has one typeface: a family is spelled as its plain words' is", async () => {
    // Chrome's plain font has only this name, and its bold the family as well.
    const name = "AAAAAA+GillSansMT";
    const plainWords = familyOf(name);
    const font = chromeFont({ says: { name, family: "Gill Sans MT" } });
    expect((await one({ font })).family).toBe(plainWords);
  });

  it("a family given as a list, or with signs that are no letters", async () => {
    for (const [family, read] of [
      ["Georgia, serif", "Georgia"],
      ['"Segoe UI"', "Segoe UI"],
      ["Geo\u0001rgia", "Georgia"],
      [" , ", "Sample"],
    ] as const) {
      const says = { name: "AAAAAA+Sample", family };
      expect((await one({ font: chromeFont({ says }) })).family).toBe(read);
    }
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

/**
 * What a crafted page may cost, counted and not timed: until the review of
 * 2026-12-27 each outline of a glyph was held against each other one, and each
 * piece of text went through every glyph's name again.
 */
describe("a page of many outlines, glyphs and pieces costs no more for it", () => {
  const OPS = { constructPath: 1 } as unknown as Parameters<typeof shapeOf>[2];
  const square = (at: number, by: number) => [
    ...[0, at - by, -by, 1, at - by, 700 + by],
    ...[1, at + 500 + by, 700 + by, 1, at + 500 + by, -by],
  ];
  const glyphOf = (
    letters: number,
    pens: readonly number[] = [16, 0, -16],
  ) => ({
    fnArray: [1],
    argsArray: [
      [
        0,
        [
          Array.from({ length: letters }, (_, i) =>
            pens.flatMap((by) => square(i * 600, by)),
          ).flat(),
        ],
      ],
    ],
  });
  const bold = (glyphs: ReturnType<typeof glyphOf>[]) =>
    shapeOf(
      {
        fontMatrix: [1 / 1024, 0, 0, 1 / 1024, 0, 0],
        charProcOperatorList: Object.fromEntries(Object.entries(glyphs)),
      },
      1,
      OPS,
    )?.bold;

  it("the outer line of two is not the inner one as well", () => {
    const [path] = glyphOf(1, [12, 0]).argsArray[0]![1] as number[][];
    const two = {
      fnArray: [1],
      argsArray: [[0, [[...path!, ...square(900, 0)]]]],
    };
    const three = {
      fnArray: [1],
      argsArray: [[0, [[...path!, ...square(0, -12)]]]],
    };
    expect(bold([two])).toBe(false);
    expect(bold([three])).toBe(true);
  });

  it("a glyph of thousands of outlines is not judged, the others are", () => {
    // Plain glyphs outvote the one made bold; as many as a sign can have.
    expect(bold([glyphOf(1), glyphOf(60, [0]), glyphOf(60, [0])])).toBe(false);
    // These say nothing, and each outline is not held against each other.
    const huge = glyphOf(5_000, [0]);
    expect(bold([glyphOf(1), huge, huge])).toBe(true);
    // The most complex signs, twenty strokes made bold, are judged.
    expect(bold([glyphOf(20)])).toBe(true);
  });

  it("the names of a font's glyphs are gone through once", () => {
    let read = 0;
    const glyphs = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`g${i}`, glyphOf(1)]),
    );
    const font = {
      name: "AAAAAA+Sample",
      charProcOperatorList: new Proxy(glyphs, {
        ownKeys: (of) => (read++, Reflect.ownKeys(of)),
      }),
    };
    const ask = ownFacts(pdfLib, {
      isEncrypted: false,
      context: { enumerateIndirectObjects: () => [] },
    } as unknown as pdfLib.PDFDocument);
    for (let i = 0; i < 100; i++) expect(ask(font)).toEqual({});
    expect(read).toBe(1);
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
