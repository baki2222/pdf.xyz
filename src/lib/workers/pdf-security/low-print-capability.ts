/**
 * Does THIS worker image write "Low quality only" printing (audit
 * protect-pdf#4)?
 *
 * An image built before the choice refuses `permissions.print: "low"` with a
 * field error, so it never returns a file that prints in full; but the web
 * tier deploys on its own (CLAUDE.md rule 5), and a choice every job refuses
 * is no choice. The panel and the batch offer it only while the live
 * heartbeat carries `protectLowPrint: true`, which the daemon publishes from
 * this proof.
 *
 * ONE REAL JOB in the executor's order (`../capability-chain`), through the
 * daemon's registry, on this image's own qpdf. The delivered file's /P is
 * read back here by its two bits, written out as literals rather than asked
 * of `printPermissionFromP`: bit 3 (print) on, bit 12 (high quality) off.
 * No qpdf, any throw, or a run past the timeout is false.
 */
import { PDFDocument } from "pdf-lib";
import {
  resolveWorkerArtifactManifest,
  type ArtifactManifestGate,
} from "../artifacts";
import { proveThroughExecutorOrder } from "../capability-chain";
import { createProcessorRegistry } from "../processor";
import { resolveWorkerSoundness, type SoundnessGate } from "../soundness";
import type { PdfSecurityDeps } from "./engine";
import { nativePdfSecurityDeps } from "./native";
import { readEncryptPermissions } from "./permission-bits";

/** qpdf answers this one-page file in well under a second. */
export const LOW_PRINT_PROBE_TIMEOUT_MS = 30_000;

export async function provesProtectLowPrint(
  env: Record<string, string | undefined> = process.env,
  deps: PdfSecurityDeps = nativePdfSecurityDeps(env),
  build: typeof createProcessorRegistry = createProcessorRegistry,
  soundness: SoundnessGate = resolveWorkerSoundness(env),
  manifest: ArtifactManifestGate = resolveWorkerArtifactManifest(env),
  timeoutMs: number = LOW_PRINT_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  if (!deps.qpdf) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    const run = async () => {
      const doc = await PDFDocument.create();
      doc.addPage([200, 200]);
      const artifact = await proveThroughExecutorOrder({
        tool: "protect-pdf",
        input: {
          bytes: await doc.save(),
          filename: "probe.pdf",
          contentType: "application/pdf",
        },
        // Test values for a file nobody keeps.
        options: {
          password: "probe-open",
          ownerPassword: "probe-owner",
          permissions: { print: "low" },
        },
        registry: build({ pdfSecurity: deps }),
        soundness,
        manifest,
      });
      const p = artifact ? readEncryptPermissions(artifact.bytes) : null;
      return p !== null && (p & 0x4) !== 0 && (p & 0x800) === 0;
    };
    return (await Promise.race([run(), timedOut])) === true;
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
