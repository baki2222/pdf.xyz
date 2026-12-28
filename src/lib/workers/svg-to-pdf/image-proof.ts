/**
 * The judge of `pnpm worker:svg-to-pdf-proof`, and of the real-Chromium test:
 * a list of drawings through the real engine, each page read back for its size
 * and words and drawn next to Chromium's own picture of the drawing.
 */
import type { ChromiumWorkRunner } from "../html-render/native";
import { loadNodeCanvas, loadNodePdfjs } from "../pdf-office-export/pdfjs-node";
import { readdirSync, readFileSync } from "node:fs";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";
import { decodeDrawing } from "./decode";
import { runSvgToPdf, type SvgToPdfDeps } from "./engine";
import { MAX_DRAWINGS } from "@/lib/jobs/svg-to-pdf-options";
import {
  PROOF_DRAWING,
  proofDrawingProblems,
  lettersOf,
  readDrawnPdf,
} from "./proof";

const SVG_NS = "http://www.w3.org/2000/svg";
const bytesOf = (svg: string | Uint8Array) =>
  typeof svg === "string" ? new TextEncoder().encode(svg) : svg;

/** The most a page may differ from the picture, in percent of full contrast. */
export const MOST_DIFFERENCE = 1;
/**
 * With a repeated pattern, which Chromium prints as a picture of about a
 * million dots: hatching over a whole A4 page measured 1.2.
 */
const MOST_WITH_PATTERN = 2;

/** Dots to a CSS px. An icon is all edge at two: its shades say nothing. */
const dotsFor = (width: number) => (width < 100 ? 8 : 2);

/** Chromium's own picture of each drawing, as PNG. */
export async function drawingPictures(
  runner: ChromiumWorkRunner,
  drawings: readonly { text: string; width: number; height: number }[],
): Promise<Buffer[]> {
  return runner.withBrowser(undefined, async (cdp) => {
    const { targetId } = await cdp.send<{ targetId: string }>(
      "Target.createTarget",
      { url: "about:blank" },
    );
    const { sessionId } = await cdp.send<{ sessionId: string }>(
      "Target.attachToTarget",
      { targetId, flatten: true },
    );
    const out: Buffer[] = [];
    for (const { text, width, height } of drawings) {
      const [w, h] = [Math.ceil(width), Math.ceil(height)];
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        {
          width: w,
          height: h,
          deviceScaleFactor: dotsFor(width),
          mobile: false,
        },
        sessionId,
      );
      const address = `data:image/svg+xml;charset=utf-8;base64,${Buffer.from(text).toString("base64")}`;
      await cdp.send(
        "Runtime.evaluate",
        {
          // In an SVG frame: a page's own <img> is stretched to whole px.
          expression: `(async () => {
            document.body.style.margin = 0;
            const frame = document.createElementNS("${SVG_NS}", "svg");
            const image = document.createElementNS("${SVG_NS}", "image");
            frame.style.cssText = "display:block;width:${w}px;height:${h}px";
            image.setAttribute("width", "${width}");
            image.setAttribute("height", "${height}");
            image.setAttribute("href", "${address}");
            frame.append(image);
            document.body.replaceChildren(frame);
            await image.decode();
          })()`,
          awaitPromise: true,
        },
        sessionId,
      );
      const { data } = await cdp.send<{ data: string }>(
        "Page.captureScreenshot",
        { format: "png", captureBeyondViewport: false },
        sessionId,
      );
      out.push(Buffer.from(data, "base64"));
    }
    return out;
  });
}

/** How far each page is from its picture, in percent of full contrast. */
export async function differences(
  pdf: Uint8Array,
  pictures: readonly Buffer[],
): Promise<number[]> {
  const { getDocument } = await loadNodePdfjs();
  const { createCanvas, loadImage } = loadNodeCanvas() as unknown as {
    createCanvas: (w: number, h: number) => HTMLCanvasElement;
    loadImage: (b: Buffer) => Promise<HTMLImageElement>;
  };
  const task = getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    data: new Uint8Array(pdf),
    verbosity: 0,
  });
  const doc = await task.promise;
  const out: number[] = [];
  const white = (w: number, h: number) => {
    const pen = createCanvas(w, h).getContext("2d")!;
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, w, h);
    return pen;
  };
  for (const [i, png] of pictures.entries()) {
    const truth = await loadImage(png);
    const page = await doc.getPage(i + 1);
    const [w, h] = [truth.width, truth.height];
    const drawn = white(w, h);
    const px = (page.view[2]! - page.view[0]!) / 0.75;
    await page.render({
      canvas: drawn.canvas,
      canvasContext: drawn,
      viewport: page.getViewport({ scale: dotsFor(px) / 0.75 }),
    }).promise;
    const seen = white(w, h);
    seen.drawImage(truth, 0, 0);
    // The last part of a px at the right and foot is not a whole one.
    const cut = dotsFor(px);
    const [cw, ch] = [Math.max(1, w - cut), Math.max(1, h - cut)];
    const a = drawn.getImageData(0, 0, cw, ch).data;
    const b = seen.getImageData(0, 0, cw, ch).data;
    let sum = 0;
    for (let k = 0; k < a.length; k += 4)
      for (let c = 0; c < 3; c++) sum += Math.abs(a[k + c]! - b[k + c]!);
    out.push((sum / (a.length / 4) / 765) * 100);
  }
  await task.destroy();
  return out;
}

export interface SvgSample {
  name: string;
  svg: string | Uint8Array;
  /** The drawing's own size in points: CSS px x 0.75. */
  pt: readonly [number, number];
  /** Words that must be text in the PDF. */
  words?: readonly string[];
  /**
   * An animation as it is at its start, with nothing that moves: the browser's
   * picture of the drawing itself is of whatever moment it was taken in.
   */
  still?: string;
}

export interface DrawingProof {
  ok: boolean;
  lines: string[];
}

/**
 * Every sample printed, in jobs of up to the most one job takes. A pattern is
 * printed as a picture, so a sample with one may differ more, and is named.
 */
export async function proveDrawings(
  deps: SvgToPdfDeps,
  runner: ChromiumWorkRunner,
  samples: readonly SvgSample[],
): Promise<DrawingProof> {
  const lines: string[] = [];
  let ok = true;
  for (let from = 0; from < samples.length; from += MAX_DRAWINGS) {
    const some = samples.slice(from, from + MAX_DRAWINGS);
    const run = await runSvgToPdf(
      some.map((s) => ({ name: `${s.name}.svg`, bytes: bytesOf(s.svg) })),
      deps,
    );
    if (!run.ok) return { ok: false, lines: [...lines, `FAIL ${run.message}`] };
    const pages = await readDrawnPdf(run.output);
    if (pages.length !== some.length)
      return {
        ok: false,
        lines: [...lines, `FAIL ${pages.length} pages of ${some.length}`],
      };
    const texts = await Promise.all(
      some.map(async (s) => {
        const decoded = await decodeDrawing(bytesOf(s.still ?? s.svg));
        const text = decoded.ok ? decoded.text : "";
        return text.includes(`"${SVG_NS}"`)
          ? text
          : text.replace("<svg", `<svg xmlns="${SVG_NS}"`);
      }),
    );
    const far = await differences(
      run.output,
      await drawingPictures(
        runner,
        some.map((s, i) => ({
          text: texts[i]!,
          width: s.pt[0] / 0.75,
          height: s.pt[1] / 0.75,
        })),
      ),
    );
    some.forEach((s, i) => {
      const page = pages[i]!;
      const problems: string[] = [];
      if (page.size.some((side, k) => Math.abs(side - s.pt[k]!) > 0.1))
        problems.push(`the page is ${page.size}, not ${s.pt}`);
      for (const word of s.words ?? [])
        if (!page.text.includes(lettersOf(word)))
          problems.push(`the words "${word}" are not text`);
      const patterned = run.meta.drawings[i]!.patterns === true;
      if (far[i]! > (patterned ? MOST_WITH_PATTERN : MOST_DIFFERENCE))
        problems.push("it does not look like the drawing");
      if (problems.length > 0) ok = false;
      lines.push(
        `${problems.length > 0 ? "FAIL" : "ok"} ${s.name}: ${far[i]!.toFixed(2)}% off, ${page.paths.length} paths, ${page.pictures.length} pictures${patterned ? " (its pattern is a picture)" : ""}${problems.map((p) => `; ${p}`).join("")}`,
      );
    });
  }
  return { ok, lines };
}

/** A small crafted file; each level holds ten times as many parts. */
export const manyCopies = (levels: number, times = 1) =>
  `<svg xmlns="${SVG_NS}" width="200" height="100"><defs><path id="a0" d="M9 9h9v9z"/>${Array.from({ length: levels }, (_, i) => `<g id="a${i + 1}">${`<use href="#a${i}"/>`.repeat(10)}</g>`).join("")}</defs>${`<use href="#a${levels}"/>`.repeat(times)}</svg>`;

/** A small crafted file that takes minutes to draw, and little memory. */
export const slowDrawing = () =>
  `<svg xmlns="${SVG_NS}" width="200" height="100"><defs>${Array.from({ length: 7 }, (_, i) => `<mask id="a${i + 1}">${`<path d="M9 9h99v9z"${i > 0 ? ` mask="url(#a${i})"` : ""}/>`.repeat(10)}</mask>`).join("")}</defs><path d="M9 9h99v9z" mask="url(#a7)"/></svg>`;

/**
 * The most memory each browser process on this computer has held, in MB; null
 * where the processes cannot be read.
 */
function browserProcesses(): number[] | null {
  if (process.platform !== "linux") return null;
  return readdirSync("/proc").flatMap((id) => {
    if (!/^\d+$/.test(id)) return [];
    try {
      if (!/chrom/i.test(readFileSync(`/proc/${id}/cmdline`, "latin1")))
        return [];
      const status = readFileSync(`/proc/${id}/status`, "latin1");
      return [Number(/^VmHWM:\s*(\d+)/m.exec(status)?.[1] ?? 0) / 1024];
    } catch {
      return []; // It ended while we looked.
    }
  });
}

/** What one browser process may hold: as much as the reader of a PDF may. */
const MOST_MEMORY_MB = 4096;

/**
 * The limit the proof puts on a browser's memory: above what one drawing of
 * the start-up proof needs, far below what {@link heldCopies} asks for.
 */
export const TIGHT_MEMORY_BYTES = 1500 * 1024 * 1024;

/** A small crafted file that needs more than that. */
const heldCopies = () =>
  `<svg xmlns="${SVG_NS}" width="200" height="100"><path d="M9 9h9v9z"/><image href="data:image/svg+xml;base64,${Buffer.from(manyCopies(6)).toString("base64")}" width="99" height="99"/></svg>`;

/** What must be refused, and the words that must be in the reason. */
const REFUSALS: Readonly<Record<string, readonly [string, RegExp]>> = {
  "empty.svg": [`<svg xmlns="${SVG_NS}"/>`, /nothing to see/],
  "linked.svg": [
    `<svg xmlns="${SVG_NS}"><image href="https://example.com/a.png" width="9" height="9"/></svg>`,
    /links to.*a\.png/,
  ],
  "broken.svg": [`<svg xmlns="${SVG_NS}">\n<g>\n</svg>`, /error on line 3/],
  "copies.svg": [manyCopies(9), /draws more than a billion parts/],
  "page.svg": ["<!doctype html><html><p>Hi</html>", /web page/],
};

export interface ProofRun {
  deps: SvgToPdfDeps;
  runner: ChromiumWorkRunner;
  requests: () => readonly string[];
  samples: readonly SvgSample[];
  /**
   * The same engine with a few seconds for a job. Given in the worker image
   * alone: what it checks is how that system ends a browser.
   */
  short?: SvgToPdfDeps;
  /** The same engine with {@link TIGHT_MEMORY_BYTES}, there alone too. */
  tight?: SvgToPdfDeps;
}

/**
 * The whole proof: the samples, the drawing of the start-up proof with nothing
 * asked of the network, the refusals, and two controls, wrong drawings that
 * the readers must find wrong.
 */
export async function runDrawingImageProof(
  asked: ProofRun,
): Promise<DrawingProof> {
  const { samples } = asked;
  const drawn = await proveDrawings(asked.deps, asked.runner, samples);
  const enough = drawn.ok && samples.length >= 40;
  const checks = await proveChecks(asked);
  return {
    ok: enough && checks.ok,
    lines: [
      ...drawn.lines,
      `${enough ? "ok" : "FAIL"} ${samples.length} drawings, at least 40`,
      ...checks.lines,
    ],
  };
}

/** All of the proof but the samples one by one. */
export async function proveChecks({
  deps,
  runner,
  requests,
  samples,
  short,
  tight,
}: ProofRun): Promise<DrawingProof> {
  const lines: string[] = [];
  const checks: [string, boolean][] = [];
  const problemsOf = async (svg: string) => {
    const run = await runSvgToPdf(
      [{ name: "probe.svg", bytes: bytesOf(svg) }],
      deps,
    );
    return run.ok
      ? proofDrawingProblems(await readDrawnPdf(run.output))
      : [run.message];
  };
  const problems = await problemsOf(PROOF_DRAWING);
  lines.push(...problems.map((p) => `FAIL the ruler: ${p}`));
  checks.push([
    "the ruler, its word, no script, no sign for a linked picture",
    problems.length === 0,
  ]);
  checks.push(
    ...(await Promise.all(
      Object.entries(REFUSALS).map(
        async ([name, [svg, want]]): Promise<[string, boolean]> => {
          const run = await runSvgToPdf([{ name, bytes: bytesOf(svg) }], deps);
          return [
            `${name} is refused with its reason`,
            !run.ok && run.kind === "refused" && want.test(run.message),
          ];
        },
      ),
    )),
  );
  if (short) {
    const slow = await runSvgToPdf(
      [{ name: "slow.svg", bytes: bytesOf(slowDrawing()) }],
      short,
    );
    checks.push([
      "a small crafted file is refused in time",
      !slow.ok && /still being drawn after/.test(slow.message),
    ]);
    let left = browserProcesses();
    // The browser is stopped; its other processes end a moment later.
    for (let look = 0; left?.length && look < 20; look++) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      left = browserProcesses();
    }
    if (left !== null)
      checks.push([
        `no browser is left running after it (${left.length})`,
        left.length === 0,
      ]);
  }
  if (tight) {
    const [small, held] = [
      await runSvgToPdf(
        [{ name: "small.svg", bytes: bytesOf(PROOF_DRAWING) }],
        tight,
      ),
      await runSvgToPdf(
        [{ name: "held.svg", bytes: bytesOf(heldCopies()) }],
        tight,
      ),
    ];
    checks.push([
      "with a tight limit on its memory the ruler is drawn",
      small.ok,
    ]);
    checks.push([
      `and a drawing that needs more is stopped (${held.ok ? "it was drawn" : held.message.slice(0, 60)})`,
      !held.ok && /needs more memory/.test(held.message),
    ]);
  }
  if (short && browserProcesses()) {
    // 914,000 parts, a little under the most one drawing may have.
    let most = 0;
    const watch = setInterval(() => {
      most = Math.max(most, ...(browserProcesses() ?? []));
    }, 50);
    const large = await runSvgToPdf(
      [{ name: "large.svg", bytes: bytesOf(manyCopies(5, 3)) }],
      deps,
    );
    clearInterval(watch);
    checks.push([
      `the largest drawing it takes is drawn, and a browser process held ${Math.round(most)} MB, under ${MOST_MEMORY_MB}`,
      large.ok && most > 0 && most < MOST_MEMORY_MB,
    ]);
  }
  const cut = await problemsOf(
    PROOF_DRAWING.replace("M10 20H110", "M10 20H109.9"),
  );
  checks.push([
    "CONTROL: a line 0.1 mm too short is found",
    cut.some((p) => p.startsWith("the line runs")),
  ]);
  const [first, second] = samples;
  const swapped = await proveDrawings(deps, runner, [
    { ...first!, pt: second!.pt },
  ]);
  checks.push(["CONTROL: a page of the wrong size is found", !swapped.ok]);
  checks.push([
    `nothing was asked of the network (${requests().length})`,
    requests().length === 0,
  ]);
  for (const [what, held] of checks)
    lines.push(`${held ? "ok" : "FAIL"} ${what}`);
  return { ok: checks.every(([, held]) => held), lines };
}
