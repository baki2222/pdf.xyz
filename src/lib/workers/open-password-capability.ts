/**
 * The start-up proof, published on the heartbeat as `pdfOpenPassword`, that
 * THIS image's PDF to Word, PDF to Excel, PDF to PowerPoint, Extract Tables
 * and (since 2026-12-27) PDF to SVG open a locked PDF with the password the job carries (audit wave 2:
 * pdf-to-word#8, pdf-to-powerpoint#7, extract-tables#6, 2026-12-23).
 *
 * WHY A PROOF AND NOT A FLAG. The worker image ships separately from the web
 * tier (CLAUDE.md rule 5), and an image built before the option IGNORES
 * `password` on these tools (their parsers are lenient to unknown keys)
 * and refuses the file as locked. An image built before this module publishes
 * no key, which the reader parses as `false`.
 *
 * WHAT IT RUNS. Jobs of all of them through the executor's order
 * (`./capability-chain`) on the registry the daemon builds, with the image's
 * OWN qpdf runner (`createNativeQpdfRunner`). The input is a real encrypted
 * PDF built in code. The qpdf PROCESS is a stand-in over an in-memory disk,
 * and so are the poppler readers and the page reader, so a start-up probe
 * launches nothing: like the real ones, the readers refuse a file that still
 * carries /Encrypt.
 *
 * PASS requires, for EVERY one of the tools:
 *   (1) the right password: delivered; every reader saw a file with NO
 *       /Encrypt; the password is on no command line (only as
 *       `--password=` in the at-file qpdf reads);
 *   (2) a wrong password: `pdf_wrong_password`, not retryable, no reader
 *       started;
 *   (3) CONTROL, no password: `pdf_password_protected`, and qpdf not started;
 *   and qpdf is present on this host (presence only, nothing executed).
 *
 * WHAT A PASS DOES NOT MEAN. That the real qpdf decrypts an AES-256 file and
 * the real poppler and page reader then read its words is proven in the image
 * by `pnpm worker:open-password-proof`.
 */
import { OFFICE_EXPORT_ERROR_CODES } from "@/lib/jobs/office-export-results";
import {
  PDF_OPEN_PASSWORD_TOOLS,
  PDF_WRONG_PASSWORD_CODE,
} from "@/lib/jobs/pdf-open-password";
import { PDF_NEEDS_PASSWORD_MESSAGE } from "@/lib/pdf/encryption";
import {
  resolveWorkerArtifactManifest,
  type ArtifactManifestGate,
} from "./artifacts";
import { runThroughExecutorOrder } from "./capability-chain";
import { PROBE_P, restrictedProbePdf } from "./ocr-owner-capability";
import type { ScannedTextLine } from "./pdf-office-export/page-scan";
import {
  createNativeQpdfRunner,
  probeQpdf,
  type QpdfExec,
  type QpdfFs,
} from "./pdf-security/native";
import { resolveNativePdfSecurityConfig } from "./pdf-security/native-config";
import { hasEncryptEntry, PdfTextOpenError } from "./pdf-text/errors";
import { PDF_TO_SVG_ENGINE, type PdfToSvgRun } from "./pdf-to-svg/engine";
import { createProcessorRegistry } from "./processor";
import { resolveWorkerSoundness, type SoundnessGate } from "./soundness";

/** The probe file's open password: a test value, never a person's. */
export const PROBE_OPEN_PASSWORD = "pdfxyz-probe-open";

const LINE = "Opened with its password";

/** The opened copy the stand-in qpdf writes. */
const PLAIN = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

interface QpdfCall {
  readonly args: readonly string[];
  readonly lines: readonly string[];
}

/** qpdf's process and disk, played, with its documented exit statuses. */
function qpdfStandIn() {
  const files = new Map<string, Uint8Array>();
  const calls: QpdfCall[] = [];
  let n = 0;
  const fs: QpdfFs = {
    mkdtemp: async (prefix) => `${prefix}probe-${(n += 1)}`,
    writeFile: async (file, data) => {
      files.set(file, Uint8Array.from(data));
    },
    readFile: async (file) => {
      const bytes = files.get(file);
      if (!bytes) throw new Error("no such file");
      return bytes;
    },
    rm: async (dir) => {
      for (const key of [...files.keys()])
        if (key.startsWith(dir)) files.delete(key);
    },
  };
  const exec: QpdfExec = async (_command, args) => {
    const at = args.length === 1 && args[0]!.startsWith("@");
    const lines = at
      ? new TextDecoder().decode(files.get(args[0]!.slice(1))).split("\n")
      : [...args];
    calls.push({ args: [...args], lines });
    const done = (code: number) => ({ code, timedOut: false });
    const right = lines[0] === `--password=${PROBE_OPEN_PASSWORD}`;
    if (lines.includes("--decrypt")) {
      if (!right) return done(2);
      files.set(lines.at(-1)!, PLAIN);
      return done(0);
    }
    const encrypted = hasEncryptEntry(
      files.get(lines.at(-1)!) ?? new Uint8Array(),
    );
    if (lines.includes("--show-npages")) return done(encrypted ? 2 : 0);
    if (!encrypted) return done(2);
    if (lines.includes("--is-encrypted")) return done(0);
    // --requires-password: 0 needs one, 3 the one given (if any) opens it.
    return done(right ? 3 : 0);
  };
  return { fs, exec, calls };
}

/** The readers, played: they refuse what is still encrypted, as poppler does. */
export function readerStandIns() {
  const sawEncrypted: boolean[] = [];
  const open = (bytes: Uint8Array) => {
    const encrypted = hasEncryptEntry(bytes);
    sawEncrypted.push(encrypted);
    if (encrypted) throw new PdfTextOpenError("needs-password");
  };
  const line: ScannedTextLine = {
    kind: "text",
    x: 72,
    y: 72,
    width: 200,
    height: 20,
    rotation: 0,
    flipH: false,
    flipV: false,
    baseline: 15,
    runs: [
      {
        text: LINE,
        family: "Helvetica",
        fontClass: "sans",
        bold: false,
        italic: false,
        size: 18,
        color: "000000",
        alpha: 1,
        invisible: false,
        spacing: 0,
      },
    ],
  };
  const cell = (text: string, x: number, y: number) => ({
    text,
    x,
    y,
    width: 30,
    height: 10,
  });
  return {
    sawEncrypted,
    pdfOfficeExport: {
      extract: async (bytes: Uint8Array) => {
        open(bytes);
        return {
          pageCount: 1,
          pages: [{ pageNumber: 1, text: LINE, characterCount: LINE.length }],
          text: LINE,
          characterCount: LINE.length,
          hasText: true,
        };
      },
      extractFlow: async (bytes: Uint8Array) => {
        open(bytes);
        return {
          pageCount: 1,
          pages: [{ pageNumber: 1, paragraphs: [[LINE]] }],
        };
      },
      scanPages: async (bytes: Uint8Array) => {
        open(bytes);
        return {
          pageCount: 1,
          pages: [
            {
              pageNumber: 1,
              width: 612,
              height: 792,
              items: [line],
              picturesTooLarge: 0,
              picturesUndecoded: 0,
              picturesUnverified: false,
              flattened: false,
            },
          ],
          undecodedImages: 0,
          tooLargeImages: 0,
        };
      },
    },
    pdfToSvg: {
      open: async () => {
        throw new Error("the pages are drawn by the stand-in below");
      },
      isolated: async (bytes: Uint8Array): Promise<PdfToSvgRun> => {
        try {
          open(bytes);
        } catch {
          return {
            ok: false,
            kind: "password_protected",
            message: PDF_NEEDS_PASSWORD_MESSAGE,
          };
        }
        const output = new TextEncoder().encode(
          '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        );
        return {
          ok: true,
          output,
          filenameExt: "svg",
          contentType: "image/svg+xml",
          meta: {
            engine: PDF_TO_SVG_ENGINE,
            pageCount: 1,
            made: 1,
            inputBytes: bytes.length,
            outputBytes: output.length,
          },
          findings: {
            pageCount: 1,
            letters: "shapes",
            made: [1],
            pictureOnly: [],
            leftOut: { tooLarge: [], unreadable: [], notReached: [] },
          },
        };
      },
    },
    tableExtract: {
      extractLayout: async (bytes: Uint8Array) => {
        open(bytes);
        return {
          pageCount: 1,
          pages: [
            {
              pageNumber: 1,
              width: 400,
              height: 300,
              items: [
                cell("Item", 50, 100),
                cell("Qty", 200, 100),
                cell("Ink", 50, 80),
                cell("4", 200, 80),
              ],
            },
          ],
        };
      },
    },
  };
}

export interface OpenPasswordProbeOptions {
  readonly env?: Record<string, string | undefined>;
  /** How the probe builds its registry: the daemon's own, unless a test swaps it. */
  readonly build?: typeof createProcessorRegistry;
  readonly soundness?: SoundnessGate;
  readonly manifest?: ArtifactManifestGate;
  /** Is qpdf on this host? Presence only. */
  readonly qpdfPresent?: () => boolean;
}

/** True when this image's conversions open a locked PDF with its password. */
export async function provesPdfOpenPassword(
  options: OpenPasswordProbeOptions = {},
): Promise<boolean> {
  try {
    const env = options.env ?? process.env;
    if (!(options.qpdfPresent ?? (() => probeQpdf(env)))()) return false;
    const locked = restrictedProbePdf(PROBE_P, PROBE_OPEN_PASSWORD);
    const soundness = options.soundness ?? resolveWorkerSoundness(env);
    const manifest = options.manifest ?? resolveWorkerArtifactManifest(env);
    const run = async (tool: string, password?: string) => {
      const qpdf = qpdfStandIn();
      const readers = readerStandIns();
      const registry = (options.build ?? createProcessorRegistry)({
        pdfSecurity: {
          qpdf: createNativeQpdfRunner(resolveNativePdfSecurityConfig(env), {
            exec: qpdf.exec,
            fs: qpdf.fs,
            resolveOnPath: () => true,
            fileExists: () => true,
          }),
        },
        pdfOfficeExport: readers.pdfOfficeExport,
        tableExtract: readers.tableExtract,
        pdfToSvg: readers.pdfToSvg,
      });
      const outcome = await runThroughExecutorOrder({
        tool,
        input: {
          bytes: locked,
          filename: "probe.pdf",
          contentType: "application/pdf",
        },
        options: password === undefined ? {} : { password },
        registry,
        soundness,
        manifest,
      });
      const error = outcome.stage === "failed" ? outcome.result.error : null;
      return { outcome, error, qpdf: qpdf.calls, saw: readers.sawEncrypted };
    };

    for (const tool of PDF_OPEN_PASSWORD_TOOLS) {
      // (1) The right password.
      const good = await run(tool, PROBE_OPEN_PASSWORD);
      if (good.outcome.stage !== "delivered") return false;
      if (good.saw.length === 0 || good.saw.includes(true)) return false;
      const carried = good.qpdf.filter((c) =>
        c.lines.includes(`--password=${PROBE_OPEN_PASSWORD}`),
      );
      if (carried.length === 0) return false;
      if (
        good.qpdf.some((c) =>
          c.args.some((a) => a.includes(PROBE_OPEN_PASSWORD)),
        )
      )
        return false;
      // (2) A wrong one: its own final answer, before any reader.
      const wrong = await run(tool, `${PROBE_OPEN_PASSWORD}-not-it`);
      if (wrong.error?.code !== PDF_WRONG_PASSWORD_CODE) return false;
      if (wrong.error.retryable || wrong.saw.length !== 0) return false;
      // (3) Control: none, the refusal it always was.
      const none = await run(tool);
      if (none.error?.code !== OFFICE_EXPORT_ERROR_CODES.passwordProtected)
        return false;
      if (none.qpdf.length !== 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}
