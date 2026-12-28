// @native-canvas
/**
 * THE POINT OF CONSUMPTION for SVG to PDF: real files through the real engine
 * and the production Chromium runner, and the PDF read back with pdf.js and
 * drawn next to Chromium's own picture of the SVG.
 *
 * Runs wherever a Chromium exists (`findChromium`); SKIPPED, visibly, where
 * none does.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SVG_TO_PDF_OPTIONS,
  PAPER_POINTS,
  type SvgToPdfOptions,
} from "@/lib/jobs/svg-to-pdf-options";
import {
  RULER_MM,
  SVG_CORPUS,
  SVG_NS,
  SVG_XLINK,
  pngUri,
  quartersSvg,
  svgBytes,
} from "@/tests/svg-corpus";
import { trackedBrowsers } from "@/tests/tracked-browsers";
import {
  createNativeChromiumPdfRunner,
  resolveOnPath,
} from "../html-render/native";
import { AttemptAbortedError } from "../attempt-abort";
import { resolveNativeHtmlRenderConfig } from "../html-render/native-config";
import { findChromium } from "../html-render/test-chromium";
import { provesSvgToPdf } from "./capability";
import { layOut } from "./layout";
import { runSvgToPdf, type SvgToPdfRun } from "./engine";
import {
  manyCopies,
  proveChecks,
  proveDrawings,
  slowDrawing,
} from "./image-proof";
import { nativeSvgToPdfDeps } from "./native";
import { MAX_DRAWING_PARTS } from "./native-config";
import { PROOF_DRAWING, PROOF_WORD, readDrawnPdf } from "./proof";
import { createDrawingPrinter } from "./render";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";
import { loadNodeCanvas, loadNodePdfjs } from "../pdf-office-export/pdfjs-node";

const BIN = findChromium(resolveOnPath);
const ENV = { PDFXYZ_CHROMIUM_BIN: BIN ?? "" };
const browsers = trackedBrowsers();
const FOUND = {
  fileExists: () => true,
  resolveOnPath: () => true,
  launch: browsers.launch,
};
const asked: string[] = [];
const deps = () =>
  nativeSvgToPdfDeps(ENV, {
    ...FOUND,
    onRequest: ({ url }) => asked.push(url),
  });

const svg = (body: string, size = 'width="200" height="100"') =>
  `<svg ${SVG_NS} ${SVG_XLINK} ${size}>${body}</svg>`;
const INK = '<path d="M10 10h50v50h-50z" fill="#036"/>';
const convert = (
  files: Record<string, string | Uint8Array>,
  options: Partial<SvgToPdfOptions> = {},
) =>
  runSvgToPdf(
    Object.entries(files).map(([name, f]) => ({ name, bytes: svgBytes(f) })),
    deps(),
    { ...DEFAULT_SVG_TO_PDF_OPTIONS, ...options },
  );
function made(run: SvgToPdfRun): Extract<SvgToPdfRun, { ok: true }> {
  if (!run.ok) throw new Error(`refused: ${run.message}`);
  return run;
}
/** How high the dark line in the middle of page 1 is, in points. */
async function darkRows(pdf: Uint8Array, height: number): Promise<number> {
  const { getDocument } = await loadNodePdfjs();
  const SCALE = 8;
  const task = getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    data: new Uint8Array(pdf),
    verbosity: 0,
  });
  const page = await (await task.promise).getPage(1);
  const viewport = page.getViewport({ scale: SCALE });
  const pen = loadNodeCanvas()
    .createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
    .getContext("2d") as unknown as CanvasRenderingContext2D;
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, viewport.width, viewport.height);
  await page.render({ canvas: pen.canvas, canvasContext: pen, viewport })
    .promise;
  const rows = Math.floor(height * SCALE);
  const { data } = pen.getImageData(Math.floor(viewport.width / 2), 0, 1, rows);
  await task.destroy();
  let dark = 0;
  for (let y = 0; y < rows; y++) if (data[4 * y]! < 128) dark++;
  return dark / SCALE;
}
const refusal = (run: SvgToPdfRun) =>
  run.ok ? "it was converted" : `${run.kind}: ${run.message}`;

/** What must be refused, and the words of the reason. */
const REFUSED: Record<string, [string | Uint8Array, RegExp]> = {
  "half.svg": [
    `${svg(INK).slice(0, -6)}\n<g>\n<oops</svg>`,
    /half\.svg has an error on line 3/,
  ],
  "top.svg": [
    `\n\n<svg ${SVG_NS}>\n<g></svg>`,
    /top\.svg has an error on line 4/,
  ],
  "page.svg": [
    "<!DOCTYPE html><html><body><p>Hi<br></body></html>",
    /is a web page/,
  ],
  "map.svg": ['<?xml version="1.0"?><kml><a/></kml>', /starts with <kml>/],
  "photo.svg": [
    Buffer.from(pngUri([1, 2, 3]).split(",")[1]!, "base64"),
    /is a PNG picture/,
  ],
  "none.svg": [svg(""), /has nothing to see/],
  "hidden.svg": [
    svg('<path d="M0 0h9v9z" fill="none"/><path d="M900 0h9v9z"/>'),
    /has nothing to see/,
  ],
  "white.svg": [
    svg('<path d="M0 0h90v90z" fill="#fff"/>'),
    /only white shapes/,
  ],
  // At its start there is nothing, however soon after it something is.
  "fades.svg": [
    svg(
      `<g opacity="0">${INK}<animate attributeName="opacity" to="1" dur="50ms" fill="freeze"/></g>`,
    ),
    /starts empty/,
  ],
  "faded.svg": [
    svg(
      `<style>@keyframes in{from{opacity:0}}path{animation:in 50ms}</style>${INK}`,
    ),
    /starts empty/,
  ],
  "linked.svg": [
    svg('<image href="https://example.com/a.png" width="90" height="90"/>'),
    /links to.*a\.png.*don't fetch/,
  ],
  "drawn.svg": [svg("<script>1</script>"), /by a script/],
  "zero.svg": [svg(INK, 'width="0" height="10"'), /zero wide or zero high/],
  "nil.svg": ["  \n ", /is empty/],
  "cut.svgz": [gzipSync(svg(INK)).subarray(0, 60), /can't be unpacked/],
};

const LONG_LINE = "h1h-1".repeat(6_000);
/** Small crafted files, each with more parts than one drawing may have. */
const TOO_MANY: Record<string, string> = {
  "billions.svg": manyCopies(12),
  "signs.svg": svg(
    `<marker id="m">${'<path d="M0 0h1v1z"/>'.repeat(99)}</marker><g style="marker:url(#m)"><path d="M0 0${LONG_LINE}"/></g>`,
  ),
  "places.svg": svg(
    `<text id="t" x="${"1 ".repeat(20_000)}">${"a".repeat(20_000)}</text>${'<use href="#t"/>'.repeat(50)}`,
  ),
  // Longer than calls can go into each other.
  "chain.svg": svg(
    `${INK}<defs><path id="c0" d="M9 9h9v9z"/>${Array.from({ length: 30_000 }, (_, i) => `<use id="c${i + 1}" href="#c${i}"/>`).join("")}</defs>`,
  ),
};

describe.skipIf(!BIN)(
  "SVG to PDF through the real Chromium",
  { timeout: 180_000 },
  () => {
    // Whatever the tests above did: a busy page can outlive its browser.
    afterAll(async () => {
      expect(browsers.started()).toBeGreaterThan(0);
      expect(await browsers.left()).toEqual([]);
    }, 60_000);

    // The in-image proof, in the parts it is made of.
    const runner = createNativeChromiumPdfRunner(
      resolveNativeHtmlRenderConfig(ENV),
      FOUND,
    );
    const AT_ONCE = 2;
    it.each(
      Array.from({ length: Math.ceil(SVG_CORPUS.length / AT_ONCE) }, (_, i) =>
        SVG_CORPUS.slice(AT_ONCE * i, AT_ONCE * (i + 1)),
      ).map((some) => [some.map((s) => s.name).join(", "), some] as const),
    )("prints as the browser shows it: %s", async (_, some) => {
      asked.length = 0;
      const { ok, lines } = await proveDrawings(deps(), runner, some);
      expect(lines.filter((l) => !l.startsWith("ok "))).toEqual([]);
      expect(lines).toHaveLength(some.length);
      expect(ok).toBe(true);
      expect(asked).toEqual([]);
    });

    it("holds the rest of the in-image proof: the ruler, the refusals and the controls", async () => {
      expect(SVG_CORPUS.length).toBeGreaterThanOrEqual(40);
      asked.length = 0;
      const { ok, lines } = await proveChecks({
        deps: deps(),
        runner,
        requests: () => asked,
        samples: SVG_CORPUS,
      });
      expect(lines.filter((l) => l.startsWith("FAIL"))).toEqual([]);
      expect(ok).toBe(true);
    });

    it("is what the heartbeat's start-up proof asks, and it can say no", async () => {
      const engine = deps();
      expect(await provesSvgToPdf(engine)).toBe(true);
      expect(await provesSvgToPdf({})).toBe(false);
      // An engine that hands back another drawing's page.
      const printer = {
        print: ((_, place, run) =>
          engine.printer!.print(
            [PROOF_DRAWING.replace(PROOF_WORD, "Other")],
            place,
            run,
          )) as NonNullable<typeof engine.printer>["print"],
      };
      expect(await provesSvgToPdf({ ...engine, printer })).toBe(false);
    });

    it("keeps a 100 mm line 100 mm long, and in its place", async () => {
      const run = made(await convert({ "ruler.svg": RULER_MM }));
      const [page] = await readDrawnPdf(run.output);
      const line = page!.paths.find(([l, , r]) => r - l > 200)!;
      expect(line[2] - line[0]).toBeCloseTo(283.46, 1);
      expect(line[0]).toBeCloseTo((10 / 25.4) * 72, 1);
      expect(line[1]).toBeCloseTo((20 / 25.4) * 72, 1);
    });

    it("puts a drawing on paper: filled and turned, or its own size in the middle", async () => {
      // No viewBox: only the frame says how large it is to be drawn.
      const files = { "q.svg": quartersSvg() };
      const wide = svg(INK);
      const [a4] = PAPER_POINTS.a4;
      const filled = await readDrawnPdf(
        made(await convert(files, { page: "a4" })).output,
      );
      const right = Math.max(...filled[0]!.paths.map((p) => p[2]));
      expect(filled[0]!.size[0]).toBeCloseTo(a4, 1);
      expect(a4 - right).toBeCloseTo((10 / 25.4) * 72, 0);
      const own = await readDrawnPdf(
        made(await convert(files, { page: "letter", fit: "own" })).output,
      );
      const xs = own[0]!.paths.flatMap((p) => [p[0], p[2]]);
      expect(Math.min(...xs)).toBeCloseTo((612 - 30) / 2, 1);
      expect(Math.max(...xs)).toBeCloseTo((612 + 30) / 2, 1);
      const turned = await readDrawnPdf(
        made(await convert({ "w.svg": wide }, { page: "a3" })).output,
      );
      expect(turned[0]!.size[0]).toBeGreaterThan(turned[0]!.size[1]);
    });

    it("makes a drawing larger than a PDF page smaller, and says so", async () => {
      const run = made(
        await convert({
          "big.svg": svg(
            '<path d="M0 0h20000v10000h-20000z" fill="#036"/>',
            'width="24000" height="12000"',
          ),
          "dot.svg": svg('<path d="M0 0h1v1h-1z"/>', 'width="1" height="1"'),
        }),
      );
      const pages = await readDrawnPdf(run.output);
      expect(pages[0]!.size[0]).toBeCloseTo(14400, 1);
      expect(pages[0]!.size[1]).toBeCloseTo(7200, 1);
      expect(pages[0]!.paths[0]![2]).toBeCloseTo(12000, 0);
      expect(run.meta.drawings[0]!.shrunkTo).toBe(80);
      expect(pages[1]!.size[0]).toBeCloseTo(0.75, 2);
      expect(run.meta.drawings[1]!.shrunkTo).toBeUndefined();
    });

    it("a long thin drawing is as long as it says, from end to end", async () => {
      const strip = (w: number, h: number) =>
        svg(
          `<rect width="${w}" height="${h}" fill="#c00"/>`,
          `width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}"`,
        );
      const run = made(
        await convert({ "a.svg": strip(3000, 20), "b.svg": strip(4, 1200) }),
      );
      const [a, b] = await readDrawnPdf(run.output);
      const long = (at: readonly number[], i: number) => at[i + 2]! - at[i]!;
      expect(long(a!.paths[0]!, 0)).toBeCloseTo((3000 / 25.4) * 72, 0);
      expect(long(b!.paths[0]!, 1)).toBeCloseTo((1200 / 25.4) * 72, 0);
      const paper = made(
        await convert({ "a.svg": strip(3000, 20) }, { page: "a4" }),
      );
      const [filled] = await readDrawnPdf(paper.output);
      expect(long(filled!.paths[0]!, 0)).toBeCloseTo(
        ((297 - 20) / 25.4) * 72,
        0,
      );
    });

    it("asks for nothing the file links to, and says what is missing", async () => {
      asked.length = 0;
      const run = made(
        await convert({
          "links.svg": svg(
            `<style>@import url("https://example.com/a.css?key=1");@font-face{font-family:Brandy;src:url(https://example.com/b.woff2)}</style>${INK}
          <image href="https://example.com/x/photo%20one.png?token=abc" width="50" height="50"/>
          <image xlink:href="C:\\pictures\\logo.png" width="50" height="50"/>
          <use href="shapes.svg#a"/><a href="https://example.com/"><path d="M0 0h5v5z"/></a>
          <foreignObject width="50" height="50"><iframe xmlns="http://www.w3.org/1999/xhtml" src="https://example.com/frame"/></foreignObject>
          <text y="90" font-family="Brandy">Hello</text>
          <script>fetch("https://example.com/script")</script>
          <image href="${pngUri([9, 9, 200])}" x="100" width="24" height="24"/>`,
          ),
        }),
      );
      expect(asked).toEqual([]);
      const [d] = run.meta.drawings;
      expect(d!.links).toEqual({
        pictures: { count: 2, names: ["photo one.png", "logo.png"] },
        drawings: { count: 1, names: ["shapes.svg"] },
        stylesheets: { count: 1, names: ["a.css"] },
        pages: { count: 1, names: ["frame"] },
      });
      expect(d!.scripted).toBe(true);
      expect(d!.fonts?.map((f) => f.wanted)).toEqual(["Brandy"]);
      const [page] = await readDrawnPdf(run.output);
      // The embedded picture, and no broken-picture sign for the other two.
      expect(page!.pictures).toEqual([[24, 24]]);
    });

    it("cannot be sent elsewhere by a drawing, and still reads all of it", async () => {
      const hits: string[] = [];
      const server = createServer((request, response) => {
        hits.push(request.url!);
        response.end("x");
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      // Without the flags that stop every connection anyway: only what the
      // engine itself does is asked here.
      const launch: typeof browsers.launch = (command, args, options) =>
        browsers.launch(
          command,
          args.filter((a) => !/^--(host-resolver-rules|proxy-)/.test(a)),
          options,
        );
      try {
        // The control: this browser does reach the server when it is let.
        await createNativeChromiumPdfRunner(
          resolveNativeHtmlRenderConfig(ENV),
          { ...FOUND, launch },
        ).withBrowser(undefined, async (cdp) => {
          await cdp.send("Target.createTarget", { url: `${at}/control` });
          await vi.waitFor(() => expect(hits).toContain("/control"), {
            timeout: 10_000,
          });
        });
        hits.length = 0;
        asked.length = 0;
        const data = (type: string, text: string) =>
          `data:${type};base64,${Buffer.from(text).toString("base64")}`;
        const held = svg(`<image href="${at}/held"/>${INK}`);
        const html = (body: string) =>
          `<foreignObject width="180" height="90"><div xmlns="http://www.w3.org/1999/xhtml">${body}</div></foreignObject>`;
        const word = '<text y="80" font-family="Nope">Word</text>';
        const files = {
          "goes.svg": svg(
            INK +
              word +
              html(
                `<meta http-equiv="refresh" content="0;url=${at}/goes"/><base href="${at}/"/><img src="rel.png"/>`,
              ),
          ),
          "frame.svg": svg(
            INK +
              html(
                `<iframe srcdoc="&lt;meta http-equiv=refresh content='0;url=${at}/frame'>"></iframe><object data="${at}/object"></object><link rel="preload" as="image" href="${at}/link"/>`,
              ),
          ),
          "held.svg": svg(
            `${INK}<image href="${data("image/svg+xml", held)}" width="9" height="9"/><style>@import url("${data("text/css", `@import url("${at}/css");`)}");</style>`,
          ),
          "outside.svg": `<!DOCTYPE svg [<!ENTITY e SYSTEM "${at}/entity">]>${svg(`${INK}<text y="80">A&e;B</text>`)}`,
          // A form's fields answer in place of the form's own properties.
          "form.svg": svg(
            INK +
              word +
              html(
                `<form><p>Inside</p>${["childNodes", "localName", "getAttribute", "getAttributeNS", "querySelectorAll", "firstElementChild"].map((n) => `<input name="${n}"/>`).join("")}</form>`,
              ),
          ),
        };
        const run = made(
          await runSvgToPdf(
            Object.entries(files).map(([name, f]) => ({
              name,
              bytes: svgBytes(f),
            })),
            nativeSvgToPdfDeps(ENV, {
              ...FOUND,
              launch,
              onRequest: ({ url }) => asked.push(url),
            }),
          ),
        );
        expect(asked).toEqual([]);
        expect(hits).toEqual([]);
        const [goes, frame, , , form] = run.meta.drawings;
        for (const one of [goes, form])
          expect(one!.fonts?.map((f) => f.wanted)).toEqual(["Nope"]);
        expect(goes!.links?.pictures?.names).toEqual(["rel.png"]);
        // A preload is no style sheet.
        expect(frame!.links).toEqual({
          pages: { count: 1, names: ["object"] },
        });
        const pages = await readDrawnPdf(run.output);
        expect(pages.map((p) => p.text)).toEqual(
          expect.arrayContaining(["Word", "AB", "WordInside"]),
        );
        // What the PDF says of itself, unpacked: nothing of ours but the tool.
        const { PDFDocument, PDFRawStream, decodePDFRawStream } =
          await import("pdf-lib");
        const doc = await PDFDocument.load(run.output, {
          updateMetadata: false,
        });
        const all = doc.context
          .enumerateIndirectObjects()
          .map(([, o]) =>
            o instanceof PDFRawStream && String(o.dict).includes("/FlateDecode")
              ? String(o.dict) +
                Buffer.from(decodePDFRawStream(o).decode()).toString("latin1")
              : String(o),
          )
          .join("\n");
        expect(all).toContain("/MediaBox");
        expect(all).not.toMatch(
          /pdf\.xyz\.invalid|127\.0\.0\.1|pdfxyz-|Skia|Headless/,
        );
        expect(doc.getTitle()).toBeUndefined();
        expect(doc.getProducer()).toBe("pdf.xyz SVG to PDF (Chromium)");
      } finally {
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
      }
    });

    it("names what a style or a paint only links to, and only what it uses", async () => {
      const run = made(
        await convert({
          "s.svg": svg(
            `<style>.a{filter:url(https://example.com/fx.svg#f);cursor:url(https://example.com/hand.cur),auto}.none{fill:url(https://example.com/unused.svg#a)}div::before{content:url(https://example.com/mark.png)}</style>${INK}<g class="a"><rect width="9" height="9" fill="url(paints.svg#p)"/></g><rect width="9" height="9" style="mask:url('masks.svg#m')"/><rect width="9" height="9" fill="url(#none)"/><foreignObject width="50" height="50"><div xmlns="http://www.w3.org/1999/xhtml" style="background:url(back.png)">x</div></foreignObject><g onload="draw()"/>`,
          ),
        }),
      );
      const [d] = run.meta.drawings;
      expect(d!.links?.drawings?.names.sort()).toEqual([
        "fx.svg",
        "masks.svg",
        "paints.svg",
      ]);
      expect(d!.links?.pictures?.names.sort()).toEqual([
        "back.png",
        "mark.png",
      ]);
      expect(d!.scripted).toBe(true);
    });

    it("names a font it does not have, and is silent about one it has", async () => {
      const run = made(
        await convert({
          "f.svg": svg(
            `<text y="30" font-family="No Such Font, monospace">Alpha</text><text y="60" font-family="sans-serif">Beta</text>`,
          ),
        }),
      );
      const { fonts } = run.meta.drawings[0]!;
      expect(fonts).toHaveLength(1);
      expect(fonts![0]!.wanted).toBe("No Such Font");
      expect(fonts![0]!.used).not.toBe("");
      const again = made(
        await convert({
          "g.svg": svg(
            `<text y="30" font-family="${fonts![0]!.used}">Alpha</text>`,
          ),
        }),
      );
      expect(again.meta.drawings[0]!.fonts).toBeUndefined();
    });

    it("writes out no more of a repeating gradient than a small file may grow", async () => {
      const gradients = (count: number, round: number) =>
        svg(
          Array.from(
            { length: count },
            (_, i) =>
              `<linearGradient id="g${i}" gradientUnits="userSpaceOnUse" x1="0" x2="${round}" spreadMethod="repeat"><stop/><stop offset="1" stop-color="#fff"/></linearGradient><path d="M0 0h200v9z" fill="url(#g${i})"/>`,
          ).join(""),
        );
      const stops = async (drawing: string) => {
        const printer = deps().printer!;
        const [run] = await printer.print([drawing], (width, height) =>
          layOut(width, height, DEFAULT_SVG_TO_PDF_OPTIONS),
        );
        if (!run?.ok) throw new Error("not printed");
        return (run.drawing.inspection.text ?? "").split("<stop").length - 1;
      };
      // The control: 20 rounds of two stops, with the ends of each.
      expect(await stops(gradients(1, 10))).toBe(80);
      expect(await stops(gradients(300, 0.2))).toBeLessThan(51_000);
      expect(await stops(gradients(1, 0.001))).toBe(2);
    });

    it("asks for the fonts it draws, and not for those of a layer that is off", async () => {
      const text = (name: string) =>
        `<text y="30" font-family="${name}">Alpha</text>`;
      const run = made(
        await convert({
          "l.svg": svg(
            `<g style="display:none">${text("Off One")}</g>${text("On Two")}`,
          ),
        }),
      );
      expect(run.meta.drawings[0]!.fonts?.map((f) => f.wanted)).toEqual([
        "On Two",
      ]);
    });

    it("keeps a line that never scales as wide beside a pattern as without one", async () => {
      const line =
        '<path d="M100 300H900" stroke="#000" stroke-width="8" vector-effect="non-scaling-stroke"/>';
      const widest = async (more: string) => {
        const run = made(
          await convert({
            "s.svg": svg(
              more + line,
              'width="100mm" height="60mm" viewBox="0 0 1000 600"',
            ),
          }),
        );
        const [page] = await readDrawnPdf(run.output);
        // Its own dots, from the top of the line to its foot.
        return darkRows(run.output, page!.size[1]);
      };
      const alone = await widest("");
      expect(alone).toBeCloseTo(6, 0);
      expect(
        await widest(
          '<pattern id="p" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M0 0h9v9z" fill="#ccc"/></pattern><rect width="90" height="90" fill="url(#p)"/>',
        ),
      ).toBeCloseTo(alone, 0);
    });

    it("tells who counts another number of px to an inch, and whose size is in px", async () => {
      const box = 'viewBox="0 0 300 200"';
      const by: Record<string, [string, 72 | 90 | undefined]> = {
        "ai.svg": [
          `<!-- Generator: Adobe Illustrator 27.0.0, SVG Export Plug-In --><svg ${SVG_NS} ${box}>${INK}</svg>`,
          72,
        ],
        "ai-new.svg": [svg(INK, `data-name="Layer 1" ${box}`), 72],
        "a4.svg": [svg(INK, 'width="595" height="842"'), 72],
        "ink.svg": [
          svg(
            INK,
            `xmlns:inkscape="urn:i" inkscape:version="0.48.4 r9939" ${box}`,
          ),
          90,
        ],
        "ink-new.svg": [
          svg(INK, `xmlns:inkscape="urn:i" inkscape:version="0.92.3" ${box}`),
          undefined,
        ],
        "mm.svg": [
          svg(INK, `data-name="Layer 1" width="50mm" height="30mm" ${box}`),
          undefined,
        ],
        "plain.svg": [svg(INK, box), undefined],
      };
      const files = Object.fromEntries(
        Object.entries(by).map(([name, [file]]) => [name, file]),
      );
      const wanted = Object.values(by).map(([, density]) => density);
      const run = made(await convert(files));
      expect(run.meta.drawings.map((d) => d.density)).toEqual(wanted);
      const full = made(await convert(files, { density: "72" }));
      const wide = full.meta.drawings.map((d) => Math.round(d.width));
      expect(wide).toEqual([300, 300, 595, 300, 300, 142, 300]);
    });

    it("says which text is a picture, and which is copied wrong", async () => {
      const text = (word: string) => `<text y="40">${word}</text>`;
      const blur = '<filter id="f"><feGaussianBlur stdDeviation="1"/></filter>';
      const run = made(
        await convert({
          "in.svg": svg(`${blur}<g filter="url(#f)">${INK}${text("Lost")}</g>`),
          "beside.svg": svg(
            `${blur}<g filter="url(#f)">${INK}</g>${text("Kept")}`,
          ),
          "bengali.svg": svg(text("বাংলাদেশ")),
        }),
      );
      const pages = await readDrawnPdf(run.output);
      expect(pages[0]!.text).toBe("");
      expect(pages[1]!.text).toBe("Kept");
      expect(run.meta.drawings.map((d) => d.textInEffects)).toEqual([
        true,
        undefined,
        undefined,
      ]);
      // When this holds, the sentence about it can go.
      expect(pages[2]!.text).not.toContain("বাংলাদেশ");
      expect(run.meta.drawings.map((d) => d.joinedLetters)).toEqual([
        undefined,
        undefined,
        true,
      ]);
    });

    it.each(Object.entries(REFUSED))(
      "refuses a file it cannot draw, with its name and the reason: %s",
      async (name, [file, want]) => {
        expect(refusal(await convert({ [name]: file }))).toMatch(want);
      },
    );

    it("draws the same with something to see in it, however little", async () => {
      const hairline =
        '<path d="M0 50H200" stroke="#000" stroke-width=".0004"/>';
      const fine = {
        "hair.svg": svg(hairline),
        "hair-on-white.svg": svg(
          `<path d="M0 0h200v100h-200z" fill="#fff"/>${hairline}`,
        ),
        "white-on-blue.svg": svg(
          '<path d="M0 0h90v90z" fill="#00f"/><path d="M0 0h9v9z" fill="#fff"/>',
        ),
        "packed.svgz": gzipSync(svg(INK)),
      };
      expect(made(await convert(fine)).meta.pages).toBe(4);
    });

    it("stops at the first drawing it cannot print, and names that one", async () => {
      const run = await convert({
        "a.svg": svg(INK),
        "b.svg": svg(""),
        "c.svg": svg(INK),
      });
      expect(refusal(run)).toMatch(/^refused: b\.svg has nothing/);
    });

    it("gives a drawing with no size and no viewBox room for all it draws", async () => {
      const run = made(
        await convert({ "free.svg": svg('<path d="M0 0h700v400z"/>', "") }),
      );
      expect((await readDrawnPdf(run.output))[0]!.size).toEqual([525, 300]);
    });

    it("refuses more parts than a computer has memory for, before it draws one", async () => {
      // The number it names is the number of elements, every copy counted.
      const group = (level: number): number =>
        level === 0 ? 1 : 1 + 10 * (1 + group(level - 1));
      const held = [...Array(7).keys()].reduce((n, l) => n + group(l), 0);
      const copies = await convert({ "copies.svg": manyCopies(6) });
      expect(refusal(copies)).toContain(
        `copies.svg draws ${(3 + held + group(6)).toLocaleString("en-US")} parts once every copy in it is counted, and the most is ${MAX_DRAWING_PARTS.toLocaleString("en-US")}.`,
      );
    });

    it.each(Object.entries(TOO_MANY))(
      "refuses more parts than a computer has memory for: %s",
      async (name, file) => {
        expect(refusal(await convert({ [name]: file }))).toMatch(
          / draws (more than a billion|[1-9]\d*,\d{3},\d{3}) parts /,
        );
      },
    );

    it("draws many parts, signs that are not used, and a drawing that copies itself", async () => {
      const fine = {
        "some.svg": manyCopies(4),
        "unused.svg": svg(
          `<marker id="m">${'<path d="M0 0h1v1z"/>'.repeat(99)}</marker><path d="M0 0${LONG_LINE}v9z"/>`,
        ),
        "itself.svg": svg(`${INK}<g id="g"><use href="#g"/>${INK}</g>`),
        // A rule for everything holds for parts that have no style of their own.
        "every.svg": svg(
          `<style>@keyframes in{to{opacity:0}}*{animation:in 1s}</style><metadata/><sodipodi:view xmlns:sodipodi="urn:x"/><math xmlns="http://www.w3.org/1998/Math/MathML"/>${INK}`,
        ),
      };
      expect(refusal(await convert(fine))).toBe("it was converted");
    });

    it("prints the start of an animation, however late the page is printed", async () => {
      const moving = SVG_CORPUS.filter((s) => s.still !== undefined);
      expect(moving.map((s) => s.name)).toEqual([
        "smil-animation",
        "css-animation",
        "animation-clocks",
      ]);
      const late: number[] = [];
      const printer = createDrawingPrinter(
        {
          withBrowser: (signal, work) =>
            runner.withBrowser(signal, (cdp, stage) => {
              const send = cdp.send.bind(cdp);
              /** The page's own clock, in seconds. */
              const now = async (sessionId?: string) => {
                await send("Performance.enable", {}, sessionId);
                const { metrics } = await send<{
                  metrics: { name: string; value: number }[];
                }>("Performance.getMetrics", {}, sessionId);
                return metrics.find((m) => m.name === "Timestamp")!.value;
              };
              cdp.send = (async (method, params, sessionId) => {
                if (method === "Page.printToPDF") {
                  const from = await now(sessionId);
                  // Each picture is a frame, and every frame moves what moves.
                  while ((await now(sessionId)) - from < 0.4)
                    await send("Page.captureScreenshot", {}, sessionId);
                  late.push((await now(sessionId)) - from);
                }
                return send(method, params, sessionId);
              }) as typeof cdp.send;
              return work(cdp, stage);
            }),
        },
        { maxOutputBytes: 1e6 },
      );
      const { lines } = await proveDrawings({ printer }, runner, moving);
      expect(late).toHaveLength(moving.length);
      expect(lines.filter((l) => !l.startsWith("ok "))).toEqual([]);
      expect(lines).toHaveLength(moving.length);
    });

    it("answers a drawing that ends the browser's page, as too much memory does", async () => {
      const real = createNativeChromiumPdfRunner(
        resolveNativeHtmlRenderConfig(ENV),
        FOUND,
      );
      const printer = createDrawingPrinter(
        {
          withBrowser: (signal, work) =>
            real.withBrowser(signal, (cdp, stage) => {
              const send = cdp.send.bind(cdp);
              cdp.send = ((method, params, sessionId) =>
                send(
                  method === "Page.printToPDF" ? "Page.crash" : method,
                  method === "Page.printToPDF" ? {} : params,
                  sessionId,
                )) as typeof cdp.send;
              return work(cdp, stage);
            }),
        },
        { maxOutputBytes: 1e6 },
      );
      const run = await runSvgToPdf(
        [{ name: "heavy.svg", bytes: svgBytes(svg(INK)) }],
        { printer },
      );
      expect(refusal(run)).toMatch(
        /^refused: heavy\.svg stops the browser we print with\./,
      );
    });

    it("names the drawing it stopped at for memory, not the one before it", async () => {
      let at = 0;
      const { printer, ...deps } = nativeSvgToPdfDeps(ENV, {
        ...FOUND,
        memoryOf: () => (at === 0 ? 1 : 2 ** 40),
      });
      const files = [
        { name: "first.svg", bytes: svgBytes(svg(INK)) },
        // Still being drawn when the next look comes.
        { name: "second.svg", bytes: svgBytes(slowDrawing()) },
      ];
      const run = await runSvgToPdf(files, {
        ...deps,
        printer: {
          print: (drawings, place, run) =>
            printer!.print(drawings, place, {
              ...run,
              started(index) {
                run?.started?.(index);
                at = index;
              },
            }),
        },
      });
      expect(refusal(run)).toMatch(/^refused: second\.svg needs more memory/);
    });

    it("answers a drawing that takes too much memory, stops it, and takes the next", async () => {
      const held = `data:image/svg+xml;base64,${Buffer.from(manyCopies(4)).toString("base64")}`;
      const files = [
        {
          name: "held.svg",
          bytes: svgBytes(
            svg(`${INK}<image href="${held}" width="9" height="9"/>`),
          ),
        },
      ];
      const before = browsers.started();
      const pids: number[] = [];
      let looks = 0;
      const watched = (most: number) =>
        nativeSvgToPdfDeps(ENV, {
          ...FOUND,
          // /proc is Linux's: here the numbers are played, the stop is real.
          memoryOf: (pid) => (pids.push(pid), (looks += 1) < 2 ? 1 : most),
        });
      expect(
        refusal(await runSvgToPdf(files, watched(4096 * 2 ** 20 + 1))),
      ).toMatch(
        /^refused: held\.svg needs more memory than our server gives one job\./,
      );
      expect(looks).toBe(2);
      expect(browsers.started()).toBe(before + 1);
      // At the limit, and not over it: the same drawing is drawn.
      expect(refusal(await runSvgToPdf(files, watched(4096 * 2 ** 20)))).toBe(
        "it was converted",
      );
      expect(new Set(pids).size).toBe(2);
      // Nobody looks at a browser that is gone.
      const last = looks;
      expect(refusal(await convert({ "next.svg": svg(INK) }))).toBe(
        "it was converted",
      );
      expect(looks).toBe(last);
    });

    it("stops at once when the job is cancelled, and takes the next", async () => {
      const cancel = new AbortController();
      const files = [{ name: "slow.svg", bytes: svgBytes(slowDrawing()) }];
      const engine = deps();
      const print = engine.printer!.print.bind(engine.printer);
      const running = runSvgToPdf(
        files,
        {
          ...engine,
          printer: {
            print: (drawings, place, run) => {
              // Once its size is known the browser is busy drawing it.
              const told: typeof place = (...size) => {
                setImmediate(() => cancel.abort());
                return place(...size);
              };
              return print(drawings, told, run);
            },
          },
        },
        DEFAULT_SVG_TO_PDF_OPTIONS,
        cancel.signal,
      );
      await expect(running).rejects.toBeInstanceOf(AttemptAbortedError);
      expect(await browsers.left()).toEqual([]);
      expect(refusal(await convert({ "next.svg": svg(INK) }))).toBe(
        "it was converted",
      );
    });

    it("answers a drawing whose groups lie too deep in each other", async () => {
      const nested = (deep: number) =>
        svg("<g>".repeat(deep) + INK + "</g>".repeat(deep));
      expect(refusal(await convert({ "deep.svg": nested(200_000) }))).toMatch(
        /^refused: deep\.svg has an error on line 1/,
      );
      expect(refusal(await convert({ "fine.svg": nested(200) }))).toBe(
        "it was converted",
      );
    });

    it("answers a drawing that takes too long", async () => {
      const run = await runSvgToPdf(
        [{ name: "slow.svg", bytes: svgBytes(slowDrawing()) }],
        nativeSvgToPdfDeps(
          { ...ENV, PDFXYZ_HTML_RENDER_TIMEOUT_MS: "1500" },
          FOUND,
        ),
      );
      expect(refusal(run)).toMatch(
        /^refused: slow\.svg was still being drawn after 2 seconds/,
      );
    });
  },
);
