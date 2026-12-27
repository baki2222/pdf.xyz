/**
 * Does THIS worker turn a page into an SVG (audit catalogue-missing-tools#4)?
 *
 * The page runs, and `POST /api/jobs` admits a job, only while the live
 * heartbeat carries `pdfToSvg: true`, published from this proof. An image
 * from before the tool has no processor for it.
 *
 * TWO REAL JOBS in the executor's order (`../capability-chain`), through the
 * registry and this image's own mutool: letters as shapes and letters as text,
 * each file read back (`./proof`). No mutool, any throw, or a run past the
 * timeout is false.
 *
 * NO PRINT COLOURS IN THIS PAGE, on purpose. Without Ghostscript the tool still
 * makes every SVG and names a file whose colours it could not change; a proof
 * that asked for them would switch all of it off. `worker:svg-proof` asks for
 * them, before an image is shipped.
 *
 * NOR FOR THE LETTERS Ghostscript spoils on the way (`./native`), for the same
 * reason: the page is still the right picture. The step that puts them back is
 * proved at start-up by `lettersKept` (`../text-layer/letters-capability`), on
 * the same function and the same five pages; that THIS tool takes the step is
 * asked by `worker:svg-proof`, with a run that does not.
 */
import type { SvgLetters } from "@/lib/jobs/pdf-to-svg-options";
import { PDF_TO_SVG_TOOL, SVG_LETTERS } from "@/lib/jobs/pdf-to-svg-options";
import {
  resolveWorkerArtifactManifest,
  type ArtifactManifestGate,
} from "../artifacts";
import { runThroughExecutorOrder } from "../capability-chain";
import { createProcessorRegistry } from "../processor";
import { resolveWorkerSoundness, type SoundnessGate } from "../soundness";
import type { PdfToSvgDeps } from "./engine";
import { svgProofPdf, svgProofProblem } from "./proof";

/** One small page; mutool draws it in a fraction of a second. */
export const SVG_PROBE_TIMEOUT_MS = 30_000;

export async function provesPdfToSvg(
  deps: PdfToSvgDeps,
  env: Record<string, string | undefined> = process.env,
  soundness: SoundnessGate = resolveWorkerSoundness(env),
  manifest: ArtifactManifestGate = resolveWorkerArtifactManifest(env),
  timeoutMs: number = SVG_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const holds = async (letters: SvgLetters) => {
    const ran = await runThroughExecutorOrder({
      tool: PDF_TO_SVG_TOOL,
      input: {
        bytes: await svgProofPdf(),
        filename: "probe.pdf",
        contentType: "application/pdf",
      },
      options: { letters },
      registry: createProcessorRegistry({ pdfToSvg: deps }),
      soundness,
      manifest,
    });
    return (
      ran.stage === "delivered" &&
      ran.artifact.filename === "probe.svg" &&
      svgProofProblem(ran.artifact.bytes, letters) === null
    );
  };
  const run = async () => {
    for (const letters of SVG_LETTERS)
      if (!(await holds(letters))) return false;
    return true;
  };
  try {
    return await Promise.race([run(), timedOut]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
