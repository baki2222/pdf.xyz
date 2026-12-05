/**
 * The start-up proof, published on the heartbeat as
 * `pptShowAndTemplateInputs`, that THIS image's PowerPoint to PDF takes
 * PowerPoint Show and template files — .ppsx, .pps, .potx and .pot — and
 * hands each to LibreOffice under its own extension (audit wave 2
 * powerpoint-to-pdf#2, 2026-11-29).
 *
 * WHY A PROOF AND NOT A FLAG. The worker image ships separately from the web
 * tier (CLAUDE.md rule 5): an image built before this refuses the four
 * extensions as "the uploaded file type does not match", whatever the
 * catalogue says. An image built before this key publishes no key, which
 * the reader parses as `false`.
 *
 * WHAT IT RUNS. One PowerPoint to PDF job per extension through the
 * executor's order (`../capability-chain`), on the registry the daemon
 * builds, whose Office processor holds the image's OWN LibreOffice runner
 * (`createNativeLibreOfficePdfRunner`). Only the soffice PROCESS and its
 * disk are stand-ins (`sheetSetupProbeRecorder`): they record each start's
 * arguments and answer a PDF, so a start-up probe launches no office suite.
 *
 * PASS requires, for each of {@link SLIDE_INPUT_PROBE_FILES}: delivered,
 * exactly one soffice start, converting to plain `pdf`, the file it opens
 * (the last argument) ending in that extension — and the CONTROL: a .key
 * (Keynote, which nothing here opens) is refused with NO start, so the
 * recorder records and the engine still refuses what it does not take.
 *
 * WHAT A PASS DOES NOT MEAN. That this image's LibreOffice lays out each
 * kind as a PDF with one page per slide is a property of the real program:
 * `pnpm worker:office-input-proof` (container.yml) converts a real .ppsx,
 * .potx, .pps and .pot, written by the image's own LibreOffice, and reads
 * each PDF's pages and words.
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

/** The four files the probe sends, one per new extension. */
export const SLIDE_INPUT_PROBE_FILES = [
  "probe.ppsx",
  "probe.potx",
  "probe.pps",
  "probe.pot",
] as const;

/** An Office Open XML package's first bytes: a ZIP local-file header. */
const OOXML_HEAD = new Uint8Array([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0,
]);
/** A legacy PowerPoint file's first bytes: an OLE compound file. */
const OLE_HEAD = new Uint8Array([
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0,
]);

/** How the probe builds its registry: the daemon's own, unless a test swaps it. */
export type SlideInputsProbeRegistryBuilder = typeof createProcessorRegistry;

export interface SlideInputsProbeOptions {
  readonly env?: Record<string, string | undefined>;
  readonly build?: SlideInputsProbeRegistryBuilder;
  readonly soundness?: SoundnessGate;
  readonly manifest?: ArtifactManifestGate;
}

/**
 * True when this image's PowerPoint to PDF delivers a PDF for a .ppsx,
 * .potx, .pps and .pot, each opened by LibreOffice under its own name.
 */
export async function provesPptShowAndTemplateInputs(
  options: SlideInputsProbeOptions = {},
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
    const job = (bytes: Uint8Array, filename: string) =>
      runThroughExecutorOrder({
        tool: "powerpoint-to-pdf",
        input: { bytes, filename, contentType: "application/octet-stream" },
        options: {},
        registry,
        soundness,
        manifest,
      });
    for (const filename of SLIDE_INPUT_PROBE_FILES) {
      const ext = filename.slice(filename.lastIndexOf("."));
      const bytes = ext.endsWith("x") ? OOXML_HEAD : OLE_HEAD;
      const from = recorder.calls.length;
      const ran = await job(bytes, filename);
      if (ran.stage !== "delivered") return false;
      if (recorder.calls.length !== from + 1) return false;
      const args = recorder.calls[from]!;
      if (args[args.indexOf("--convert-to") + 1] !== "pdf") return false;
      if (!args.at(-1)?.endsWith(ext)) return false;
    }
    // CONTROL: a Keynote file is refused before soffice starts.
    const from = recorder.calls.length;
    const keynote = await job(OOXML_HEAD, "probe.key");
    return keynote.stage !== "delivered" && recorder.calls.length === from;
  } catch {
    return false;
  }
}
