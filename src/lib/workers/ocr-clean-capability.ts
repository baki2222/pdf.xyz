/**
 * The start-up proof, published on the heartbeat as `ocrClean`, that THIS
 * image reads a cleaned copy of each page when a job asks for "Clean up noisy
 * scans" (audit ocr-pdf#7, 2026-12-23).
 *
 * WHY A PROOF AND NOT A FLAG. The worker image ships separately from the web
 * tier, and an image built before the option drops the key: it would read the
 * scan as it is, complete, and say nothing. An image built before this module
 * publishes no key, which the reader parses as `false`.
 *
 * WHAT IT RUNS. For OCR PDF and for each conversion that can run OCR first, a
 * job through the executor's order (`./capability-chain`) on the registry the
 * daemon builds, with the image's own OCR runner. OCRmyPDF is a recording
 * stand-in, so a start-up probe launches no engine and touches no disk.
 *
 * PASS requires ALL of, for every one of those tools:
 *   (1) with the choice on, OCRmyPDF is started with `--clean`;
 *   (2) CONTROL, with it off, it is started without;
 *   (3) never with `--clean-final`, which would change the page the person
 *       downloads (`src/lib/jobs/ocr-clean.ts`);
 *   and `unpaper`, the program `--clean` runs, is on this host (presence
 *   only, nothing executed).
 *
 * WHAT A PASS DOES NOT MEAN. That unpaper removes anything: the image proves
 * it on a noisy page in `pnpm worker:ocr-clean-proof`.
 */
import path from "node:path";
import { OFFICE_OCR_TOOLS } from "@/lib/jobs/office-export-ocr";
import { runThroughExecutorOrder } from "./capability-chain";
import {
  createNativeOcrRunner,
  resolveOnPath,
  type NativeOcrFs,
} from "./ocr-native";
import { resolveNativeOcrConfig } from "./ocr-native-config";
import { readerStandIns } from "./open-password-capability";
import { createProcessorRegistry } from "./processor";

/** The Debian package's program: what OCRmyPDF starts for `--clean`. */
export const UNPAPER_BINARY = "unpaper";

/**
 * The tools asked. Translate PDF, the one other tool that can run OCR first,
 * goes through the same step (`processor/ocr-first.ts`) but needs an AI
 * provider to be started, so its own proof (`translateOcr`) covers the step
 * and this one covers what the step hands on.
 */
export const OCR_CLEAN_TOOLS = [
  "ocr-pdf",
  ...OFFICE_OCR_TOOLS,
  "extract-tables",
] as const;

const PLAIN = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

/** OCRmyPDF, played over one in-memory disk: its argv is what is kept. */
function ocrStandIn() {
  const files = new Map<string, Uint8Array>();
  const argv: string[][] = [];
  const fs: NativeOcrFs = {
    mkdtemp: async (prefix) => `${prefix}probe`,
    writeFile: async (file, data) => {
      files.set(file, Uint8Array.from(data));
    },
    readFile: async (file) => {
      const bytes = files.get(file);
      if (!bytes) throw new Error("no such file");
      return bytes;
    },
    rm: async () => files.clear(),
  };
  const exec = async (_command: string, args: readonly string[]) => {
    argv.push([...args]);
    const output = args.find((a) => path.basename(a) === "output.pdf");
    if (output) files.set(output, PLAIN);
    return { stdout: "", stderr: "" };
  };
  return { fs, exec, argv };
}

export interface OcrCleanProbeOptions {
  readonly env?: Record<string, string | undefined>;
  /** How the probe builds its registry: the daemon's own, unless a test swaps it. */
  readonly build?: typeof createProcessorRegistry;
  /** Is unpaper on this host? Presence only. */
  readonly unpaperPresent?: () => boolean;
}

/** True when this image's OCR cleans a copy of the page when asked, and only then. */
export async function provesOcrClean(
  options: OcrCleanProbeOptions = {},
): Promise<boolean> {
  try {
    const env = options.env ?? process.env;
    if (!(options.unpaperPresent ?? (() => resolveOnPath(UNPAPER_BINARY)))())
      return false;
    const argvOf = async (
      tool: string,
      clean: boolean,
    ): Promise<string[] | null> => {
      const engine = ocrStandIn();
      const readers = readerStandIns();
      const registry = (options.build ?? createProcessorRegistry)({
        ocr: {
          engines: { ocrmypdf: true, tesseract: false },
          runner: createNativeOcrRunner(
            { ...resolveNativeOcrConfig(env), enabled: true },
            {
              exec: engine.exec,
              fs: engine.fs,
              resolveOnPath: () => true,
              fileExists: () => true,
              countPages: async () => 1,
            },
          ),
        },
        pdfOfficeExport: readers.pdfOfficeExport,
        tableExtract: readers.tableExtract,
      });
      await runThroughExecutorOrder({
        tool,
        input: {
          bytes: PLAIN,
          filename: "probe.pdf",
          contentType: "application/pdf",
        },
        options: {
          languages: ["eng"],
          ...(tool === "ocr-pdf" ? {} : { ocr: true }),
          ...(clean ? { cleanScan: true } : {}),
        },
        registry,
        env,
      });
      // One start per job: what became of the file afterwards is not asked.
      return engine.argv.length === 1 ? engine.argv[0]! : null;
    };
    for (const tool of OCR_CLEAN_TOOLS) {
      const on = await argvOf(tool, true);
      const off = await argvOf(tool, false);
      if (!on || !off) return false;
      if (!on.includes("--clean") || off.includes("--clean")) return false;
      if ([...on, ...off].includes("--clean-final")) return false;
    }
    return true;
  } catch {
    return false;
  }
}
