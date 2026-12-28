// @vitest-environment node
// @native-canvas
/**
 * SVG to PDF without a browser: what is read before one starts, where a
 * drawing lands, what the join says of a page, and what the visitor is told.
 * The browser's half is `svg-to-pdf.chromium.test.ts`.
 */
import { gzipSync } from "node:zlib";
import { PDFDocument, rgb } from "pdf-lib";
import * as lib from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SVG_TO_PDF_OPTIONS,
  MAX_DRAWINGS,
  type SvgToPdfOptions,
} from "@/lib/jobs/svg-to-pdf-options";
import { sanitizeJobResults } from "@/lib/jobs/results";
import { playedDrawingPrinter, smallSvg } from "@/tests/played-drawing-printer";
import {
  RenderOutputTooLargeError,
  RenderTimeoutError,
} from "../html-render/engine";
import { ReadStoppedError } from "../isolate/stopped";
import { createSvgToPdfProcessor, svgPdfName } from "../processor/svg-to-pdf";
import { decodeDrawing } from "./decode";
import { runSvgToPdf, type SvgToPdfDeps } from "./engine";
import { joinDrawings, pageInk } from "./join";
import { layOut, MAX_PAGE_POINTS } from "./layout";
import {
  resolveNativeSvgToPdfConfig,
  SVG_DEFAULT_MAX_INPUT_BYTES,
  SVG_DEFAULT_MAX_MEMORY_BYTES,
} from "./native-config";
import {
  PROOF_WORD,
  proofDrawingProblems,
  readDrawnPdf,
  type DrawnPage,
} from "./proof";

const utf8 = (text: string) => new TextEncoder().encode(text);
const file = (name: string, svg = smallSvg()) => ({ name, bytes: utf8(svg) });
const message = (run: { ok: boolean }) =>
  run.ok ? "it was converted" : (run as unknown as { message: string }).message;

describe("the file as text", () => {
  const text = async (bytes: Uint8Array) => {
    const read = await decodeDrawing(bytes);
    return read.ok ? read.text : read.refusal.reason;
  };
  const accents = "<svg><text>é Ü</text></svg>";

  it("reads the letters as the file declares them", async () => {
    expect(await text(utf8(accents))).toBe(accents);
    expect(await text(utf8("\u{feff}" + accents))).toBe(accents);
    expect(await text(Buffer.from("\u{feff}" + accents, "utf16le"))).toBe(
      accents,
    );
    const big = Buffer.from("\u{feff}" + accents, "utf16le").swap16();
    expect(await text(big)).toBe(accents);
    const latin = `<?xml version="1.0" encoding="ISO-8859-1"?>${accents}`;
    expect(await text(Buffer.from(latin, "latin1"))).toBe(latin);
    // Read as anything else, this byte is another letter.
    const polish = `<?xml version="1.0" encoding="ISO-8859-2"?><svg>#</svg>`;
    const bytes = Buffer.from(polish, "latin1");
    bytes[bytes.indexOf("#")] = 0xb1;
    expect(await text(bytes)).toBe(polish.replace("#", "\u0105"));
    // Neither UTF-8 nor anything it says: the older Windows letters.
    expect(await text(Buffer.from(accents, "latin1"))).toBe(accents);
    // It says UTF-16 and is not.
    const kept = `<?xml version="1.0" encoding="UTF-16"?>${accents}`;
    expect(await text(utf8(kept))).toBe(kept);
  });

  it("unpacks a .svgz, and not past the bound", async () => {
    const packed = gzipSync(utf8(accents));
    expect(await text(packed)).toBe(accents);
    expect(await text(packed.subarray(0, -9))).toBe("damaged_svgz");
    const blank = gzipSync(Buffer.alloc(2000, " "));
    const at = async (limit: number) => {
      const read = await decodeDrawing(blank, limit);
      return read.ok || read.refusal.reason;
    };
    expect(await at(1999)).toBe("unpacked_too_large");
    expect(await at(2000)).toBe("empty_file");
  });

  it("knows another file by its first bytes, whatever its name", async () => {
    for (const [bytes, what] of [
      [Buffer.from("\x89PNG\r\n", "latin1"), "a PNG picture"],
      [Buffer.from("\xff\xd8\xff\xe0", "latin1"), "a JPG picture"],
      [utf8("%PDF-1.7"), "a PDF"],
      [gzipSync(utf8("%PDF-1.7")), "a PDF"],
    ] as const)
      expect(await decodeDrawing(bytes)).toEqual({
        ok: false,
        refusal: { reason: "not_svg", what },
      });
    expect(await text(new Uint8Array())).toBe("empty_file");
  });

  it("counts the empty lines it takes off the top", async () => {
    expect(await decodeDrawing(utf8("\n\n  <svg/>"))).toEqual({
      ok: true,
      text: "<svg/>",
      linesBefore: 2,
      heldBytes: 10,
    });
  });
});

describe("where a drawing lands", () => {
  const at = (w: number, h: number, options: Partial<SvgToPdfOptions> = {}) =>
    layOut(w, h, { ...DEFAULT_SVG_TO_PDF_OPTIONS, ...options });

  it("is a page of its own size, down to the smallest", () => {
    expect(at(200, 100)).toEqual({
      page: { width: 150, height: 75 },
      box: { x: 0, y: 0, width: 150, height: 75 },
    });
    expect(at(1, 1).page).toEqual({ width: 0.75, height: 0.75 });
  });

  it("stops at the largest PDF page, and says at what size", () => {
    const most = MAX_PAGE_POINTS / 0.75;
    expect(at(most, 10).shrunkTo).toBeUndefined();
    expect(at(most * 2, 100)).toEqual({
      page: { width: MAX_PAGE_POINTS, height: 37.5 },
      box: { x: 0, y: 0, width: MAX_PAGE_POINTS, height: 37.5 },
      shrunkTo: 0.5,
    });
  });

  it("on paper, fills it inside a 10 mm edge, turned as asked", () => {
    const edge = (10 / 25.4) * 72;
    const wide = at(200, 100, { page: "a4" });
    expect(wide.page).toEqual({ width: 841.89, height: 595.276 });
    expect(wide.box.x).toBeCloseTo(edge, 3);
    expect(wide.box.width).toBeCloseTo(841.89 - 2 * edge, 3);
    expect(wide.box.y).toBeCloseTo((595.276 - wide.box.height) / 2, 3);
    expect(wide.shrunkTo).toBeUndefined();
    expect(at(100, 200, { page: "a4" }).page.width).toBe(595.276);
    expect(at(200, 100, { page: "a4", turn: "portrait" }).page.width).toBe(
      595.276,
    );
    expect(at(100, 200, { page: "letter", turn: "landscape" }).page).toEqual({
      width: 792,
      height: 612,
    });
  });

  it("at its own size sits in the middle, and is made smaller only when it must be", () => {
    const own = at(200, 100, { page: "a3", fit: "own" });
    expect(own.box).toMatchObject({ width: 150, height: 75 });
    expect(own.box.x).toBeCloseTo((1190.551 - 150) / 2, 3);
    expect(own.shrunkTo).toBeUndefined();
    const large = at(4000, 100, { page: "a3", fit: "own" });
    expect(large.shrunkTo).toBeCloseTo((1190.551 - 56.693) / 3000, 4);
  });
});

describe("what is on a printed page", () => {
  const ink = async (draw: (page: lib.PDFPage) => void) => {
    const doc = await PDFDocument.create();
    draw(doc.addPage([100, 100]));
    return pageInk(lib, await PDFDocument.load(await doc.save()));
  };
  const box = { x: 1, y: 1, width: 9, height: 9 };

  it("tells ink from white from nothing", async () => {
    expect(await ink(() => {})).toBe("nothing");
    expect(
      await ink((p) => p.drawRectangle({ ...box, color: rgb(1, 1, 1) })),
    ).toBe("white");
    expect(
      await ink((p) => p.drawRectangle({ ...box, color: rgb(1, 1, 0) })),
    ).toBe("colour");
    // A white area with a thin dark edge.
    expect(
      await ink((p) =>
        p.drawRectangle({
          ...box,
          color: rgb(1, 1, 1),
          borderColor: rgb(0, 0, 0),
          borderWidth: 0.01,
        }),
      ),
    ).toBe("colour");
    // Black is what a page starts with.
    expect(
      await ink((p) =>
        p.pushOperators(
          lib.PDFOperator.of("0 0 5 5 re" as never),
          lib.PDFOperator.of("f" as never),
        ),
      ),
    ).toBe("colour");
  });
});

describe("one job", () => {
  const print = playedDrawingPrinter;

  it("gives one page for each drawing, in order, each at its own size", async () => {
    const run = await runSvgToPdf(
      [
        file("b.svg", smallSvg(300, 200, "Second")),
        file("a.svg", smallSvg(100, 50, "First")),
      ],
      { printer: print() },
    );
    if (!run.ok) throw new Error(run.message);
    const pages = await readDrawnPdf(run.output);
    expect(pages.map((p) => p.size)).toEqual([
      [225, 150],
      [75, 37.5],
    ]);
    // Every box is the page: a reader or a printer may ask for any of them.
    const [first] = (await PDFDocument.load(run.output)).getPages();
    for (const box of [
      first!.getMediaBox(),
      first!.getCropBox(),
      first!.getBleedBox(),
      first!.getTrimBox(),
      first!.getArtBox(),
    ])
      expect([box.width, box.height]).toEqual([225, 150]);
    expect(run.meta).toMatchObject({ pages: 2, engine: "chromium" });
    expect(run.meta.drawings).toEqual([
      { width: 225, height: 150 },
      { width: 75, height: 37.5 },
    ]);
  });

  it("brings a sheet printed larger back to its size", async () => {
    const deps = (zoom: number): SvgToPdfDeps => {
      const larger = print(() => ({ zoom }));
      return {
        printer: {
          print: (texts, place, run) =>
            larger
              .print(
                texts,
                (w, h, pixels) => {
                  const { page, box } = place(w, h, pixels);
                  const by = (o: object) =>
                    Object.fromEntries(
                      Object.entries(o).map(([k, v]) => [k, v * zoom]),
                    );
                  return { page: by(page), box: by(box) } as never;
                },
                run,
              )
              .then((runs) =>
                runs.map((r) =>
                  r.ok
                    ? {
                        ...r,
                        drawing: {
                          ...r.drawing,
                          layout: place(200, 100, false),
                        },
                      }
                    : r,
                ),
              ),
        },
      };
    };
    const run = await runSvgToPdf([file("a.svg")], deps(4));
    if (!run.ok) throw new Error(run.message);
    const [page] = await readDrawnPdf(run.output);
    expect(page!.size).toEqual([150, 75]);
    expect(page!.paths).toHaveLength(1);
    page!.paths[0]!.forEach((side, i) =>
      expect(side).toBeCloseTo([0, 0, 150, 75][i]!, 1),
    );
  });

  // Found 2026-12-27: a pattern and a gradient are placed from the page, not
  // from the drawing's scale, so they came out four times too large.
  it("brings the page's patterns and gradients back with it", async () => {
    const { PDFArray, PDFDict, PDFName, PDFRawStream } = lib;
    const doc = await PDFDocument.create();
    const page = doc.addPage([604, 304]);
    page.drawRectangle({ x: 0, y: 0, width: 9, height: 9 });
    const { context } = doc;
    const Matrix = [1, 0, 0, -1, 8, 300];
    const tile = context.register(
      context.stream("0 0 1 1 re f", { PatternType: 1, Matrix }),
    );
    const gradient = context.register(context.obj({ PatternType: 2, Matrix }));
    const plain = context.obj({ PatternType: 2 });
    page.node
      .normalizedEntries()
      .Resources.set(
        PDFName.of("Pattern"),
        context.obj({ A: tile, B: gradient, C: plain }),
      );
    const { bytes } = await joinDrawings(
      {
        title: null,
        pages: [{ width: 150, height: 75, zoom: 4 }],
        doubtful: [],
      },
      [await doc.save()],
    );
    const patterns = (await PDFDocument.load(bytes))
      .getPage(0)
      .node.Resources()!
      .lookup(PDFName.of("Pattern"), PDFDict);
    const matrix = (name: string) => {
      const found = patterns.lookup(PDFName.of(name));
      const dict =
        found instanceof PDFRawStream ? found.dict : (found as lib.PDFDict);
      return dict
        .lookup(PDFName.of("Matrix"), PDFArray)
        .asArray()
        .map((n) => (n as lib.PDFNumber).asNumber());
    };
    const quarter = [0.25, 0, 0, -0.25, 2, 75];
    expect(matrix("A")).toEqual(quarter);
    expect(matrix("B")).toEqual(quarter);
    expect(matrix("C")).toEqual([0.25, 0, 0, 0.25, 0, 0]);
  });

  it("says what is not on the page, by the last part of an address alone", async () => {
    const run = await runSvgToPdf([file("a.svg")], {
      printer: print(() => ({
        inspection: {
          links: {
            pictures: [
              "https://example.com/private/one.png?key=not-for-you",
              ...[2, 3, 4, 5, 6, 7].map((n) => `../${n}%20b.png`),
            ],
            drawings: [],
            stylesheets: ["x.css"],
            pages: ["https://me:not-for-you@example.com"],
          },
          patterns: true,
          animated: true,
          scripted: true,
          pixels: true,
          density: 72,
          textInEffects: true,
          joinedLetters: true,
        },
        replacedFonts: [{ wanted: "Brand", used: "DejaVu Sans" }],
      })),
    });
    if (!run.ok) throw new Error(run.message);
    expect(run.meta.drawings[0]).toEqual({
      width: 150,
      height: 75,
      links: {
        pictures: {
          count: 7,
          names: ["one.png", "2 b.png", "3 b.png", "4 b.png", "5 b.png"],
        },
        stylesheets: { count: 1, names: ["x.css"] },
        pages: { count: 1, names: ["example.com"] },
      },
      fonts: [{ wanted: "Brand", used: "DejaVu Sans" }],
      density: 72,
      textInEffects: true,
      joinedLetters: true,
      patterns: true,
      animated: true,
      scripted: true,
    });
    // And it reaches the visitor whole, through the sanitizer of the API.
    expect(
      sanitizeJobResults({ drawings: { drawings: run.meta.drawings } })
        ?.drawings,
    ).toEqual({ drawings: run.meta.drawings });
  });

  // Found 2026-12-28: an A4 page out of Illustrator came out 157 by 223 mm, and
  // nothing could make it A4 again.
  it("prints a size in px as long as the visitor says, and one in mm as it is", async () => {
    const convert = async (options: Partial<SvgToPdfOptions>) => {
      const run = await runSvgToPdf(
        [file("px.svg", smallSvg(595, 842)), file("mm.svg", smallSvg(96, 192))],
        {
          printer: print((_, i) => ({
            inspection: i === 0 ? { pixels: true, density: 72 } : {},
          })),
        },
        { ...DEFAULT_SVG_TO_PDF_OPTIONS, ...options },
      );
      if (!run.ok) throw new Error(run.message);
      const pages = await readDrawnPdf(run.output);
      return {
        sizes: pages.map((p) => p.size),
        wide: pages.map((p) => p.paths[0]![2] - p.paths[0]![0]),
        said: run.meta.drawings.map((d) => d.density),
      };
    };
    const asBrowsers = await convert({});
    expect(asBrowsers.sizes[0]![0]).toBeCloseTo(446.25, 2);
    expect(asBrowsers.said).toEqual([72, undefined]);
    const full = await convert({ density: "72" });
    expect(full.sizes).toEqual([
      [595, 842],
      [72, 144],
    ]);
    expect(full.said).toEqual([undefined, undefined]);
    const own = await convert({ density: "90", page: "a3", fit: "own" });
    expect(own.wide[0]).toBeCloseTo(476, 1);
    expect(own.wide[1]).toBeCloseTo(72, 1);
    // On a page that is filled no px has a length to be wrong about.
    expect((await convert({ page: "a4" })).said).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("one drawing that cannot be drawn stops the job, by its name", async () => {
    const files = [file("good.svg"), file("bad.svg")];
    const second = (it: ReturnType<Parameters<typeof print>[0] & object>) =>
      print((_, i) => (i === 1 ? it : {}));
    const refusals: [SvgToPdfDeps["printer"], RegExp][] = [
      [
        second({ paint: "nothing", look: "nothing" }),
        /^bad\.svg has nothing to see in it/,
      ],
      [
        second({ paint: "white", look: "nothing" }),
        /^bad\.svg holds only white shapes/,
      ],
      [second({ look: "broken" }), /^bad\.svg can't be drawn/],
      [
        second({
          paint: "nothing",
          look: "nothing",
          inspection: {
            links: {
              pictures: ["https://example.com/a/plan.png"],
              drawings: [],
              stylesheets: [],
              pages: [],
            },
          },
        }),
        /links to.*: plan\.png\. We don't fetch links/,
      ],
    ];
    for (const [printer, words] of refusals) {
      const run = await runSvgToPdf(files, { printer });
      expect(run).toMatchObject({ ok: false, kind: "refused" });
      expect(message(run)).toMatch(words);
    }
    // The controls: ink the canvas could not see, and one it did not find.
    for (const look of ["unseen", "nothing"] as const)
      expect(
        await runSvgToPdf(files, { printer: second({ look }) }),
      ).toMatchObject({ ok: true });
  });

  it("names the line of an error as the file counts it", async () => {
    const run = await runSvgToPdf([file("a.svg", "\n\n<svg><g></svg>")], {
      printer: {
        print: async () => [
          {
            ok: false,
            refusal: {
              ok: false,
              reason: "not_xml",
              line: 1,
              column: 9,
              detail: "",
            },
          },
        ],
      },
    });
    expect(message(run)).toMatch(/has an error on line 3, character 9/);
  });

  it("no printer, too large, too slow, too much memory: each in its words", async () => {
    const big = { maxInputBytes: 10 };
    const failing = (error: unknown): SvgToPdfDeps => ({
      printer: {
        print: async (_t, _p, run) => {
          run?.started?.(1);
          throw error;
        },
      },
    });
    const stopped: SvgToPdfDeps = {
      printer: {
        print: async (texts, place, run) => [
          ...(await print().print(texts.slice(0, 1), place, run)),
          { ok: false, refusal: { reason: "too_much_memory" } },
        ],
      },
    };
    const two = [file("a.svg"), file("b.svg")];
    for (const [deps, kind, words] of [
      [{}, "unsupported", /Chromium/],
      [{ limits: big, printer: print() }, "too_large", /^a\.svg is larger/],
      [
        failing(new RenderTimeoutError(30_000)),
        "refused",
        /^b\.svg was still being drawn after 30 seconds/,
      ],
      [
        failing(new RenderOutputTooLargeError(1)),
        "refused",
        /With b\.svg the PDF came out larger/,
      ],
      [
        stopped,
        "refused",
        /^b\.svg needs more memory than our server gives one job\./,
      ],
      [failing(new Error("gone")), "failed", /could not print b\.svg/],
      [
        {
          printer: print(),
          join: () => Promise.reject(new ReadStoppedError("out_of_memory")),
        },
        "refused",
        /too much memory to join/,
      ],
    ] as const) {
      const run = await runSvgToPdf(two, deps);
      expect(run).toMatchObject({ ok: false, kind });
      expect(message(run)).toMatch(words);
    }
  });

  it("says how many parts are too many, in numbers a person reads", async () => {
    const words = async (parts: number) =>
      message(
        await runSvgToPdf([file("a.svg")], {
          printer: {
            print: async () => [
              {
                ok: false,
                refusal: { ok: false, reason: "too_many_parts", parts },
              },
            ],
          },
        }),
      );
    expect(await words(1_234_567)).toMatch(
      /^a\.svg draws 1,234,567 parts once every copy in it is counted, and the most is 1,000,000\. .*Nothing was converted\.$/,
    );
    expect(await words(1e15)).toMatch(/ draws more than a billion parts /);
  });

  it("bounds what the drawings hold together", async () => {
    const limits = { maxUnpackedBytes: 2048 };
    const half = gzipSync(`<svg>${" ".repeat(1100)}</svg>`);
    const plain = utf8(`<svg>${" ".repeat(1100)}</svg>`);
    // Bytes, not letters: these hold half as many letters.
    const wide = utf8(`<svg>${"\u00e9".repeat(550)}</svg>`);
    for (const bytes of [half, plain, wide]) {
      const printer = playedDrawingPrinter();
      const files = ["a.svgz", "b.svgz"].map((name) => ({ name, bytes }));
      const run = await runSvgToPdf(files, { printer, limits });
      expect(message(run)).toMatch(
        /^With b\.svgz these drawings hold more than 2,048 bytes together/,
      );
      expect(printer.printed).toEqual([]);
      // One of them is fine.
      expect(
        await runSvgToPdf(files.slice(1), { printer, limits }),
      ).toMatchObject({ ok: true });
    }
    // One that is too large alone is told so in its own words.
    const alone = [
      { name: "c.svgz", bytes: gzipSync(Buffer.alloc(3000, " ")) },
    ];
    expect(
      message(await runSvgToPdf(alone, { printer: print(), limits })),
    ).toMatch(/^c\.svgz unpacks to more than/);
  });
});

describe("the processor", () => {
  const process = (count: number, deps: SvgToPdfDeps, options = {}) =>
    createSvgToPdfProcessor(deps).process({
      tool: "svg-to-pdf",
      options,
      inputs: Array.from({ length: count }, (_, i) => ({
        fileId: `f${i}`,
        filename: `plan ${i}.svg`,
        contentType: "image/svg+xml",
        bytes: utf8(smallSvg()),
      })),
    });

  it("hands on one PDF, its report, and no name to the log", async () => {
    const result = await process(2, { printer: playedDrawingPrinter() });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.artifacts).toMatchObject([
      { filename: "drawings.pdf", contentType: "application/pdf" },
    ]);
    expect(result.results?.drawings?.drawings).toHaveLength(2);
    expect(JSON.stringify(result.meta)).not.toMatch(/plan|drawings/);
  });

  it("passes the page choice on, and refuses one it does not know", async () => {
    const deps = { printer: playedDrawingPrinter() };
    const result = await process(1, deps, { page: "a4", turn: "landscape" });
    if (!result.ok) throw new Error(result.error.message);
    const [page] = await readDrawnPdf(result.artifacts[0]!.bytes);
    expect(page!.size.map(Math.round)).toEqual([842, 595]);
    expect(await process(1, deps, { page: "a5" })).toMatchObject({
      ok: false,
      error: { code: "invalid_request", retryable: false },
    });
  });

  it("takes 1 to 20 files, and maps each failure", async () => {
    const deps = { printer: playedDrawingPrinter() };
    expect((await process(MAX_DRAWINGS, deps)).ok).toBe(true);
    for (const count of [0, MAX_DRAWINGS + 1])
      expect(await process(count, deps)).toMatchObject({
        ok: false,
        error: { code: "unprocessable_entity", retryable: false },
      });
    expect(await process(1, {})).toMatchObject({
      error: { code: "not_implemented" },
    });
    expect(
      await process(1, {
        printer: { print: () => Promise.reject(new Error("gone")) },
      }),
    ).toMatchObject({ error: { code: "internal_error", retryable: true } });
    expect(
      await process(1, {
        printer: playedDrawingPrinter(() => ({ look: "broken" })),
      }),
    ).toMatchObject({
      error: { code: "unprocessable_entity", retryable: false },
    });
  });

  it("names the PDF after the one drawing", () => {
    expect(svgPdfName(["plan.v2.svg"])).toBe("plan.v2.pdf");
    expect(svgPdfName(["plan.SVGZ"])).toBe("plan.pdf");
    expect(svgPdfName([".svg"])).toBe("drawings.pdf");
    expect(svgPdfName(["a.svg", "b.svg"])).toBe("drawings.pdf");
  });
});

describe("the limits and the start-up proof's judge", () => {
  it("lets an operator raise the file limit and never lower it", () => {
    const at = (value: string) =>
      resolveNativeSvgToPdfConfig({ PDFXYZ_SVG_MAX_INPUT_BYTES: value })
        .maxInputBytes;
    expect(at(String(SVG_DEFAULT_MAX_INPUT_BYTES + 1))).toBe(
      SVG_DEFAULT_MAX_INPUT_BYTES + 1,
    );
    for (const value of ["", "1000", "-1", "many"])
      expect(at(value)).toBe(SVG_DEFAULT_MAX_INPUT_BYTES);
  });

  it("has a memory limit an operator can set, and nothing else can switch off", () => {
    const at = (value: string) =>
      resolveNativeSvgToPdfConfig({ PDFXYZ_SVG_MAX_MEMORY_BYTES: value })
        .maxMemoryBytes;
    expect(at("1000")).toBe(1000);
    for (const value of ["", "0", "-1", "many"])
      expect(at(value)).toBe(SVG_DEFAULT_MAX_MEMORY_BYTES);
  });

  it("finds each thing that can be wrong", () => {
    const mm = (n: number) => (n / 25.4) * 72;
    const right: DrawnPage = {
      size: [mm(120), mm(40)],
      text: PROOF_WORD,
      paths: [[mm(10), mm(20), mm(110), mm(20)]],
      pictures: [],
    };
    expect(proofDrawingProblems([right])).toEqual([]);
    const wrong: [Partial<DrawnPage>, RegExp][] = [
      [{ size: [mm(120), mm(41)] }, /the page is/],
      [{ text: "" }, /the word/],
      [{ paths: [] }, /0 lines/],
      [{ paths: [right.paths[0]!, right.paths[0]!] }, /2 lines/],
      [{ paths: [[mm(10), mm(20), mm(109.9), mm(20)]] }, /the line runs/],
      [{ pictures: [[1, 1]] as never }, /a sign for the linked/],
    ];
    for (const [part, words] of wrong)
      expect(proofDrawingProblems([{ ...right, ...part }]).join()).toMatch(
        words,
      );
    expect(proofDrawingProblems([])).toHaveLength(1);
  });
});
