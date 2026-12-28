/**
 * Does THIS worker turn a drawing into a PDF (audit
 * catalogue-missing-tools#10)?
 *
 * The page runs, and `POST /api/jobs` admits a job, only while the live
 * heartbeat carries `svgToPdf: true`, published from this proof. An image from
 * before the tool has no processor for it.
 *
 * ONE REAL JOB in the executor's order (`../capability-chain`), through the
 * registry and this image's own Chromium: a drawing with a ruler, a word, a
 * script and a linked picture, and the PDF read back (`./proof`). No Chromium,
 * any throw, or a run past the timeout is false.
 */
import { SVG_TO_PDF_TOOL } from "@/lib/jobs/svg-to-pdf-options";
import {
  resolveWorkerArtifactManifest,
  type ArtifactManifestGate,
} from "../artifacts";
import { runThroughExecutorOrder } from "../capability-chain";
import { createProcessorRegistry } from "../processor";
import { resolveWorkerSoundness, type SoundnessGate } from "../soundness";
import type { SvgToPdfDeps } from "./engine";
import { PROOF_DRAWING, proofDrawingProblems, readDrawnPdf } from "./proof";

/** Chromium starts and prints one page in about a second. */
export const DRAWING_PROBE_TIMEOUT_MS = 60_000;

export async function provesSvgToPdf(
  deps: SvgToPdfDeps,
  env: Record<string, string | undefined> = process.env,
  soundness: SoundnessGate = resolveWorkerSoundness(env),
  manifest: ArtifactManifestGate = resolveWorkerArtifactManifest(env),
  timeoutMs: number = DRAWING_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const run = async () => {
    const ran = await runThroughExecutorOrder({
      tool: SVG_TO_PDF_TOOL,
      input: {
        bytes: new TextEncoder().encode(PROOF_DRAWING),
        filename: "probe.svg",
        contentType: "image/svg+xml",
      },
      options: {},
      registry: createProcessorRegistry({ svgToPdf: deps }),
      soundness,
      manifest,
    });
    return (
      ran.stage === "delivered" &&
      ran.artifact.filename === "probe.pdf" &&
      proofDrawingProblems(await readDrawnPdf(ran.artifact.bytes)).length === 0
    );
  };
  try {
    return await Promise.race([run(), timedOut]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
