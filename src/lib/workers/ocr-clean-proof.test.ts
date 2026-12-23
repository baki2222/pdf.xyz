// @vitest-environment node
// @native-canvas
/**
 * The in-image clean-up proof's verdicts, on the REAL fixture through the real
 * renderer; only the engines are played. Each verdict must fail on what it is
 * there to catch. `pnpm worker:ocr-clean-proof` is where unpaper meets it.
 *
 * SPECK_READINGS, from a throwaway container of the live worker image on
 * 2026-12-23 (OCRmyPDF 14.0.1, Tesseract 5.3.0; no unpaper, so "cleaned" is
 * its noise filter written out in a script): words read of 60, by the share
 * of the page covered in 2 x 2 specks. Clean page 60. At 0.01: 38 noisy, 58
 * cleaned. At 0.02: 0 and 56. At 0.03: 0 and 53. Single-pixel specks were
 * tried first and Tesseract read through them (56 of 60 at 0.03).
 */
import { describe, expect, it } from "vitest";
import { renderPdfPages } from "@/tests/pdf-render";
import { scanOfFirstPage } from "@/tests/word-ocr-proof-fixtures";
import { greyOf } from "./ocr-deskew-proof";
import {
  addSpecks,
  CLEAN_PROOF_LINES,
  cleanProofPage,
  runOcrCleanProof,
  SPECK_SHARE,
  wordsRead,
  type OcrCleanProofDeps,
} from "./ocr-clean-proof";
import { OCR_REFUSAL_MESSAGES } from "./ocr-engine-errors";
import type { Processor } from "./processor/types";

const SIDE = 1100;
const scan: OcrCleanProofDeps["scan"] = (typed, degrade) =>
  scanOfFirstPage(typed, SIDE, degrade);
const render = async (pdf: Uint8Array) =>
  greyOf((await renderPdfPages(pdf, SIDE))[0]!);

const TEXT = CLEAN_PROOF_LINES.join("\n");
const cleanScan = cleanProofPage().then((p) => scan(p));

interface Played {
  /** What reading a noisy page gives with the choice off / on. */
  off?: string;
  on?: string;
  /** The page picture delivered with the choice on. */
  picture?: (noisy: Uint8Array) => Promise<Uint8Array>;
  /** The refusal without unpaper. */
  refusal?: string;
  final?: (noisy: Uint8Array) => Promise<Uint8Array | null>;
  pairCode?: number;
  startUp?: (present: boolean) => boolean;
}

async function run(p: Played = {}) {
  const lines: string[] = [];
  const texts = new Map<Uint8Array, string>();
  let present = true;
  const cleanBytes = await cleanScan;
  // By the scan it came from, not its bytes: a PDF carries its own time.
  const specked = new Set<Uint8Array>();
  const ocr = {
    capability: () => ({ ready: true }),
    process: async (input: {
      inputs: { bytes: Uint8Array }[];
      options: Record<string, unknown>;
    }) => {
      const bytes = input.inputs[0]!.bytes;
      const asked = input.options.cleanScan === true;
      if (asked && !present)
        return {
          ok: false,
          error: {
            code: "unprocessable_entity",
            message: p.refusal ?? OCR_REFUSAL_MESSAGES["clean-unavailable"],
            retryable: false,
          },
        };
      const noisy = specked.has(bytes);
      const out = (asked && p.picture ? await p.picture(bytes) : bytes).slice();
      texts.set(out, !noisy ? TEXT : asked ? (p.on ?? TEXT) : (p.off ?? "ax"));
      return {
        ok: true,
        artifacts: [{ contentType: "application/pdf", bytes: out }],
      };
    },
  } as unknown as Processor;
  const code = await runOcrCleanProof({
    ocr,
    scan: async (typed, degrade) => {
      const pdf = await scan(typed, degrade);
      if (degrade) specked.add(pdf);
      return pdf;
    },
    render,
    pdfText: async (pdf) => texts.get(pdf) ?? "",
    ocrmypdf: async (pdf, flags) =>
      flags.includes("--redo-ocr")
        ? {
            code: p.pairCode ?? 1,
            stderr: "--redo-ocr is not compatible with --clean-final",
            output: null,
          }
        : {
            code: 0,
            stderr: "",
            output: p.final ? await p.final(pdf) : cleanBytes,
          },
    unpaperPresent: () => present,
    startUpProof: async () => (p.startUp ?? ((x) => x))(present),
    withoutUnpaper: async (body) => {
      present = false;
      try {
        return await body();
      } finally {
        present = true;
      }
    },
    log: (line) => lines.push(line),
  });
  return { code, failed: lines.filter((l) => l.startsWith("FAIL")), lines };
}

describe("the fixture", () => {
  it("holds enough different words to count", () => {
    expect(wordsRead(TEXT)).toEqual({ read: 60, of: 60 });
    expect(wordsRead("the harbour")).toEqual({ read: 2, of: 60 });
  });

  it("is specked over the share it says, the same way each time", () => {
    const make = () => {
      const g = new Uint8Array(400 * 500).fill(255);
      addSpecks(g, 400, 500);
      return g;
    };
    const a = make();
    expect(a).toEqual(make());
    const dark = a.filter((v) => v < 128).length / a.length;
    expect(dark).toBeGreaterThan(SPECK_SHARE * 0.9);
    expect(dark).toBeLessThanOrEqual(SPECK_SHARE);
  });
});

describe("runOcrCleanProof: each verdict can fail", () => {
  it("PROVEN when cleaning reads the page and leaves it alone", async () => {
    const r = await run();
    expect(r.failed).toEqual([]);
    expect(r.code).toBe(0);
    expect(r.lines.filter((l) => l.startsWith("PASS")).length).toBe(19);
  }, 60_000);

  it.each<[string, Played, RegExp, number]>([
    ["the noisy page was readable anyway", { off: TEXT }, /CONTROL/, 1],
    ["cleaning reads nothing", { on: "ax" }, /choice|choice on is read/, 5],
    [
      "cleaning changes the page",
      { picture: async () => cleanScan },
      /choice on: the page picture/,
      1,
    ],
    [
      "--clean-final leaves the page alone",
      { final: async (n) => n },
      /--clean-final changes/,
      1,
    ],
    [
      "--clean-final gives no file",
      { final: async () => null },
      /no output/,
      1,
    ],
    ["the engine takes the pair", { pairCode: 0 }, /refuses --redo-ocr/, 1],
    [
      "the refusal does not name the box",
      { refusal: "The OCR engine could not process this file." },
      /WITHOUT UNPAPER: the job/,
      1,
    ],
    [
      "the heartbeat claims it without unpaper",
      { startUp: () => true },
      /start-up proof says no/,
      1,
    ],
    [
      "the heartbeat never claims it",
      { startUp: () => false },
      /says this image can/,
      1,
    ],
  ])(
    "NOT PROVEN when %s",
    async (_name, played, line, count) => {
      const r = await run(played);
      expect(r.code).toBe(1);
      expect(r.failed.join("\n")).toMatch(line);
      expect(r.failed, r.failed.join("\n")).toHaveLength(count);
    },
    60_000,
  );
});
