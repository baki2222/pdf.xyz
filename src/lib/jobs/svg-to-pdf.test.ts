import { describe, expect, it } from "vitest";
import {
  DEFAULT_SVG_TO_PDF_OPTIONS,
  DRAWING_DENSITIES,
  DRAWING_FITS,
  DRAWING_PAGES,
  DRAWING_TURNS,
  MAX_DRAWINGS,
  parseSvgToPdfOptions,
  svgToPdfOptionsBag,
} from "./svg-to-pdf-options";
import {
  buildSvgToPdfResultMeta,
  shownName,
  type DrawingReport,
} from "./svg-to-pdf-results";
import { JOB_LIMITS } from "./types";

describe("SVG to PDF's options", () => {
  it("every choice travels to the worker and comes out as chosen", () => {
    for (const page of DRAWING_PAGES)
      for (const turn of DRAWING_TURNS)
        for (const fit of DRAWING_FITS)
          for (const density of DRAWING_DENSITIES) {
            const read = parseSvgToPdfOptions(
              svgToPdfOptionsBag({ page, turn, fit, density }),
            );
            expect(read).toEqual({
              ok: true,
              // Nothing to turn or fill on a page that is the drawing's own,
              // and no size to tell on one that is filled.
              value:
                page === "drawing"
                  ? { ...DEFAULT_SVG_TO_PDF_OPTIONS, density }
                  : {
                      page,
                      turn,
                      fit,
                      density: fit === "own" ? density : "96",
                    },
            });
          }
  });

  it("refuses what it does not know, naming the field", () => {
    for (const field of ["page", "turn", "fit", "density"])
      expect(parseSvgToPdfOptions({ [field]: "x" })).toMatchObject({
        ok: false,
        error: { body: { error: { code: "invalid_request" } } },
      });
  });

  it("takes as many files as one job does", () => {
    expect(MAX_DRAWINGS).toBe(JOB_LIMITS.maxInputFiles);
  });
});

describe("SVG to PDF's report, bounded before a visitor sees it", () => {
  const build = (drawing: unknown) =>
    buildSvgToPdfResultMeta({ drawings: [drawing as DrawingReport] })
      .drawings[0];

  it("cleans and cuts every name that comes from the file", () => {
    const turned = String.fromCodePoint(0x202e);
    expect(shownName(`a${turned}\n\tb`)).toBe("a b");
    expect([...shownName("x".repeat(500))]).toHaveLength(60);
    expect(shownName({})).toBe("");
    expect(
      build({
        width: 10.128,
        height: Number.NaN,
        fonts: Array.from({ length: 7 }, (_, i) => ({
          wanted: `F${i}`,
          used: "G",
        })),
        moreFonts: 1,
        links: {
          pictures: { count: 9, names: Array(9).fill("p.png") },
          drawings: { count: -1, names: ["x"] },
          other: { count: 1, names: ["y"] },
        },
        shrunkTo: 130,
        patterns: "yes",
        density: 300,
        textInEffects: 1,
        joinedLetters: "yes",
        extra: 1,
      }),
    ).toEqual({
      width: 10.13,
      height: 0,
      fonts: [0, 1, 2, 3, 4].map((i) => ({ wanted: `F${i}`, used: "G" })),
      moreFonts: 3,
      links: { pictures: { count: 9, names: Array(5).fill("p.png") } },
    });
  });

  it("lists no more drawings than one job has", () => {
    const drawings = Array.from({ length: 25 }, () => ({
      width: 1,
      height: 1,
    }));
    expect(buildSvgToPdfResultMeta({ drawings }).drawings).toHaveLength(20);
  });
});
