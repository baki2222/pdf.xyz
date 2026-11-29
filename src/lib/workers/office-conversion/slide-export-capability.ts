/**
 * The start-up proof, published on the heartbeat as `pptExportOptions`,
 * that THIS image's PowerPoint to PDF passes Include speaker notes and
 * Include hidden slides to LibreOffice's Impress PDF export (audit wave 2
 * powerpoint-to-pdf#3, 2026-11-29).
 *
 * WHY A PROOF AND NOT A FLAG. The worker image ships separately from the web
 * tier (CLAUDE.md rule 5): an image built before this ignores the two keys
 * and prints LibreOffice's default (no notes, no hidden slides), so the
 * panel offers the boxes only while a fresh beat carries this key. An image
 * built before it publishes no key, which the reader parses as `false`.
 *
 * WHAT IT RUNS. PowerPoint to PDF jobs through the executor's order
 * (`../capability-chain`), on the registry the daemon builds, whose Office
 * processor holds the image's OWN LibreOffice runner. Only the soffice
 * PROCESS and its disk are stand-ins (`sheetSetupProbeRecorder`): they
 * record each start's arguments and answer a PDF.
 *
 * PASS requires ALL of: a .pptx with both options is delivered by ONE start
 * whose `--convert-to` is exactly `impressPdfTarget({notes, hidden})`; one
 * with notes only names `ExportNotesPages` and not `ExportHiddenSlides`;
 * the CONTROL with no options is one start to plain `pdf`; and a malformed
 * value ("yes") is refused with NO start.
 *
 * WHAT A PASS DOES NOT MEAN. That this image's LibreOffice then prints the
 * notes pages and the hidden slides is a property of the real program:
 * `pnpm worker:office-input-proof` (container.yml) converts a deck with a
 * speaker note and a hidden slide each way and reads the PDF's pages and
 * words.
 */
import {
  resolveWorkerArtifactManifest,
  type ArtifactManifestGate,
} from "../artifacts";
import { runThroughExecutorOrder } from "../capability-chain";
import { createProcessorRegistry } from "../processor";
import { resolveWorkerSoundness, type SoundnessGate } from "../soundness";
import { createNativeLibreOfficePdfRunner } from "./native";
import { resolveNativeOfficeConversionConfig } from "./native-config";
import { sheetSetupProbeRecorder } from "./sheet-setup-capability";
import {
  INCLUDE_HIDDEN_SLIDES_OPTION,
  INCLUDE_NOTES_OPTION,
  impressPdfTarget,
} from "./slide-export";

/** A .pptx's first bytes: a ZIP local-file header. */
const PPTX_HEAD = new Uint8Array([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0,
]);

export interface SlideExportProbeOptions {
  readonly env?: Record<string, string | undefined>;
  readonly build?: typeof createProcessorRegistry;
  readonly soundness?: SoundnessGate;
  readonly manifest?: ArtifactManifestGate;
}

/** True when this image's PowerPoint to PDF hands both choices to LibreOffice. */
export async function provesPptExportOptions(
  options: SlideExportProbeOptions = {},
): Promise<boolean> {
  try {
    const env = options.env ?? process.env;
    const recorder = sheetSetupProbeRecorder(new Uint8Array());
    const config = resolveNativeOfficeConversionConfig(env);
    const libreoffice = createNativeLibreOfficePdfRunner(config, {
      exec: recorder.exec,
      fs: recorder.fs,
      resolveOnPath: () => true,
      fileExists: () => true,
    });
    const registry = (options.build ?? createProcessorRegistry)({
      officeConversion: {
        libreoffice,
        limits: {
          maxInputBytes: config.maxInputBytes,
          maxOutputBytes: config.maxOutputBytes,
        },
      },
    });
    const soundness = options.soundness ?? resolveWorkerSoundness(env);
    const manifest = options.manifest ?? resolveWorkerArtifactManifest(env);
    const job = async (opts: Record<string, unknown>) => {
      const from = recorder.calls.length;
      const ran = await runThroughExecutorOrder({
        tool: "powerpoint-to-pdf",
        input: {
          bytes: PPTX_HEAD,
          filename: "probe.pptx",
          contentType: "application/octet-stream",
        },
        options: opts,
        registry,
        soundness,
        manifest,
      });
      const starts = recorder.calls.slice(from);
      return {
        delivered: ran.stage === "delivered",
        targets: starts.map((a) => a[a.indexOf("--convert-to") + 1]),
      };
    };
    const both = await job({
      [INCLUDE_NOTES_OPTION]: true,
      [INCLUDE_HIDDEN_SLIDES_OPTION]: true,
    });
    if (!both.delivered || both.targets.length !== 1) return false;
    if (both.targets[0] !== impressPdfTarget({ notes: true, hidden: true }))
      return false;
    const notes = await job({ [INCLUDE_NOTES_OPTION]: true });
    if (!notes.delivered || notes.targets.length !== 1) return false;
    if (!notes.targets[0]?.includes("ExportNotesPages")) return false;
    if (notes.targets[0].includes("ExportHiddenSlides")) return false;
    // CONTROL: no options is plain `pdf`, as before.
    const plain = await job({});
    if (!plain.delivered || plain.targets.join() !== "pdf") return false;
    // A malformed value is refused before soffice starts.
    const bad = await job({ [INCLUDE_NOTES_OPTION]: "yes" });
    return !bad.delivered && bad.targets.length === 0;
  } catch {
    return false;
  }
}
