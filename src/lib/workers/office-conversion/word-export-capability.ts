/**
 * The start-up proof, published on the heartbeat as `wordExportOptions`,
 * that THIS image's Word to PDF hands its PDF type to LibreOffice and
 * delivers a PDF/A only when the file declares it (audit wave 2
 * word-to-pdf#7, 2026-12-23).
 *
 * WHY A PROOF AND NOT A FLAG. The worker image ships separately from the web
 * tier (CLAUDE.md rule 5): an older image ignores the key and returns an
 * ordinary PDF, so the panel offers the list only while a fresh beat carries
 * this. A beat without the key parses as `false`.
 *
 * WHAT IT RUNS. Word to PDF jobs through the executor's order, on the
 * registry the daemon builds and the image's OWN runner; only the soffice
 * process and its disk are stand-ins (`sheetSetupProbeRecorder`), which
 * record each start and answer a plain PDF with no PDF/A declaration.
 *
 * PASS requires ALL of: "tagged" is delivered by one start with exactly its
 * target; "pdfa-2b" is one start with exactly its target and is NOT
 * delivered, because the stand-in's PDF declares nothing; no choice is one
 * start to plain `pdf` (the control); an unknown value makes no start.
 *
 * WHAT A PASS DOES NOT MEAN. That this LibreOffice then writes the tags and
 * the declaration is `pnpm worker:office-input-proof`'s question.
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
import { WORD_PDF_TYPE_OPTION, wordPdfTarget } from "./word-export";

/** A .docx's first bytes: a ZIP local-file header. */
const DOCX_HEAD = new Uint8Array([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0,
]);

export interface WordExportProbeOptions {
  readonly env?: Record<string, string | undefined>;
  readonly build?: typeof createProcessorRegistry;
  readonly soundness?: SoundnessGate;
  readonly manifest?: ArtifactManifestGate;
}

export async function provesWordExportOptions(
  options: WordExportProbeOptions = {},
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
        tool: "word-to-pdf",
        input: {
          bytes: DOCX_HEAD,
          filename: "probe.docx",
          contentType: "application/octet-stream",
        },
        options: opts,
        registry,
        soundness,
        manifest,
      });
      const targets = recorder.calls
        .slice(from)
        .map((a) => a[a.indexOf("--convert-to") + 1]);
      return { delivered: ran.stage === "delivered", targets: targets.join() };
    };
    const tagged = await job({ [WORD_PDF_TYPE_OPTION]: "tagged" });
    if (!tagged.delivered || tagged.targets !== wordPdfTarget("tagged"))
      return false;
    const pdfa = await job({ [WORD_PDF_TYPE_OPTION]: "pdfa-2b" });
    if (pdfa.delivered || pdfa.targets !== wordPdfTarget("pdfa-2b"))
      return false;
    const plain = await job({});
    if (!plain.delivered || plain.targets !== "pdf") return false;
    const bad = await job({ [WORD_PDF_TYPE_OPTION]: "yes" });
    return !bad.delivered && bad.targets === "";
  } catch {
    return false;
  }
}
