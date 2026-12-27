// @vitest-environment node
// @native-canvas
/**
 * The start-up proof (`ocrUnevenLight`) and the image proof say yes for an
 * image whose step works, and no for each way it can fail. OCRmyPDF and
 * poppler are played; the page is the real one. The engines meet it in
 * `pnpm worker:ocr-light-proof`.
 */
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { renderPdfPages } from "@/tests/pdf-render";
import { buildOcrResultMeta } from "@/lib/jobs/ocr";
import type { PopplerExec } from "../page-pictures/after-ghostscript";
import type { OcrProcessorDeps } from "../processor/ocr";
import {
  LIGHT_LOST_SHARE,
  provesOcrUnevenLight,
  unevenLightProblem,
  type LightProofSeams,
} from "./light-capability";
import {
  LIGHT_PROBE_HEIGHT,
  LIGHT_PROBE_LINES,
  LIGHT_PROBE_WIDTH,
  lightProbePdf,
  lightProbePixels,
  lightProbeShare,
} from "./light-probe";
import {
  LIGHT_PICTURES,
  runLightProof,
  type LightPictureRun,
  type LightProofDeps,
} from "./light-proof";

const ALL = LIGHT_PROBE_LINES.join("\n");
/** What is left of each line when its first half is in the dark. */
const HALF = LIGHT_PROBE_LINES.map((l) => l.slice(l.length / 2)).join("\n");

describe("the page", () => {
  it("is a PDF of one picture, drawn as its pixels are", async () => {
    const pdf = lightProbePdf();
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
    const [page] = await renderPdfPages(pdf, LIGHT_PROBE_WIDTH);
    const pixels = lightProbePixels();
    let most = 0;
    for (let i = 0; i < pixels.length; i += 7)
      most = Math.max(most, Math.abs(page!.data[i * 4]! - pixels[i]!));
    expect([page!.width, page!.height]).toEqual([
      LIGHT_PROBE_WIDTH,
      LIGHT_PROBE_HEIGHT,
    ]);
    expect(most).toBeLessThanOrEqual(1);
  }, 60_000);

  it("loses much of its paper to one level of grey, and none in even light", () => {
    // Otsu's level, as Tesseract chooses it, over the whole page.
    const lost = (pixels: Uint8Array) => {
      const counts = new Array<number>(256).fill(0);
      for (const v of pixels) counts[v]! += 1;
      const sum = counts.reduce((a, n, v) => a + n * v, 0);
      let [below, weight, best, cut] = [0, 0, 0, 0];
      counts.forEach((n, v) => {
        below += n;
        weight += n * v;
        const above = pixels.length - below;
        if (!below || !above) return;
        const apart =
          (sum * below - weight * pixels.length) ** 2 / (below * above);
        if (apart > best) [best, cut] = [apart, v];
      });
      const even = lightProbePixels("even");
      let paper = 0;
      let dark = 0;
      pixels.forEach((v, i) => {
        if (even[i]! < 200) return;
        paper += 1;
        if (v <= cut) dark += 1;
      });
      return dark / paper;
    };
    expect(lost(lightProbePixels())).toBeGreaterThan(0.3);
    expect(lost(lightProbePixels("even"))).toBe(0);
  });

  it("the share counts the words of the page", () => {
    expect(lightProbeShare(ALL)).toBe(1);
    expect(lightProbeShare("")).toBe(0);
    expect(lightProbeShare(HALF)).toBeLessThan(LIGHT_LOST_SHARE);
    expect(lightProbeShare(HALF)).toBeGreaterThan(0.3);
  });
});

/** OCR that gives this text, and this page back. */
const reads = (text: string, page = lightProbePdf()): OcrProcessorDeps => ({
  engines: { ocrmypdf: true, tesseract: true },
  runner: async ({ options }) => ({
    artifacts: [
      {
        filename: "probe-ocr.pdf",
        contentType: "application/pdf",
        bytes: page,
      },
      {
        filename: "probe.txt",
        contentType: "text/plain; charset=utf-8",
        bytes: new TextEncoder().encode(text),
      },
    ],
    meta: buildOcrResultMeta({
      engine: "ocrmypdf",
      languages: options.languages,
      outputMode: options.outputMode,
      producedSearchablePdf: true,
      producedTextSidecar: true,
      pageCount: 1,
    }),
  }),
});

const drawn =
  (...pages: string[]): PopplerExec =>
  async () => ({ stdout: new TextEncoder().encode(pages.shift() ?? "") });

/** The PDF's two pages, then the picture's two. */
const SAME = ["P6 page", "P6 page", "P6 photo", "P6 photo"];
const works: LightProofSeams = {
  ocr: (step) => reads(step ? ALL : HALF),
  poppler: drawn(...SAME),
};

/** OCR whose answer depends on what is sent: a PDF, or a picture. */
const byKind =
  (pdf: LightProofSeams["ocr"], picture: LightProofSeams["ocr"]) =>
  (step: boolean): OcrProcessorDeps => ({
    ...pdf!(step),
    runner: (job) =>
      (job.inputs[0]!.contentType === "application/pdf" ? pdf! : picture!)(step)
        .runner!(job),
  });

describe("provesOcrUnevenLight", () => {
  it("says yes when the step reads the page and the control does not", async () => {
    expect(await unevenLightProblem({}, works)).toBeNull();
    expect(
      await provesOcrUnevenLight({}, { ...works, poppler: drawn(...SAME) }),
    ).toBe(true);
  });

  const cases: [string, LightProofSeams, RegExp][] = [
    [
      "the step does nothing",
      { ...works, ocr: () => reads(HALF) },
      /of the words read/,
    ],
    [
      "the page would be read anyway",
      { ...works, ocr: () => reads(ALL) },
      /control read/,
    ],
    [
      "the page in the file is another",
      { ...works, poppler: drawn("P6 page", "P6 other") },
      /not the one that was sent/,
    ],
    [
      "poppler draws nothing",
      { ...works, poppler: drawn("", "") },
      /not the one that was sent/,
    ],
    ["there is no OCR", { ...works, ocr: () => ({}) }, /did not deliver/],
    [
      "the step does nothing for a picture",
      { ...works, ocr: byKind(works.ocr, () => reads(HALF)) },
      /^probe\.png: only .* of the words read/,
    ],
    [
      "a picture comes back changed",
      { ...works, poppler: drawn("P6 page", "P6 page", "P6 photo", "P6 grey") },
      /^probe\.png: the page in the file is not/,
    ],
  ];
  it.each(cases)("says no when %s", async (_name, seams, why) => {
    const fresh = {
      ...seams,
      poppler: seams.poppler === works.poppler ? drawn(...SAME) : seams.poppler,
    };
    expect(await unevenLightProblem({}, fresh)).toMatch(why);
  });

  it("says no, and does not throw, on an error or when it takes too long", async () => {
    const throws = async () => {
      throw new Error("no poppler");
    };
    expect(await provesOcrUnevenLight({}, { ...works, poppler: throws })).toBe(
      false,
    );
    const never: PopplerExec = () => new Promise(() => {});
    expect(
      await provesOcrUnevenLight({}, { ...works, poppler: never }, 20),
    ).toBe(false);
  });
});

describe("the image proof", () => {
  const good = (over: Partial<LightProofDeps> = {}): LightProofDeps => ({
    missing: () => null,
    pythonChecks: async () => [{ name: "a page", ok: true, detail: "" }],
    startUp: async (step) => (step === "ours" ? null : "words lost"),
    ocr: async (page, step) => {
      const text = page === "even" || step === "ours" ? ALL : HALF;
      return { share: lightProbeShare(text), text, samePage: true, ms: 1 };
    },
    picture: async (_name, page, step) => {
      const text = page === "even" || step === "ours" ? ALL : HALF;
      const share = lightProbeShare(text);
      return { share, text, samePage: true, ms: 1, confidence: 0.9, bytes: 9 };
    },
    word: async () => 1,
    log: () => {},
    ...over,
  });

  it("is 0 for an image that does it, 2 for one that lacks a program", async () => {
    expect(await runLightProof(good())).toBe(0);
    expect(await runLightProof(good({ missing: () => "ocrmypdf" }))).toBe(2);
  });

  const { ocr, picture } = good();
  /** The last kind of picture answers otherwise, so each kind is asked. */
  const odd =
    (
      when: (page: string, step: string) => boolean,
      over: Partial<LightPictureRun>,
    ): LightProofDeps["picture"] =>
    async (name, page, step) => ({
      ...(await picture(name, page, step)),
      ...(name === LIGHT_PICTURES.at(-1) && when(page, step) ? over : {}),
    });
  const evened = (page: string, step: string) =>
    page === "shadow" && step === "ours";
  const bad: [string, Partial<LightProofDeps>][] = [
    ["Python has no Pillow", { pythonChecks: async () => null }],
    [
      "a Python check fails",
      { pythonChecks: async () => [{ name: "x", ok: false, detail: "" }] },
    ],
    ["the start-up proof says no", { startUp: async () => "lost" }],
    ["the start-up proof cannot say no", { startUp: async () => null }],
    [
      "a step that does not load costs the job",
      {
        ocr: async (page, step, choices) => ({
          ...(await ocr(page, step, choices)),
          ...(step === "does not load" ? { share: null, text: "" } : {}),
        }),
      },
    ],
    [
      "the page is changed beside Redo",
      {
        ocr: async (page, step, choices) => ({
          ...(await ocr(page, step, choices)),
          samePage: choices?.redoOcr !== true,
        }),
      },
    ],
    [
      "a page in even light reads differently",
      {
        ocr: async (page, step, choices) => {
          const run = await ocr(page, step, choices);
          return page === "even" && step === "ours"
            ? { ...run, text: `${run.text}!` }
            : run;
        },
      },
    ],
    ["PDF to Word loses the words", { word: async () => 0.5 }],
    ["a picture loses its words", { picture: odd(evened, { share: 0.6 }) }],
    ["a picture is changed", { picture: odd(evened, { samePage: false }) }],
    [
      "a picture has no confidence",
      { picture: odd(evened, { confidence: null }) },
    ],
    ["a picture's PDF is much larger", { picture: odd(evened, { bytes: 20 }) }],
    [
      "a picture would be read anyway",
      { picture: odd((_, step) => step === "none", { share: 1 }) },
    ],
    [
      "a picture in even light reads differently",
      {
        picture: odd((page, s) => page === "even" && s === "ours", {
          text: "x",
        }),
      },
    ],
    [
      "a broken step costs a picture's job",
      { picture: odd((_, s) => s === "breaks on a page", { share: null }) },
    ],
  ];
  it.each(bad)("is 1 when %s", async (_name, over) => {
    expect(await runLightProof(good(over))).toBe(1);
  });
});
