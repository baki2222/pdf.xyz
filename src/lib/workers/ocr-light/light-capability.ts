/**
 * Does THIS worker image read a page in a shadow as well as a clean one
 * (`ocrUnevenLight` in the heartbeat)?
 *
 * What the OCR pages say of shadows rests on this image's own OCRmyPDF, which
 * must find and load `even_light.py`, and on its Python and Pillow; and the
 * worker image ships apart from the pages (CLAUDE.md rule 5). The step gives
 * a page back untouched on any error and the runner reads a file again when
 * the step cannot be loaded, so a step that does not work fails no job and
 * says nothing: this proof is what says it.
 *
 * One small page in a shadow (`./light-probe`) goes through OCR PDF in the
 * executor's order, on the deps the daemon's jobs get:
 *   (1) with the step its words are read;
 *   (2) CONTROL, without it many are lost, or the page would prove nothing;
 *   (3) the page in the file is, drawn by poppler, the one that was sent.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runThroughExecutorOrder } from "../capability-chain";
import { isolatedOcrSeams } from "../isolate/deps";
import { nativeOcrDeps } from "../ocr-native";
import {
  popplerExec,
  type PopplerExec,
} from "../page-pictures/after-ghostscript";
import { createProcessorRegistry } from "../processor";
import type { OcrProcessorDeps } from "../processor/ocr";
import { LIGHT_PROBE_DPI, lightProbePdf, lightProbeShare } from "./light-probe";

type Env = Record<string, string | undefined>;

/** Two readings of one small page; generous on a slow host. */
export const LIGHT_PROBE_TIMEOUT_MS = 60_000;
/** At least this share of the words is "read". */
export const LIGHT_READ_SHARE = 0.9;
/** At most this share without the step, or the shadow hides too little. */
export const LIGHT_LOST_SHARE = 0.8;

export interface LightProofSeams {
  /** OCR with the step (the daemon's own deps), or without it. */
  ocr?: (step: boolean) => OcrProcessorDeps;
  poppler?: PopplerExec;
}

/** Does poppler draw the first page of both PDFs the same, to the pixel? */
export async function samePageDrawn(
  one: Uint8Array,
  other: Uint8Array,
  exec: PopplerExec = popplerExec,
): Promise<boolean> {
  const dir = await mkdtemp(path.join(tmpdir(), "pdfxyz-light-"));
  try {
    const pages: Uint8Array[] = [];
    for (const [i, pdf] of [one, other].entries()) {
      const file = path.join(dir, `${i}.pdf`);
      await writeFile(file, pdf);
      const { stdout } = await exec(
        "pdftoppm",
        ["-r", String(LIGHT_PROBE_DPI), "-f", "1", "-l", "1", file],
        {
          timeout: 20_000,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
          encoding: "buffer",
        },
      );
      pages.push(stdout);
    }
    return pages[0]!.length > 0 && Buffer.compare(pages[0]!, pages[1]!) === 0;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Why the proof fails, or null. */
export async function unevenLightProblem(
  env: Env = process.env,
  seams: LightProofSeams = {},
): Promise<string | null> {
  const deps =
    seams.ocr ??
    ((step: boolean) =>
      nativeOcrDeps(env, {
        ...isolatedOcrSeams(env),
        ...(step ? {} : { evenLight: null }),
      }));
  const page = lightProbePdf();
  const read = async (step: boolean) => {
    const run = await runThroughExecutorOrder({
      tool: "ocr-pdf",
      input: {
        bytes: page,
        filename: "probe.pdf",
        contentType: "application/pdf",
      },
      options: { languages: ["eng"], outputMode: "both" },
      registry: createProcessorRegistry({ ocr: deps(step) }),
      env,
    });
    if (run.stage !== "delivered") return null;
    const [pdf, text] = run.result.artifacts;
    return pdf && text
      ? {
          pdf: pdf.bytes,
          share: lightProbeShare(new TextDecoder().decode(text.bytes)),
        }
      : null;
  };
  const percent = (share: number) => `${Math.round(share * 100)} per cent`;

  const lit = await read(true);
  if (!lit) return "OCR PDF did not deliver";
  if (lit.share < LIGHT_READ_SHARE)
    return `only ${percent(lit.share)} of the words read`;
  if (!(await samePageDrawn(page, lit.pdf, seams.poppler)))
    return "the page in the file is not the one that was sent";
  const dark = await read(false);
  if (!dark) return "OCR PDF did not deliver without the step";
  return dark.share <= LIGHT_LOST_SHARE
    ? null
    : `the control read ${percent(dark.share)} without the step`;
}

export async function provesOcrUnevenLight(
  env: Env = process.env,
  seams: LightProofSeams = {},
  timeoutMs: number = LIGHT_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    const problem = unevenLightProblem(env, seams);
    return (await Promise.race([problem, timedOut])) === null;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
