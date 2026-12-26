/**
 * Does THIS worker image read a PDF's tables as one bank statement (audit
 * catalogue-missing-tools#11)?
 *
 * An image built before the setting IGNORES `statement: true` (the option
 * parser leaves unknown keys alone) and returns Extract Tables' own ZIP, so
 * the page Bank Statement to Excel would hand over a file it does not
 * describe. The page runs, and the job route admits the option, only while
 * the live heartbeat carries `bankStatement: true`, published from this proof.
 *
 * ONE REAL JOB in the executor's order (`../capability-chain`), through the
 * daemon's registry and this image's own extractor, its workbook read back
 * cell by cell (`./statement-proof`). No extractor, any throw, or a run past
 * the timeout is false.
 */
import {
  resolveWorkerArtifactManifest,
  type ArtifactManifestGate,
} from "../artifacts";
import { runThroughExecutorOrder } from "../capability-chain";
import { createProcessorRegistry } from "../processor";
import { resolveWorkerSoundness, type SoundnessGate } from "../soundness";
import type { TableExtractDeps } from "./engine";
import { statementProofPdf, statementVerdict } from "./statement-proof";

/** One page of a few lines; the extractor answers it in under a second. */
export const STATEMENT_PROBE_TIMEOUT_MS = 30_000;

export async function provesBankStatement(
  deps: TableExtractDeps,
  env: Record<string, string | undefined> = process.env,
  soundness: SoundnessGate = resolveWorkerSoundness(env),
  manifest: ArtifactManifestGate = resolveWorkerArtifactManifest(env),
  timeoutMs: number = STATEMENT_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const run = async () => {
    const ran = await runThroughExecutorOrder({
      tool: "extract-tables",
      input: {
        bytes: await statementProofPdf(),
        filename: "probe.pdf",
        contentType: "application/pdf",
      },
      options: { statement: true },
      registry: createProcessorRegistry({ tableExtract: deps }),
      soundness,
      manifest,
    });
    return (
      ran.stage === "delivered" &&
      (await statementVerdict(ran.artifact.bytes, ran.result.results)).ok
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
