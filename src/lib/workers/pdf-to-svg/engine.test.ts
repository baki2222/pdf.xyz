/**
 * The engine over a source that behaves the way mutool was seen to behave:
 * it writes pages in order and stops at the one it cannot draw.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { PDFDocument, PDFName, PDFRawStream, type PDFContext } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { AttemptAbortedError } from "../attempt-abort";
import { encryptPdf } from "@/tests/encrypted-pdf";
import { mutoolTiles } from "@/tests/mutool-tile";
import recordings from "@/tests/fixtures/pdf-to-svg/outlined-letters.json";
import { FOUR_INKS_JPEG } from "./proof-pictures";
import { PROOF_TILES, tilesPdf } from "./proof-tiles";
import {
  runPdfToSvg,
  SVG_FAILED,
  SVG_TIMEOUT,
  SVG_UNSUPPORTED,
  type DrawEnd,
  type OpenSvgSource,
  type PdfToSvgDeps,
  type PdfToSvgRequest,
  type SvgSource,
} from "./engine";

const fixture = (name: string) =>
  readFileSync(
    path.join(process.cwd(), `src/tests/fixtures/pdf-to-svg/${name}.svg`),
    "utf8",
  );
const DRAWING = fixture("even-odd-shapes");
const SCAN = fixture("scan");

async function pdfOf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let n = 0; n < pages; n++)
    doc.addPage([960, 540]).drawRectangle({ width: 9, height: 9 });
  return doc.save();
}

/** Locked the way today's programs do it, with the page tree locked too. */
const locked = async (pages: number, userPassword: string) =>
  encryptPdf(await pdfOf(pages), {
    userPassword,
    ownerPassword: "the owner's",
    objectStreams: true,
  });

/** What each page does: draws this, or ends the run this way. */
type PageOf = (page: number) => string | null | Exclude<DrawEnd, "done">;

function source(
  pageOf: PageOf = () => DRAWING,
  has = Infinity,
  /** What the PDF's own pages show; by default nothing where the SVG is empty. */
  isBlank: (page: number) => boolean = () => true,
) {
  const runs: number[][] = [];
  const times: number[] = [];
  const looked: { original: Uint8Array; pages: number[] }[] = [];
  let closed = 0;
  const open: OpenSvgSource = async () => ({
    async draw(pages, timeoutMs) {
      runs.push([...pages]);
      times.push(timeoutMs);
      const drawn: (string | null)[] = [];
      for (const page of pages) {
        if (page > has) break;
        const one = pageOf(page);
        if (one === "failed" || one === "timeout" || one === "full")
          return { pages: drawn, end: one };
        drawn.push(one);
      }
      return { pages: drawn, end: "done" };
    },
    async blank(original, pages) {
      looked.push({ original, pages: [...pages] });
      return pages.filter(isBlank);
    },
    async close() {
      closed++;
    },
  });
  return { open, runs, times, looked, closed: () => closed };
}

/** A source whose folder cannot be removed. */
const stuck =
  (inner: OpenSvgSource): OpenSvgSource =>
  async (...args) => ({
    ...(await inner(...args)),
    close: () => Promise.reject(new Error("EBUSY")),
  });

const run = (
  pdf: Uint8Array,
  deps: PdfToSvgDeps,
  request: Partial<PdfToSvgRequest> = {},
  signal?: AbortSignal,
) =>
  runPdfToSvg(pdf, deps, signal, {
    letters: "shapes",
    pages: null,
    stem: "plan",
    ...request,
  });

async function made(...args: Parameters<typeof run>) {
  const result = await run(...args);
  if (!result.ok) throw new Error(`${result.kind}: ${result.message}`);
  return result;
}

describe("the download", () => {
  it("comes, or says it was stopped, when the folder cannot be removed", async () => {
    const pdf = await pdfOf(1);
    const { open } = source();
    expect((await made(pdf, { open: stuck(open) })).filenameExt).toBe("svg");
    const stop = new AbortController();
    const stopped = run(
      pdf,
      {
        open: async (...args) => {
          stop.abort();
          return stuck(open)(...args);
        },
      },
      {},
      stop.signal,
    );
    await expect(stopped).rejects.toBeInstanceOf(AttemptAbortedError);
  });

  it("is one SVG for one page", async () => {
    const result = await made(await pdfOf(1), source());
    expect(result).toMatchObject({
      filenameExt: "svg",
      contentType: "image/svg+xml",
      meta: { pageCount: 1, made: 1, outputBytes: result.output.byteLength },
    });
    expect(new TextDecoder().decode(result.output)).toMatch(
      /^<svg [^>]*width="960pt" height="540pt"/,
    );
  });

  it("is a ZIP for more, each page under its own number", async () => {
    const { output, findings, contentType } = await made(
      await pdfOf(12),
      source(),
      { pages: "2-3, 11" },
    );
    expect(contentType).toBe("application/zip");
    const zip = await JSZip.loadAsync(output);
    expect(Object.keys(zip.files)).toEqual([
      "plan-page-02.svg",
      "plan-page-03.svg",
      "plan-page-11.svg",
    ]);
    expect(await zip.file("plan-page-02.svg")!.async("string")).toMatch(
      /^<svg /,
    );
    expect(findings).toMatchObject({ pageCount: 12, made: [2, 3, 11] });
  });

  it("asks only for the pages chosen, and hands on the choice of letters", async () => {
    const drawn = source();
    const asked: string[] = [];
    await made(
      await pdfOf(9),
      {
        open: (pdf, letters, ...rest) => {
          asked.push(letters);
          return drawn.open(pdf, letters, ...rest);
        },
      },
      { pages: "8-", letters: "text" },
    );
    expect(drawn.runs).toEqual([[8, 9]]);
    expect(asked).toEqual(["text"]);
    expect(drawn.closed()).toBe(1);
  });

  it("says which pages are only a picture", async () => {
    const { findings } = await made(
      await pdfOf(4),
      source((page) => (page % 2 ? SCAN : DRAWING)),
    );
    expect(findings.pictureOnly).toEqual([1, 3]);
    expect(findings).not.toHaveProperty("empty");
  });

  it("brings a page with nothing on it, and says which one it is", async () => {
    const SHEET = DRAWING.replace(
      /(<svg [^>]*>)[^]*(<\/svg>)/,
      '$1<path d="M0 0H960V540H0Z" fill="#ffffff"/>$2',
    );
    expect(SHEET.length).toBeLessThan(DRAWING.length);
    const pages: PageOf = (page) =>
      page === 2 ? SHEET : page === 3 ? SCAN : DRAWING;
    const pdf = await pdfOf(3);
    const drawn = source(pages);
    const { findings } = await made(pdf, drawn);
    expect(findings).toMatchObject({
      made: [1, 2, 3],
      pictureOnly: [3],
      empty: [2],
    });
    // The PDF is asked, as it came, and only about the page in doubt.
    expect(drawn.looked).toEqual([{ original: pdf, pages: [2] }]);
  });

  // Until 2026-12-27 an empty SVG was called a blank page, also when the PDF's
  // page had a picture that one of our own steps had lost.
  it("does not call a page blank that shows something in the PDF", async () => {
    const EMPTY = DRAWING.replace(/(<svg [^>]*>)[^]*(<\/svg>)/, "$1$2");
    const pages: PageOf = (page) => (page > 1 ? EMPTY : DRAWING);
    const { findings } = await made(
      await pdfOf(3),
      source(pages, Infinity, (page) => page === 3),
    );
    expect(findings).toMatchObject({ made: [1, 3], empty: [3] });
    expect(findings.leftOut.unreadable).toEqual([2]);
    const only = await run(await pdfOf(1), {
      ...source(
        () => EMPTY,
        Infinity,
        () => false,
      ),
    });
    expect(only).toMatchObject({ ok: false, kind: "no_page" });
    expect(!only.ok && only.message).toMatch(/the page could not be drawn/);
  });
});

describe("letters with an outline", () => {
  const frame = (inside: string) =>
    DRAWING.replace(/(<svg [^>]*>)[^]*(<\/svg>)/, (_, a, b) => a + inside + b);
  const TEXT = frame(
    '<text fill="#ff0000" font-size="9" font-family="A"><tspan y="50" x="10">A</tspan></text>',
  );
  const SHAPES = frame(
    '<use xlink:href="#a" stroke-width=".1" transform="matrix(9,0,0,-9,10,50)" fill="none" stroke="#ff0000"/>',
  );
  const withContent = async (content: string) => {
    const doc = await PDFDocument.load(await pdfOf(2));
    const stream = doc.context.register(doc.context.stream(content));
    doc.getPage(0).node.set(PDFName.of("Contents"), stream);
    return doc.save();
  };
  /** Which letters were asked for, and what became of page 1. */
  async function drawn(
    content: string,
    letters: "text" | "shapes" = "text",
    shapes: string[] = [SHAPES, DRAWING],
    page = TEXT,
  ) {
    const asked: string[] = [];
    const { open } = source(() => page);
    const { output, findings } = await made(
      await withContent(content),
      {
        open: async (...args) => {
          const inner = await open(...args);
          return {
            ...inner,
            draw: async (pages, ms, as = args[1]) => {
              asked.push(as);
              return as === "shapes" && letters === "text"
                ? { pages: shapes, end: "done" as const }
                : inner.draw(pages, ms);
            },
          };
        },
      },
      { letters },
    );
    const zip = await JSZip.loadAsync(output);
    const svg = await zip.file("plan-page-1.svg")!.async("string");
    const line = svg.includes('fill="none" stroke="#ff0000" stroke-width=".9"');
    return { asked, line, compare: findings.compare };
  }

  it("are drawn a second time as shapes, to see the line", async () => {
    expect(await drawn("BT 2 Tr (A) Tj ET")).toEqual({
      asked: ["text", "shapes"],
      line: true,
      compare: undefined,
    });
    // Nobody pays for it without such letters.
    expect((await drawn("BT 0 Tr (A) Tj 3 Tr ET")).asked).toEqual(["text"]);
    expect((await drawn("BT 2 Tr (A) Tj ET", "shapes")).asked).toEqual([
      "shapes",
    ]);
  });

  it("are named when that drawing does not come", async () => {
    for (const [shapes, compare] of [
      [[], [1, 2]],
      [[SHAPES], [2]],
      [[SHAPES.replace("</svg>", ""), DRAWING], [1]],
      // It came, and the letter is not where the text has it.
      [[SHAPES.replace("10,50", "30,50"), DRAWING], [1]],
    ] as const)
      expect(
        (await drawn("BT 2 Tr (A) Tj ET", "text", [...shapes])).compare,
      ).toEqual(compare);
    // A page without letters has no outline to compare.
    expect(
      (
        await drawn(
          "BT 2 Tr (A) Tj ET",
          "text",
          [],
          frame('<path d="M1 1H9V9Z"/>'),
        )
      ).compare,
    ).toBeUndefined();
  });
});

it("asks nothing more about a page that is too large", async () => {
  const doc = await PDFDocument.load(await pdfOf(2));
  const stream = doc.context.register(doc.context.stream("BT 2 Tr (A) Tj ET"));
  doc.getPage(0).node.set(PDFName.of("Contents"), stream);
  const drawn = source((page) => (page === 1 ? null : DRAWING));
  await made(await doc.save(), drawn, { letters: "text" });
  expect(drawn.runs).toEqual([[1, 2], [2]]);
});

describe("letters as shapes with an outline", () => {
  const { shapes, text } = recordings.s2;
  /** Pages 1 and 3 have such letters. */
  async function drawn(other: Awaited<ReturnType<SvgSource["draw"]>>) {
    const asked: [string, number[]][] = [];
    const { open } = source((page) => (page === 2 ? DRAWING : shapes));
    const { output, findings } = await made(await pdfOf(3), {
      open: async (...args) => {
        const inner = await open(...args);
        return {
          ...inner,
          draw: async (pages, ms, as = args[1]) => {
            asked.push([as, [...pages]]);
            return as === "text" ? other : inner.draw(pages, ms);
          },
        };
      },
    });
    const zip = await JSZip.loadAsync(output);
    const widths = await Promise.all(
      [1, 3].map(
        async (n) =>
          / stroke="#ff00ff" stroke-width="([^"]*)"/.exec(
            await zip.file(`plan-page-${n}.svg`)!.async("string"),
          )?.[1],
      ),
    );
    return { asked, widths, compare: findings.compare };
  }

  // The PDF alone does not say it: the first drawing does.
  it("are drawn a second time as text, on the pages that have them", async () => {
    expect(await drawn({ pages: [text, text], end: "done" })).toEqual({
      asked: [
        ["shapes", [1, 2, 3]],
        ["text", [1, 3]],
      ],
      widths: ["2", "2"],
      compare: undefined,
    });
  });

  it("are named when that drawing does not come", async () => {
    const compares = async (pages: (string | null)[], end: DrawEnd) =>
      (await drawn({ pages, end })).compare;
    expect(await compares([], "failed")).toEqual([1, 3]);
    expect(await compares([text], "timeout")).toEqual([3]);
    expect(await compares([null, text], "done")).toEqual([1]);
    expect(await compares([text, "<svg>"], "done")).toEqual([3]);
  });

  it("stop with the attempt while they are drawn again", async () => {
    const drawing = source(() => shapes);
    const stop = new AbortController();
    const stopped = run(
      await pdfOf(1),
      {
        open: async (...args) => {
          const inner = await drawing.open(...args);
          return {
            ...inner,
            draw: async (pages, ms, as) => {
              if (as !== "text") return inner.draw(pages, ms);
              // What was drawn by then is no reason to go on.
              stop.abort();
              return { pages: [text], end: "failed" };
            },
          };
        },
      },
      {},
      stop.signal,
    );
    await expect(stopped).rejects.toBeInstanceOf(AttemptAbortedError);
    expect(drawing.closed()).toBe(1);
  });

  it("get what is left of the job's time the second time", async () => {
    const { open } = source(() => shapes);
    let clock = 0;
    const given: number[] = [];
    const { findings } = await made(await pdfOf(1), {
      now: () => clock,
      bounds: { drawMs: 100 },
      open: async (...args) => {
        const inner = await open(...args);
        return {
          ...inner,
          draw: async (pages, ms, as) => {
            given.push(ms);
            clock += 70;
            return as === "text"
              ? { pages: [text], end: "done" }
              : inner.draw(pages, ms);
          },
        };
      },
    });
    expect(given).toEqual([100, 30]);
    expect(findings.compare).toBeUndefined();
  });

  it("are drawn once when the job's time is over, and named", async () => {
    let asked = 0;
    const { open } = source(() => shapes);
    let clock = 0;
    const { findings } = await made(await pdfOf(1), {
      now: () => clock,
      bounds: { drawMs: 100 },
      open: async (...args) => {
        const inner = await open(...args);
        return {
          ...inner,
          draw: async (pages, ms) => {
            asked++;
            clock += 100;
            return inner.draw(pages, ms);
          },
        };
      },
    });
    expect(asked).toBe(1);
    expect(findings).toMatchObject({ made: [1], compare: [1] });
  });
});

it("names a page whose repeating pattern could not be put right", async () => {
  const tiled = async (box: boolean) => {
    const doc = await PDFDocument.load(await tilesPdf());
    for (const [, one] of doc.context.enumerateIndirectObjects())
      if (one instanceof PDFRawStream && !box)
        one.dict.delete(PDFName.of("BBox"));
    doc.addPage();
    const page = mutoolTiles(PROOF_TILES, { inForms: box });
    const { findings } = await made(
      await doc.save(),
      source((n) => (n === 1 ? page : DRAWING)),
    );
    return findings.compare;
  };
  expect(await tiled(false)).toEqual([1]);
  expect(await tiled(true)).toBeUndefined();
});

it("asks the PDF as it came whether a page is blank, not the changed one", async () => {
  const pdf = await tilesPdf();
  const drawn = source(() =>
    DRAWING.replace(/(<svg [^>]*>)[^]*(<\/svg>)/, "$1$2"),
  );
  let opened: Uint8Array | undefined;
  await made(pdf, {
    open: async (...args) => {
      opened = args[0];
      return drawn.open(...args);
    },
  });
  expect(opened).not.toEqual(pdf);
  expect(drawn.looked).toEqual([{ original: pdf, pages: [1] }]);
});

describe("colours made for print", () => {
  const picturesKept = (pdf: Uint8Array) => ({ pdf, lost: [], unsure: [] });
  const COLOURS = PDFName.of("ColorSpace");
  /** Three pages; the second has a JPEG in four inks. */
  async function printed() {
    const doc = await PDFDocument.load(await pdfOf(3));
    const { context }: { context: PDFContext } = doc;
    const X = context.register(
      context.stream(FOUR_INKS_JPEG, {
        Type: "XObject",
        Subtype: "Image",
        Width: 16,
        Height: 16,
        BitsPerComponent: 8,
        ColorSpace: "DeviceCMYK",
        Filter: "DCTDecode",
      }),
    );
    doc
      .getPage(1)
      .node.set(PDFName.of("Resources"), context.obj({ XObject: { X } }));
    return doc.save({ useObjectStreams: false });
  }
  const has = (bytes: Uint8Array | undefined, what: string) =>
    Buffer.from(bytes!).includes(what);

  async function drawn(
    deps: Partial<PdfToSvgDeps>,
    pages: string | null = null,
  ) {
    let opened: Uint8Array | undefined;
    const { open } = source();
    const { findings } = await made(
      await printed(),
      {
        open: (pdf, ...rest) => {
          opened = pdf;
          return open(pdf, ...rest);
        },
        ...deps,
      },
      { pages },
    );
    return { opened, printColours: findings.printColours };
  }

  it("go through Ghostscript first, before any picture is changed", async () => {
    let given: Uint8Array | undefined;
    let time = 0;
    const { opened, printColours } = await drawn({
      toScreenColours: async (pdf, _pages, timeoutMs) => {
        given = pdf;
        time = timeoutMs;
        const doc = await PDFDocument.load(pdf);
        doc.catalog.set(PDFName.of("Screened"), PDFName.of("Yes"));
        // Still a JPEG that needs the filter, with the look of a screen.
        for (const [, one] of doc.context.enumerateIndirectObjects())
          if (one instanceof PDFRawStream && one.dict.has(COLOURS))
            one.dict.set(
              COLOURS,
              doc.context.obj([
                "DeviceN",
                ["A", "B", "C", "D"],
                "DeviceRGB",
                {},
              ]),
            );
        return picturesKept(await doc.save({ useObjectStreams: false }));
      },
    });
    expect(has(given, "/DCTDecode")).toBe(true);
    expect(has(given, "/Crypt")).toBe(false);
    expect(has(opened, "/Screened")).toBe(true);
    expect(has(opened, "/Crypt")).toBe(true);
    expect(time).toBe(60_000);
    expect(printColours).toBeUndefined();
  });

  it("are named, and the pages still come, when that fails", async () => {
    const failing = await drawn({
      toScreenColours: () => Promise.reject(new Error("timeout")),
    });
    expect(failing.printColours).toBe("kept");
    expect(has(failing.opened, "/Crypt")).toBe(true);
    expect((await drawn({})).printColours).toBe("kept");
  });

  it("stop with the attempt: Ghostscript gets the job's own signal", async () => {
    const stop = new AbortController();
    const { open } = source();
    const got: (AbortSignal | undefined)[] = [];
    const stopped = run(
      await printed(),
      {
        open,
        toScreenColours: async (pdf, _pages, _ms, signal) => {
          got.push(signal);
          stop.abort();
          return picturesKept(pdf);
        },
      },
      {},
      stop.signal,
    );
    await expect(stopped).rejects.toBeInstanceOf(AttemptAbortedError);
    expect(got).toEqual([stop.signal]);
    expect(got[0]?.aborted).toBe(true);
  });

  it("are not looked for on a page that nobody chose", async () => {
    const never = () => Promise.reject(new Error("asked"));
    const other = await drawn({ toScreenColours: never }, "1, 3");
    expect(other.printColours).toBeUndefined();
  });

  it("use the job's time, not more of it", async () => {
    let clock = 0;
    const slow = source();
    await made(await printed(), {
      open: slow.open,
      now: () => clock,
      bounds: { drawMs: 1000, runMs: 900 },
      toScreenColours: async (pdf, _pages, ms) => {
        expect(ms).toBe(1000);
        clock += 600;
        return picturesKept(pdf);
      },
    });
    expect(slow.times).toEqual([400]);
  });
});

describe("a picture that is lost on the way to screen colours", () => {
  /** Pages in print colours, and a Ghostscript that loses pictures of some. */
  const run = async (
    count: number,
    pictures: { lost?: number[]; unsure?: number[] },
    how: { pages?: string | null; same?: boolean } = {},
  ) => {
    const doc = await PDFDocument.create();
    for (let n = 0; n < count; n += 1)
      doc
        .addPage([960, 540])
        .node.set(
          PDFName.of("Contents"),
          doc.context.register(doc.context.stream("1 0 0 0 k 0 0 9 9 re f")),
        );
    const drawn = source();
    const asked: (readonly number[])[] = [];
    const ran = await runPdfToSvg(
      await doc.save(),
      {
        ...drawn,
        toScreenColours: async (_pdf, pages) => {
          asked.push(pages);
          // Another number of pages is a copy that is not used.
          const pdf = await pdfOf(how.same === false ? count + 1 : count);
          return { pdf, lost: [], unsure: [], ...pictures };
        },
      },
      undefined,
      { letters: "shapes", pages: how.pages ?? null, stem: "p" },
    );
    return { ran, runs: drawn.runs, asked };
  };

  it("leaves its page out, names it, and brings the others", async () => {
    const { ran, runs, asked } = await run(5, { lost: [4, 2] });
    expect(ran.ok && ran.findings.made).toEqual([1, 3, 5]);
    expect(ran.ok && ran.findings.leftOut).toEqual({
      tooLarge: [],
      unreadable: [2, 4],
      notReached: [],
    });
    expect(ran.ok && ran.findings.compare).toBeUndefined();
    expect(runs).toEqual([[1, 3, 5]]);
    expect(asked).toEqual([[1, 2, 3, 4, 5]]);
    expect((await run(5, {}, { pages: "2,5" })).asked).toEqual([[2, 5]]);
  });

  it("refuses a job that has no other page, in words that are true", async () => {
    const { ran, runs } = await run(3, { lost: [2] }, { pages: "2" });
    expect(!ran.ok && [ran.kind, ran.message]).toEqual([
      "no_page",
      "No SVG was made: the page could not be drawn in full. Repair PDF may help, or make a picture of it with PDF to PNG.",
    ]);
    expect(runs).toEqual([]);
  });

  it("names a page to compare when nobody could tell", async () => {
    const { ran } = await run(3, { unsure: [3] });
    expect(ran.ok && ran.findings.made).toEqual([1, 2, 3]);
    expect(ran.ok && ran.findings.compare).toEqual([3]);
  });

  it("says nothing of a copy that is not used", async () => {
    const { ran } = await run(3, { lost: [1], unsure: [2] }, { same: false });
    expect(ran.ok && ran.findings).toMatchObject({
      made: [1, 2, 3],
      printColours: "kept",
    });
    expect(ran.ok && ran.findings.compare).toBeUndefined();
  });
});

describe("pages that are left out", () => {
  it("names a page that cannot be drawn and brings the others", async () => {
    const drawn = source((page) => (page === 3 ? "failed" : DRAWING));
    const { findings } = await made(await pdfOf(5), drawn);
    expect(findings.made).toEqual([1, 2, 4, 5]);
    expect(findings.leftOut).toEqual({
      tooLarge: [],
      unreadable: [3],
      notReached: [],
    });
    expect(drawn.runs).toEqual([
      [1, 2, 3, 4, 5],
      [3, 4, 5],
      [4, 5],
    ]);
  });

  it("names a page that is too large, too slow or too much for the disk", async () => {
    const { findings } = await made(
      await pdfOf(5),
      source((page) =>
        page === 2 ? null : page === 3 ? "timeout" : page === 4 ? "full" : SCAN,
      ),
    );
    expect(findings.made).toEqual([1, 5]);
    expect(findings.leftOut.tooLarge).toEqual([2, 3, 4]);
  });

  it("does not hand over what the cleaner refused", async () => {
    const { findings } = await made(
      await pdfOf(3),
      source((page) => (page === 2 ? "<svg><a></svg>" : DRAWING)),
    );
    expect(findings.made).toEqual([1, 3]);
    expect(findings.leftOut.unreadable).toEqual([2]);
    const over = await made(await pdfOf(2), {
      ...source((page) => (page === 2 ? SCAN : DRAWING)),
      bounds: { pageBytes: 2000 },
    });
    expect(over.findings.leftOut.tooLarge).toEqual([2]);
  });

  it("stops at the pages, the bytes and the time of one job", async () => {
    const pages = await made(await pdfOf(5), {
      ...source(),
      bounds: { pages: 3 },
    });
    expect(pages.findings.made).toEqual([1, 2, 3]);
    expect(pages.findings.leftOut.notReached).toEqual([4, 5]);

    const one = (await made(await pdfOf(1), source())).output.byteLength;
    const drawn = source();
    const bytes = await made(await pdfOf(5), {
      ...drawn,
      bounds: { jobBytes: one * 2 + 1, pagesPerRun: 1 },
    });
    expect(bytes.findings.made).toEqual([1, 2]);
    expect(bytes.findings.leftOut.notReached).toEqual([3, 4, 5]);
    // The page that did not fit was drawn, the ones after it were not.
    expect(drawn.runs).toEqual([[1], [2], [3]]);

    let clock = 0;
    const slow = source(() => {
      clock += 400;
      return DRAWING;
    });
    const time = await made(await pdfOf(5), {
      open: slow.open,
      now: () => clock,
      bounds: { drawMs: 1000, runMs: 600, pagesPerRun: 1 },
    });
    expect(time.findings.made).toEqual([1, 2, 3]);
    expect(time.findings.leftOut.notReached).toEqual([4, 5]);
    // Each run gets its own time, the last one what the job has left.
    expect(slow.times).toEqual([600, 600, 200]);
  });

  it("gives writing a page its own time, and keeps the pages it has", async () => {
    // A page whose writing reads the clock: enough shapes for a few looks.
    const heavy = DRAWING.replace(
      "</svg>",
      `${'<path d="M0 0H9V9Z"/>'.repeat(30_000)}</svg>`,
    );
    const job = async (cleanMs: number, drawMs: number) => {
      let clock = 0;
      const { findings } = await made(await pdfOf(4), {
        ...source((page) => (page === 2 ? heavy : DRAWING)),
        now: () => clock++,
        bounds: { cleanMs, drawMs },
      });
      return [
        findings.made,
        findings.leftOut.tooLarge,
        findings.leftOut.notReached,
      ];
    };
    expect(await job(1000, 1000)).toEqual([[1, 2, 3, 4], [], []]);
    // It is slower than one page may be: it is named, the others still come.
    expect(await job(3, 1000)).toEqual([[1, 3, 4], [2], []]);
    // Its own time was not up, the job's was: it can be asked for again.
    expect(await job(5, 2)).toEqual([[1], [], [2, 3, 4]]);
  });

  it("does not call a page slow that the job had no time for", async () => {
    const { findings } = await made(await pdfOf(2), {
      ...source((page) => (page === 2 ? "timeout" : DRAWING)),
      now: () => 0,
      bounds: { drawMs: 100, runMs: 600 },
    });
    expect(findings.leftOut).toMatchObject({ tooLarge: [], notReached: [2] });
  });

  it("does not write one page under two numbers when mutool counts fewer", async () => {
    const drawn = source(() => DRAWING, 2);
    const { findings } = await made(await pdfOf(4), drawn);
    expect(findings.made).toEqual([1, 2]);
    expect(findings.leftOut.unreadable).toEqual([3, 4]);
    expect(drawn.runs).toHaveLength(1);
  });
});

describe("no download", () => {
  const refused = async (...args: Parameters<typeof run>) => {
    const result = await run(...args);
    return result.ok ? "delivered" : result.kind;
  };

  it("where there is no mutool", async () => {
    expect(await run(await pdfOf(1), {})).toBe(SVG_UNSUPPORTED);
  });

  it("for a file that is no PDF, too large, or locked", async () => {
    const { open, runs } = source();
    expect(await refused(new Uint8Array([1, 2, 3]), { open })).toBe(
      "unreadable",
    );
    expect(
      await refused(await pdfOf(1), { open, limits: { maxInputBytes: 10 } }),
    ).toBe("too_large");
    expect(await refused(await locked(1, "secret"), { open })).toBe(
      "password_protected",
    );
    expect(runs).toEqual([]);
  });

  it("but a PDF that opens without a password is drawn, unlocked", async () => {
    const drawn = source();
    let bytes: Uint8Array | undefined;
    const pdf = await locked(3, "");
    const { findings } = await made(pdf, {
      open: (given, ...rest) => {
        bytes = given;
        return drawn.open(given, ...rest);
      },
    });
    expect(findings.made).toEqual([1, 2, 3]);
    expect(Buffer.from(bytes!).includes("/Encrypt")).toBe(false);
    expect(Buffer.from(pdf).includes("/Encrypt")).toBe(true);
  });

  it("for pages the PDF does not have", async () => {
    const result = await run(await pdfOf(4), source(), { pages: "3-7" });
    expect(result).toMatchObject({ ok: false, kind: "bad_pages" });
    expect(!result.ok && result.message).toContain("This PDF has 4 pages");
  });

  it("when every page was left out, with the reason", async () => {
    const pdf = await pdfOf(2);
    const message = async (end: PageOf) => {
      const result = await run(pdf, source(end));
      return result.ok ? "" : result.message;
    };
    expect(await message(() => null)).toMatch(/too large or too detailed/);
    expect(await message(() => "failed")).toMatch(/could not be drawn/);
    expect(
      await run(pdf, { ...source(), now: () => 0, bounds: { drawMs: 0 } }),
    ).toBe(SVG_TIMEOUT);
  });

  it("when mutool cannot be started, or the attempt lost its job", async () => {
    const pdf = await pdfOf(1);
    expect(
      await run(pdf, { open: () => Promise.reject(new Error("ENOENT")) }),
    ).toBe(SVG_FAILED);
    const drawn = source();
    const stop = new AbortController();
    const stopped = run(
      pdf,
      {
        open: async (...args) => {
          stop.abort();
          return drawn.open(...args);
        },
      },
      {},
      stop.signal,
    );
    await expect(stopped).rejects.toBeInstanceOf(AttemptAbortedError);
    expect(drawn.closed()).toBe(1);
  });
});
