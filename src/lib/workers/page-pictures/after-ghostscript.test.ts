// @vitest-environment node
/**
 * A picture Ghostscript left out, from the page to both tools' answers.
 *
 * No Ghostscript and no poppler here: `recordings.json` holds what both said,
 * listed and drew in the worker image (its README says how).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AttemptAbortedError } from "../attempt-abort";
import {
  compressPictureLostMessage,
  runCompression,
  type CompressionDeps,
} from "../compression/engine";
import { createNativeCompressor, type NativeFs } from "../compression/native";
import { resolveNativeCompressionConfig } from "../compression/native-config";
import {
  isolatedCompressionSeams,
  isolatedGhostscriptSeams,
  readsInChild,
} from "../isolate/deps";
import { startIsolation, stopIsolation } from "../isolate/runner";
import {
  pdfaPictureLostMessage,
  runPdfToPdfA,
  type PdfArchiveDeps,
} from "../pdf-archive/engine";
import { createNativeGhostscriptPdfARunner } from "../pdf-archive/native";
import { resolveNativePdfArchiveConfig } from "../pdf-archive/native-config";
import { createCompressionProcessor } from "../processor/compression";
import { createPdfArchiveProcessor } from "../processor/pdf-archive";
import {
  MAX_DRAWING_SIDE,
  MAX_PAGES_DRAWN,
  pagesWithoutTheirPictures,
  pageWithoutItsPicture,
  PICTURES_MAX_MS,
  picturesByPage,
  type PopplerExec,
} from "./after-ghostscript";
import {
  mayHavePictures,
  repairHere,
  withReadablePictures,
} from "./before-ghostscript";
import { DRAW_DPI, LOST_PIXELS, lostPixels, readPgm } from "./lost-picture";
import { PictureLostError } from "./lost-error";
import {
  compressPicturesProblem,
  NOT_SEEN,
  pdfaPicturesProblem,
  provesPicturesKept,
} from "./pictures-capability";
import {
  pictureCopied,
  pictureLeftOut,
  pictureRepaired,
} from "./pictures-probe";

const DIR = path.join(process.cwd(), "src/tests/fixtures/lost-pictures");
const pdf = (name: string) =>
  new Uint8Array(readFileSync(path.join(DIR, `${name}.pdf`)));

interface Side {
  said: string;
  list: string;
  page: string;
}
type Kind = "compress" | "gray" | "pdfa";
type Recording = { lost: boolean; before: Omit<Side, "said"> } & Record<
  Kind,
  Side
>;
const recordings = JSON.parse(
  readFileSync(path.join(DIR, "recordings.json"), "utf8"),
) as Record<string, Recording>;
const KINDS: Kind[] = ["compress", "gray", "pdfa"];
const CASES = Object.keys(recordings).flatMap((name) =>
  KINDS.map((kind) => ({ name, kind, lost: recordings[name]!.lost })),
);
const drawing = (side: { page: string }) =>
  new Uint8Array(inflateSync(Buffer.from(side.page, "base64")));

/** The image's poppler, answering for one recording. */
function poppler(name: string, kind: Kind) {
  const calls: string[] = [];
  const exec: PopplerExec = async (command, args) => {
    const file = path.basename(args.at(-1)!);
    const side =
      file === "output.pdf"
        ? recordings[name]![kind]
        : recordings[name]!.before;
    calls.push(`${command} ${file}`);
    if (command === "pdfimages") return { stdout: Buffer.from(side.list) };
    if (args[args.indexOf("-f") + 1] !== "1") throw new Error("no such page");
    return { stdout: drawing(side) };
  };
  return { exec, calls };
}
const noPoppler: PopplerExec = () => Promise.reject(new Error("no poppler"));

/** A one-page PDF of its own bytes, longer by `more`. */
const withMore = (name: string, more: string) =>
  new Uint8Array([
    ...pdf(name),
    ...new TextEncoder().encode(`\n%${more}\n%%EOF\n`),
  ]);
/** What Ghostscript wrote, and what the lossless repack does: both smaller than `pred`. */
const VALID = withMore("flate-ok", "gs");
const smaller = pdf("flate-ok");

/** A disk on which Ghostscript has already written its file. */
function disk(output: Uint8Array = VALID) {
  const files: Record<string, Uint8Array> = {};
  const fs: NativeFs = {
    mkdtemp: async () => "/tmp/one",
    writeFile: async (file, data) => {
      files[path.basename(file)] = data;
    },
    readFile: async () => output.slice(),
    rm: async () => {},
  };
  return { fs, files };
}

const compressor = (said: string, exec: PopplerExec, at = disk()) =>
  createNativeCompressor(resolveNativeCompressionConfig({}), {
    // As Ghostscript does: with -dQUIET it keeps this to itself.
    exec: async (_command, args) => ({
      stdout: args.includes("-dQUIET") ? "" : said,
      stderr: "",
    }),
    fs: at.fs,
    readLetters: async () => null,
    poppler: exec,
  });
const archiver = (said: string, exec: PopplerExec, at = disk()) =>
  createNativeGhostscriptPdfARunner(resolveNativePdfArchiveConfig({}), {
    exec: async () => ({
      code: 0,
      timedOut: false,
      diagnostics: said,
    }),
    fs: at.fs,
    resolveOnPath: () => false,
    readLetters: async () => null,
    poppler: exec,
  });
const PDFA = { standard: "PDF/A-2b" } as const;
const deep = { profile: "deep", targetDpi: 150 } as const;

describe("the page decides", () => {
  it.each(CASES)("$name, $kind: lost is $lost", ({ name, kind, lost }) => {
    const { before, [kind]: after } = recordings[name]!;
    const pixels = lostPixels(
      readPgm(drawing(before))!,
      readPgm(drawing(after))!,
    )!;
    // Both sides of the limit have room, so a drawing a little off is no news.
    if (lost) expect(pixels).toBeGreaterThan(4 * LOST_PIXELS);
    else expect(pixels).toBeLessThan(LOST_PIXELS / 4);
  });

  it("health: the recordings hold losses and good files of every kind", () => {
    expect(CASES.filter((c) => c.lost).length).toBeGreaterThanOrEqual(15);
    expect(CASES.filter((c) => !c.lost).length).toBeGreaterThanOrEqual(18);
  });

  const page = (paint: (x: number, y: number) => number) => ({
    width: 60,
    height: 60,
    pixels: Uint8Array.from({ length: 3600 }, (_, i) =>
      paint(i % 60, Math.floor(i / 60)),
    ),
  });
  const inside = (x: number, y: number) =>
    x >= 10 && x < 50 && y >= 10 && y < 50;

  it("a plain colour read as another grey, a slow gradient and thin lines are no loss", () => {
    const flat = page((x, y) => (inside(x, y) ? 90 : 255));
    expect(
      lostPixels(
        flat,
        page((x, y) => (inside(x, y) ? 140 : 255)),
      ),
    ).toBe(0);
    const slope = page((x) => 60 + x * 3);
    expect(
      lostPixels(
        slope,
        page((x) => 62 + x * 3),
      ),
    ).toBe(0);
    const lines = page((_, y) => (y % 12 === 0 ? 120 : 255));
    expect(
      lostPixels(
        lines,
        page(() => 255),
      ),
    ).toBeLessThan(LOST_PIXELS);
  });

  it("a plain dark picture that turned white is one; two sizes are not compared", () => {
    const white = page(() => 255);
    // The whole page: with nothing round it, it is its own usual grey.
    expect(
      lostPixels(
        page(() => 90),
        white,
      ),
    ).toBe(3600);
    expect(lostPixels({ ...white, width: 30, height: 120 }, white)).toBeNull();
  });

  /** Lines of letters over the whole page, 14 points apart. */
  const written = (ground: (x: number, y: number) => number, ink = 40) =>
    page((x, y) => (y % 7 < 4 && (x * 7 + y * 3) % 5 < 3 ? ink : ground(x, y)));
  const photo = (x: number, y: number) =>
    inside(x, y) ? 120 + ((x * 3 + y) % 60) : 255;

  it("a picture lost from under lines of text is one, and text alone is not", () => {
    const paper = () => 255;
    expect(lostPixels(written(photo), written(paper))).toBeGreaterThan(
      4 * LOST_PIXELS,
    );
    // Controls: the same page kept, and its letters drawn paler or not at all.
    expect(lostPixels(written(photo), written(photo))).toBe(0);
    expect(lostPixels(written(paper), written(paper, 90))).toBe(0);
    expect(lostPixels(written(photo), written(photo, 90))).toBeLessThan(
      LOST_PIXELS,
    );
  });

  it("a page drawn one pixel narrower or lower is still compared, two are not", () => {
    const wider = (more: number, lower = more) => ({
      width: 60 + more,
      height: 60 + lower,
      pixels: Uint8Array.from({ length: (60 + more) * (60 + lower) }, (_, i) =>
        photo(i % (60 + more), Math.floor(i / (60 + more))),
      ),
    });
    const blank = page(() => 255);
    expect(lostPixels(wider(1), blank)).toBeGreaterThan(4 * LOST_PIXELS);
    expect(lostPixels(wider(1), page(photo))).toBe(0);
    expect(lostPixels(page(photo), wider(1))).toBe(0);
    expect(lostPixels(wider(2, 0), blank)).toBeNull();
    expect(lostPixels(wider(0, 2), blank)).toBeNull();
  });

  it("a drawing cut short is none", () => {
    const whole = drawing(recordings.pred!.before);
    expect(readPgm(whole)).not.toBeNull();
    expect(readPgm(whole.subarray(0, whole.length - 1))).toBeNull();
    expect(readPgm(new TextEncoder().encode("P6\n1 1\n255\n..."))).toBeNull();
  });
});

describe("when it looks", () => {
  it.each(CASES.filter((c) => c.lost))(
    "$name, $kind: the lost picture is found",
    async ({ name, kind }) => {
      const { exec } = poppler(name, kind);
      expect(
        await pageWithoutItsPicture({
          original: "input.pdf",
          copy: "output.pdf",
          said: kind === "pdfa" ? "" : recordings[name]![kind].said,
          compareSizes: kind === "pdfa",
          timeoutMs: 60_000,
          exec,
        }),
      ).toBe(1);
    },
  );

  it.each(CASES.filter((c) => !c.lost))(
    "$name, $kind: a good file passes",
    async ({ name, kind }) => {
      const { exec } = poppler(name, kind);
      expect(
        await pageWithoutItsPicture({
          original: "input.pdf",
          copy: "output.pdf",
          said: recordings[name]![kind].said,
          compareSizes: kind === "pdfa",
          timeoutMs: 60_000,
          exec,
        }),
      ).toBeNull();
    },
  );

  it("a run without a word about pictures costs Compress PDF no process", async () => {
    const { exec, calls } = poppler("pred", "compress");
    const check = {
      original: "input.pdf",
      copy: "output.pdf",
      timeoutMs: 60_000,
      exec,
    };
    // What it says of every fax it does not shrink.
    const usual =
      "Page 1\nThe only Downsample filter for monochrome images is Subsample, ignoring request.";
    expect(await pageWithoutItsPicture({ ...check, said: usual })).toBeNull();
    expect(calls).toEqual([]);
    // PDF/A: a list of each file, and no drawing when they agree.
    const same: PopplerExec = async (command, args) => {
      calls.push(command);
      return exec(command, [...args.slice(0, -1), "input.pdf"], {} as never);
    };
    expect(
      await pageWithoutItsPicture({
        ...check,
        said: "",
        compareSizes: true,
        exec: same,
      }),
    ).toBeNull();
    expect(calls.filter((c) => c.startsWith("pdftoppm"))).toEqual([]);
  });

  it("reads poppler's list: pictures and stencils by page, not their masks", () => {
    const list = picturesByPage(
      [
        "page   num  type   width height color comp bpc  enc interp  object ID",
        "--------------------------------------------------------------------",
        "   1     0 image     640   480  rgb     3   8  jpeg   no         5  0",
        "   1     1 smask     640   480  gray    1   8  image  no         5  0",
        "   3     2 stencil   200   100  -       1   1  ccitt  no         9  0",
      ].join("\n"),
    );
    expect([...list]).toEqual([
      [1, ["640x480"]],
      [3, ["200x100"]],
    ]);
  });

  it("a page of very many pictures is counted, and one gone among them is seen", async () => {
    // A map or a drawing cut into tiles. Counted one against all the others,
    // this many do not end within a test.
    const rows = Array.from(
      { length: 150_000 },
      (_, i) => `   1 ${i} image ${i + 1} 9 rgb 3 8 jpeg no`,
    );
    const drawn: string[] = [];
    const answer = await pageWithoutItsPicture({
      original: "input.pdf",
      copy: "output.pdf",
      said: "",
      compareSizes: true,
      timeoutMs: 600_000,
      exec: async (command, args) => {
        const copy = args.at(-1) === "output.pdf";
        if (command === "pdfimages")
          return {
            stdout: Buffer.from(
              (copy ? rows.slice(1).reverse() : rows).join("\n"),
            ),
          };
        drawn.push(args.at(-1)!);
        return {
          stdout: drawing(recordings.pred![copy ? "compress" : "before"]),
        };
      },
    });
    expect(answer).toBe(1);
    expect(drawn).toEqual(["input.pdf", "output.pdf"]);
  });

  it("two pictures of one size are two", async () => {
    const row = "   1 0 image 640 480 rgb 3 8 jpeg no\n";
    const { exec, calls } = poppler("pred", "pdfa");
    const check = (copies: number) =>
      pageWithoutItsPicture({
        original: "input.pdf",
        copy: "output.pdf",
        said: "",
        compareSizes: true,
        timeoutMs: 60_000,
        exec: async (command, args, options) =>
          command === "pdfimages"
            ? {
                stdout: Buffer.from(
                  row.repeat(args.at(-1) === "input.pdf" ? 2 : copies),
                ),
              }
            : exec(command, args, options),
      });
    expect(await check(2)).toBeNull();
    expect(calls).toEqual([]);
    expect(await check(1)).toBe(1);
  });

  it("draws what a reader shows of a page, and no more than a fixed size of it", async () => {
    const seen: string[][] = [];
    const room: number[] = [];
    const { exec } = poppler("pred", "compress");
    await pageWithoutItsPicture({
      original: "input.pdf",
      copy: "output.pdf",
      said: "recoverable image error",
      timeoutMs: 60_000,
      exec: async (command, args, options) => {
        if (command === "pdftoppm") {
          seen.push([...args]);
          room.push(options.maxBuffer);
        }
        return exec(command, args, options);
      },
    });
    expect(seen).toHaveLength(2);
    for (const args of seen) {
      const after = (name: string) => args[args.indexOf(name) + 1];
      expect(args).toContain("-cropbox");
      expect([after("-x"), after("-y")]).toEqual(["0", "0"]);
      expect([after("-W"), after("-H")]).toEqual(
        Array(2).fill(String(MAX_DRAWING_SIDE)),
      );
    }
    // One byte a pixel, and the few of the head.
    expect(Math.min(...room)).toBeGreaterThan(MAX_DRAWING_SIDE ** 2 + 64);
    // A0 is drawn whole.
    expect(MAX_DRAWING_SIDE).toBeGreaterThan((3370 * DRAW_DPI) / 72);
  });

  it("the page with fewer pictures is looked at first, however far back", async () => {
    const drawn: string[] = [];
    const row = (n: number, w: number) =>
      `   ${n}     0 image     ${w}   480  rgb     3   8  jpeg   no`;
    const pages = Array.from({ length: 300 }, (_, i) => i + 1);
    const answer = await pageWithoutItsPicture({
      original: "input.pdf",
      copy: "output.pdf",
      said: "recoverable image error",
      timeoutMs: 60_000,
      exec: async (command, args) => {
        const copy = args.at(-1) === "output.pdf";
        if (command === "pdfimages")
          return {
            stdout: Buffer.from(
              pages
                .filter((n) => !copy || n !== 290)
                .map((n) => row(n, 640))
                .join("\n"),
            ),
          };
        const n = args[args.indexOf("-f") + 1]!;
        drawn.push(n);
        const side = recordings.pred![copy ? "compress" : "before"];
        return {
          stdout: drawing(n === "290" ? side : recordings.pred!.before),
        };
      },
    });
    expect(answer).toBe(290);
    expect(drawn).toEqual(["290", "290"]);
  });
});

describe("all the pages without their picture", () => {
  const row = (page: number) =>
    `   ${page}     0 image     640   480  rgb     3   8  jpeg   no`;
  /** Pages with one picture each. `gone`: not in the copy's list; `white`: not drawn there. */
  function files(
    count: number,
    { gone = [], white = [] }: { gone?: number[]; white?: number[] },
  ) {
    const drawn: number[] = [];
    const all = Array.from({ length: count }, (_, i) => i + 1);
    const exec: PopplerExec = async (command, args) => {
      const copy = args.at(-1) === "output.pdf";
      if (command === "pdfimages")
        return {
          stdout: Buffer.from(
            all
              .filter((n) => !copy || !gone.includes(n))
              .map(row)
              .join("\n"),
          ),
        };
      const page = Number(args[args.indexOf("-f") + 1]);
      if (!copy) drawn.push(page);
      return {
        stdout: drawing(
          recordings.pred![copy && white.includes(page) ? "pdfa" : "before"],
        ),
      };
    };
    return { drawn, exec };
  }
  const check = {
    original: "input.pdf",
    copy: "output.pdf",
    said: "",
    compareSizes: true,
    timeoutMs: 60_000,
  };
  const said = "recoverable image error";

  it.each(CASES.filter((c) => c.kind === "pdfa"))(
    "$name: lost is $lost, from the words and from the lists",
    async ({ name, kind, lost }) => {
      const { exec } = poppler(name, kind);
      for (const words of ["", recordings[name]![kind].said])
        expect(
          await pagesWithoutTheirPictures({ ...check, said: words, exec }, [1]),
        ).toEqual({ lost: lost ? [1] : [], unsure: [] });
    },
  );

  it("finds each of them, among the chosen pages only, and draws no other", async () => {
    const { exec, drawn } = files(9, { gone: [2, 5, 8], white: [2, 5, 8] });
    expect(
      await pagesWithoutTheirPictures({ ...check, exec }, [8, 1, 2, 3]),
    ).toEqual({ lost: [2, 8], unsure: [] });
    expect(drawn).toEqual([2, 8]);
  });

  it("after words about a picture looks at every chosen page, the likely ones first", async () => {
    const { exec, drawn } = files(4, { gone: [3], white: [3, 5] });
    expect(
      await pagesWithoutTheirPictures(
        { ...check, said, exec },
        [5, 1, 2, 3, 4],
      ),
    ).toEqual({ lost: [3, 5], unsure: [] });
    expect(drawn).toEqual([3, 1, 2, 4, 5]);
  });

  it("is unsure of a picture that Ghostscript gave up and poppler does not draw", async () => {
    const { exec } = files(3, { gone: [2] });
    expect(
      await pagesWithoutTheirPictures({ ...check, said, exec }, [1, 2, 3]),
    ).toEqual({ lost: [], unsure: [2] });
    // Control: with no word of trouble, a picture fewer on a page that looks
    // the same is no news.
    expect(
      await pagesWithoutTheirPictures({ ...check, exec }, [1, 2, 3]),
    ).toEqual({ lost: [], unsure: [] });
  });

  it("is unsure of the pages it could not look at", async () => {
    const { exec } = files(3, { gone: [2], white: [2] });
    const without =
      (tool: string, file: string): PopplerExec =>
      async (command, args, options) => {
        if (command === tool && args.at(-1) === file) throw new Error("no");
        return exec(command, args, options);
      };
    const answer = (how: { exec?: PopplerExec; timeoutMs?: number }) =>
      pagesWithoutTheirPictures({ ...check, exec, ...how }, [1, 2, 3]);
    const none = { lost: [], unsure: [1, 2, 3] };
    expect(await answer({ exec: noPoppler })).toEqual(none);
    expect(await answer({ timeoutMs: 0 })).toEqual(none);
    for (const file of ["input.pdf", "output.pdf"])
      expect(await answer({ exec: without("pdftoppm", file) })).toEqual({
        lost: [],
        unsure: [2],
      });
    // A list that did not come says nothing; the pages still do.
    expect(await answer({ exec: without("pdfimages", "input.pdf") })).toEqual({
      lost: [2],
      unsure: [],
    });
  });

  it("lists the pictures from the first chosen page to the last, and of no other", async () => {
    const { exec } = files(190, { gone: [190], white: [190] });
    const lists: string[][] = [];
    const answer = await pagesWithoutTheirPictures(
      {
        ...check,
        exec: async (command, args, options) => {
          if (command === "pdfimages") lists.push([...args]);
          return exec(command, args, options);
        },
      },
      [185, 190, 180],
    );
    expect(answer).toEqual({ lost: [190], unsure: [] });
    expect(lists).toEqual(
      ["input.pdf", "output.pdf"].map((file) => [
        ...["-list", "-f", "180", "-l", "190"],
        file,
      ]),
    );
  });

  it(`draws no more than ${MAX_PAGES_DRAWN} pages, and names the rest`, async () => {
    const pages = Array.from({ length: MAX_PAGES_DRAWN + 3 }, (_, i) => i + 1);
    const { exec, drawn } = files(pages.length, {});
    const { lost, unsure } = await pagesWithoutTheirPictures(
      { ...check, said, exec },
      pages,
    );
    expect(drawn).toHaveLength(MAX_PAGES_DRAWN);
    expect([lost, unsure]).toEqual([[], pages.slice(MAX_PAGES_DRAWN)]);
  });

  it("asks nothing when nothing was said and no sizes are kept", async () => {
    const answer = (compareSizes: boolean) =>
      pagesWithoutTheirPictures(
        { ...check, compareSizes, exec: noPoppler },
        [1, 2],
      );
    expect(await answer(false)).toEqual({ lost: [], unsure: [] });
    // Control.
    expect((await answer(true)).unsure).toEqual([1, 2]);
  });
});

describe("its limits: no claim it did not see", () => {
  const said = "recoverable image error";
  const check = { original: "input.pdf", copy: "output.pdf", said };

  it("no poppler, a drawing that fails, no time left: the file stays", async () => {
    const { exec, calls } = poppler("pred", "compress");
    for (const run of [
      { timeoutMs: 60_000, exec: noPoppler },
      { timeoutMs: 0, exec },
      {
        timeoutMs: 60_000,
        exec: (async (command, args, options) => {
          if (args.at(-1) === "output.pdf" && command === "pdftoppm")
            throw new Error("poppler failed");
          return exec(command, args, options);
        }) as PopplerExec,
      },
    ])
      expect(await pageWithoutItsPicture({ ...check, ...run })).toBeNull();
    // Control: the same recording with nothing in the way.
    calls.length = 0;
    expect(
      await pageWithoutItsPicture({ ...check, timeoutMs: 60_000, exec }),
    ).toBe(1);
  });

  it("takes no more than half of what the run has left, and 30 seconds", async () => {
    const { exec } = poppler("flate-noise", "compress");
    for (const [timeoutMs, most] of [
      [20_000, 10_000],
      [600_000, PICTURES_MAX_MS],
    ] as const) {
      const given: number[] = [];
      await pageWithoutItsPicture({
        ...check,
        timeoutMs,
        exec: async (command, args, options) => {
          given.push(options.timeout);
          return exec(command, args, options);
        },
      });
      expect(given.length).toBeGreaterThanOrEqual(4);
      expect(Math.max(...given)).toBeLessThanOrEqual(most);
      expect(given[0]).toBeGreaterThan(most / 2);
    }
  });

  it.each([
    ["listed", 300],
    ["not listed", 0],
  ])(`draws no more than ${MAX_PAGES_DRAWN} pages, %s`, async (_, listed) => {
    const list = Array.from(
      { length: listed },
      (_, i) =>
        `   ${i + 1}     0 image     640   480  rgb     3   8  jpeg   no`,
    ).join("\n");
    let drawn = 0;
    const page = drawing(recordings.pred!.before);
    expect(
      await pageWithoutItsPicture({
        ...check,
        timeoutMs: 60_000,
        exec: async (command, args) => {
          if (command === "pdfimages") return { stdout: Buffer.from(list) };
          if (args.at(-1) === "input.pdf") drawn += 1;
          return { stdout: page };
        },
      }),
    ).toBeNull();
    expect(drawn).toBe(MAX_PAGES_DRAWN);
  });

  it("a job that was given up ends, and is not taken for a file without a loss", async () => {
    const abort = new AbortController();
    await expect(
      pageWithoutItsPicture({
        ...check,
        timeoutMs: 60_000,
        signal: abort.signal,
        exec: async (_command, _args, options) => {
          expect(options.signal).toBe(abort.signal);
          throw new AttemptAbortedError();
        },
      }),
    ).rejects.toBeInstanceOf(AttemptAbortedError);
  });
});

describe("Compress PDF", () => {
  const input = pdf("pred");
  const deps = (
    name: string,
    kind: Kind,
    over: Partial<CompressionDeps> = {},
  ): CompressionDeps => ({
    tools: { ghostscript: true, qpdf: false, mutool: false },
    native: compressor(recordings[name]![kind].said, poppler(name, kind).exec),
    repack: async () => smaller,
    ...over,
  });

  it("a colour copy without its picture is replaced by the lossless file, and says so", async () => {
    const run = await runCompression(input, deep, deps("pred", "compress"));
    if (!run.ok) throw new Error(run.kind);
    expect(run.output).toEqual(smaller);
    expect(run.meta).toMatchObject({
      engine: "lossless-js",
      picturesKept: true,
      outputBytes: smaller.length,
    });
  });

  it("CONTROL: a good copy is delivered, with no word of it", async () => {
    const run = await runCompression(
      input,
      deep,
      deps("flate-noise", "compress"),
    );
    if (!run.ok) throw new Error(run.kind);
    expect(run.output).toEqual(VALID);
    expect(run.meta).not.toHaveProperty("picturesKept");
  });

  it("where no smaller file can be made without loss, the upload comes back and it is still said", async () => {
    const run = await runCompression(
      input,
      deep,
      deps("pred", "compress", {
        repack: async () => withMore("pred", "larger"),
      }),
    );
    if (!run.ok) throw new Error(run.kind);
    expect(run.output).toEqual(input);
    expect(run.meta.picturesKept).toBe(true);
  });

  it("a gray copy has no lossless file to give: it is refused, with the page", async () => {
    const run = await runCompression(
      input,
      { ...deep, grayscale: true },
      deps("pred", "gray"),
    );
    expect(run).toMatchObject({
      ok: false,
      kind: "picture_lost",
      page: 1,
      message: compressPictureLostMessage(1, true),
    });
  });

  it("Ghostscript, which is no longer quiet, has room for very many lines", async () => {
    let room = 0;
    const run = createNativeCompressor(resolveNativeCompressionConfig({}), {
      exec: async (_command, _args, options) => {
        room = options.maxBuffer;
      },
      fs: disk().fs,
      readLetters: async () => null,
    });
    await run(input, { engine: "ghostscript", options: deep });
    // A run whose words pass it is killed, and the visitor gets no file.
    const line =
      "The only Downsample filter for monochrome images is Subsample, ignoring request.\n";
    expect(room).toBeGreaterThan(500_000 * line.length);
  });

  it("so is a colour copy when the upload cannot be repacked", async () => {
    const run = await runCompression(
      input,
      deep,
      deps("pred", "compress", {
        repack: async () => {
          throw new Error("unreadable");
        },
      }),
    );
    expect(run).toMatchObject({ ok: false, kind: "picture_lost" });
  });

  it("a target size never ships a rung that lost a picture", async () => {
    let runs = 0;
    const lossy: CompressionDeps["native"] = async () => {
      runs += 1;
      throw new PictureLostError(1);
    };
    const options = { ...deep, targetBytes: 200 };
    const first = await runCompression(
      input,
      options,
      deps("pred", "compress", { native: lossy }),
    );
    if (!first.ok) throw new Error(first.kind);
    // One look is enough: the next rung has the same picture.
    expect(runs).toBe(1);
    expect(first.output).toEqual(smaller);
    expect(first.meta).toMatchObject({
      picturesKept: true,
      target: { targetBytes: 200, met: false, stoppedBy: "picture_lost" },
    });
    // An earlier rung that kept it may ship.
    runs = 0;
    const good = VALID;
    const second = await runCompression(
      input,
      options,
      deps("pred", "compress", {
        native: async (pdf, ctx) => {
          if (runs) return lossy!(pdf, ctx);
          runs += 1;
          return good;
        },
      }),
    );
    if (!second.ok) throw new Error(second.kind);
    expect(second.output).toEqual(good);
    expect(second.meta).not.toHaveProperty("picturesKept");
    expect(second.meta.target?.stoppedBy).toBe("picture_lost");
  });

  it("the job record and the download facts say it; the refusal is final", async () => {
    const job = (options: object) =>
      ({
        tool: "compress-pdf",
        inputs: [
          { bytes: input, filename: "a.pdf", contentType: "application/pdf" },
        ],
        options,
      }) as never;
    const done = await createCompressionProcessor(
      deps("pred", "compress"),
    ).process(job({ ...deep }));
    expect(done).toMatchObject({
      ok: true,
      meta: { picturesKept: true },
      results: { compression: { picturesKept: true } },
    });
    const refused = await createCompressionProcessor(
      deps("pred", "gray"),
    ).process(job({ ...deep, grayscale: true }));
    expect(refused).toMatchObject({
      ok: false,
      error: {
        code: "unprocessable_entity",
        retryable: false,
        message: compressPictureLostMessage(1, true),
      },
    });
  });
});

describe("PDF to PDF/A", () => {
  const deps = (name: string, exec = poppler(name, "pdfa").exec) =>
    ({
      ghostscript: archiver("", exec),
      inspectOutput: async () => ({
        ok: true,
        problems: [],
        part: "2",
        conformance: "B",
      }),
    }) as unknown as PdfArchiveDeps;

  it("a copy without its picture is refused, with the page; a good one is delivered", async () => {
    const input = pdf("pred");
    expect(await runPdfToPdfA(input, deps("pred"))).toEqual({
      ok: false,
      kind: "picture_lost",
      page: 1,
      message: pdfaPictureLostMessage(1),
    });
    expect((await runPdfToPdfA(input, deps("flate-noise"))).ok).toBe(true);
    // What Ghostscript says is heard too, where the lists agree.
    const sameList: PopplerExec = async (command, args) =>
      poppler("pred", "pdfa").exec(
        command,
        command === "pdfimages" ? ["-list", "input.pdf"] : args,
        {} as never,
      );
    const run = (said: string) =>
      runPdfToPdfA(input, {
        ...deps("pred"),
        ghostscript: archiver(said, sameList),
      });
    expect((await run("")).ok).toBe(true);
    expect(await run("recoverable image error")).toMatchObject({
      kind: "picture_lost",
    });
    // Control: it is the check that refuses.
    expect((await runPdfToPdfA(input, deps("pred", noPoppler))).ok).toBe(true);
  });

  it("the job fails for good, in those words", async () => {
    const result = await createPdfArchiveProcessor(deps("pred")).process({
      tool: "pdf-to-pdfa",
      inputs: [
        {
          bytes: pdf("pred"),
          filename: "a.pdf",
          contentType: "application/pdf",
        },
      ],
      options: {},
    } as never);
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "unprocessable_entity",
        retryable: false,
        message: pdfaPictureLostMessage(1),
      },
    });
  });
});

describe("what a visitor is told", () => {
  it("names the page, and says the original is unchanged", () => {
    for (const text of [
      compressPictureLostMessage(3, true),
      compressPictureLostMessage(3, false),
      pdfaPictureLostMessage(3),
    ]) {
      expect(text).toContain("on page 3");
      expect(text).toContain("Your original file is unchanged.");
      expect(text).not.toMatch(/\u2014|\b(?:simply|just|gs|poppler)\b/);
    }
    expect(compressPictureLostMessage(3, true)).toContain("gray copy");
  });
});

describe("before Ghostscript", () => {
  it("a file that needs it reaches Ghostscript repaired, and is compared as it was uploaded", async () => {
    const input = pdf("jpx-rgb");
    for (const tool of ["compress", "pdfa"] as const) {
      const at = disk();
      const seen: string[] = [];
      const exec: PopplerExec = async (command, args) => {
        seen.push(path.basename(args.at(-1)!));
        return poppler("flate-noise", tool).exec(command, args, {} as never);
      };
      if (tool === "compress")
        await compressor(
          "recoverable image error",
          exec,
          at,
        )(input, {
          engine: "ghostscript",
          options: deep,
        });
      else await archiver("", exec, at).convertToPdfA(input, PDFA);
      expect(at.files["upload.pdf"], tool).toEqual(input);
      expect(at.files["input.pdf"], tool).toEqual(
        await repairHere(input, { timeoutMs: 1 }),
      );
      expect(seen[0], tool).toBe("upload.pdf");
    }
  });

  it("a file that only lists the kinds of picture there are has none", () => {
    const has = (text: string) => mayHavePictures(Buffer.from(text));
    const kinds =
      "/ProcSet [/PDF /Text /ImageB /ImageC /ImageI] /ImageMask true";
    expect(has(kinds)).toBe(false);
    for (const end of ["", " ", "\n", "/Width 9", ">>"])
      expect(has(`${kinds} /Subtype /Image${end}`)).toBe(true);
    for (const name of ["flate-ok", "jpx-rgb", "jpx-cmyk", "pred"])
      expect(mayHavePictures(pdf(name)), name).toBe(true);
  });

  it("every other file reaches it byte for byte, and is not even read", async () => {
    const at = disk();
    const input = pdf("flate-ok");
    await compressor(
      "",
      noPoppler,
      at,
    )(input, {
      engine: "ghostscript",
      options: deep,
    });
    expect(at.files).toEqual({ "input.pdf": input });
    let asked = 0;
    const repair = async () => {
      asked += 1;
      throw new Error("unreadable");
    };
    const text = (words: string) => new TextEncoder().encode(words);
    for (const file of [input, VALID, text("%PDF /Crypt /Encrypt 5 0 R")])
      expect(await withReadablePictures(file, { repair, timeoutMs: 1 })).toBe(
        file,
      );
    expect(asked).toBe(0);
    // Control: it is asked for the others, and a failure leaves the file.
    for (const file of [pdf("jpx-rgb"), text("%PDF [/Crypt /DCTDecode]")]) {
      asked = 0;
      expect(await withReadablePictures(file, { repair, timeoutMs: 1 })).toBe(
        file,
      );
      expect(asked).toBe(1);
    }
    // It leaves Ghostscript most of the time the run has.
    let given = 0;
    await withReadablePictures(pdf("jpx-rgb"), {
      repair: async (_, options) => {
        given = options.timeoutMs;
        return null;
      },
      timeoutMs: 120_000,
    });
    expect(given).toBe(30_000);
    // A job that was given up ends there.
    await expect(
      withReadablePictures(pdf("jpx-rgb"), {
        repair: async () => {
          throw new AttemptAbortedError();
        },
        timeoutMs: 1,
      }),
    ).rejects.toBeInstanceOf(AttemptAbortedError);
  });
});

describe("the repair in a process of its own", () => {
  beforeAll(async () => {
    expect(await startIsolation()).toBe(true);
  }, 60_000);
  afterAll(() => stopIsolation());

  it("gives the same file, for both tools", async () => {
    const run = { timeoutMs: 60_000 };
    for (const { repairPictures } of [
      isolatedCompressionSeams(),
      isolatedGhostscriptSeams(),
    ]) {
      expect(readsInChild(repairPictures)).toBe(true);
      const repaired = await repairPictures(pdf("jpx-rgb"), run);
      expect(repaired).not.toBeNull();
      expect(repaired).toEqual(await repairHere(pdf("jpx-rgb"), run));
      // An answer, not a crash: nothing to put right, and no PDF.
      expect(await repairPictures(pdf("flate-ok"), run)).toBeNull();
      expect(await repairPictures(new Uint8Array(9), run)).toBeNull();
    }
  }, 60_000);

  it("is ended at its limit, and the file goes on as it came", async () => {
    const { repairPictures } = isolatedCompressionSeams(process.env, {
      entry: path.resolve(__dirname, "../../../tests/isolate/bad.child.ts"),
      wallMs: 300,
    });
    const spins = new TextEncoder().encode("%PDF-1.7 /Crypt JOB:spin");
    const run = { timeoutMs: 60_000 };
    await expect(repairPictures(spins, run)).rejects.toMatchObject({
      name: "ReadStoppedError",
      at: "timeout",
    });
    expect(
      await withReadablePictures(spins, { ...run, repair: repairPictures }),
    ).toBe(spins);
  }, 60_000);
});

describe("the start-up proof", () => {
  /** An image whose Ghostscript and poppler answer as recorded for each probe. */
  const image = (seen: PopplerExec | null = null, good = "flate-noise") => {
    const which = (input: Uint8Array) =>
      Buffer.from(input).equals(Buffer.from(pictureLeftOut())) ? "pred" : good;
    const said = "recoverable image error";
    const exec = (input: Uint8Array, kind: Kind) =>
      seen ?? poppler(which(input), kind).exec;
    return {
      compression: {
        tools: { ghostscript: true, qpdf: false, mutool: false },
        native: (input, ctx) =>
          compressor(said, exec(input, "compress"))(input, ctx),
      } as CompressionDeps,
      pdfArchive: {
        ghostscript: {
          convertToPdfA: (input: Uint8Array, options: typeof PDFA) =>
            archiver("", exec(input, "pdfa")).convertToPdfA(input, options),
        },
        inspectOutput: async () => ({
          ok: true,
          problems: [],
          part: "2",
          conformance: "B",
        }),
      } as unknown as PdfArchiveDeps,
    };
  };

  it("health: its three files are the recorded ones", () => {
    expect(pictureCopied()).toEqual(pdf("flate-ok"));
    expect(pictureLeftOut()).toEqual(pdf("pred"));
    expect(pictureRepaired()).toEqual(pdf("jpx-rgb"));
  });

  it("is true where the loss is seen and the good files pass", async () => {
    expect(await provesPicturesKept({}, image())).toBe(true);
  });

  it("is false without poppler, and says what was handed over", async () => {
    const blind = image(noPoppler);
    expect(await provesPicturesKept({}, blind)).toBe(false);
    expect(await compressPicturesProblem({}, blind.compression)).toBe(
      `Compress PDF ${NOT_SEEN}`,
    );
    expect(await pdfaPicturesProblem({}, blind.pdfArchive)).toBe(
      `PDF to PDF/A ${NOT_SEEN}`,
    );
  });

  it("is false when only one of the two tools sees it", async () => {
    const [seeing, blind] = [image(), image(noPoppler)];
    expect(
      await provesPicturesKept({}, { ...seeing, pdfArchive: blind.pdfArchive }),
    ).toBe(false);
    expect(
      await provesPicturesKept(
        {},
        { ...seeing, compression: blind.compression },
      ),
    ).toBe(false);
  });

  it("is false where a good file is refused, for each tool", async () => {
    const strict = image(null, "jpx-rgb");
    expect(await compressPicturesProblem({}, strict.compression)).toBe(
      "Compress PDF refused a good copy",
    );
    expect(await pdfaPicturesProblem({}, strict.pdfArchive)).toMatch(
      /refused a good copy: picture_lost/,
    );
  });

  it("is false without Ghostscript, and at its time limit", async () => {
    const none = {
      tools: { ghostscript: false, qpdf: false, mutool: false },
    } as CompressionDeps;
    expect(await provesPicturesKept({}, { compression: none })).toBe(false);
    const hangs = {
      ...image().compression,
      native: () => new Promise<never>(() => {}),
    };
    expect(await provesPicturesKept({}, { compression: hangs }, 5)).toBe(false);
  });
});
