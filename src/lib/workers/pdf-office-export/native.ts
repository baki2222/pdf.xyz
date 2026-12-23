/**
 * Production PDF→Office export deps.
 *
 * Text comes from the native `pdftotext` extractor (`@/lib/workers/pdf-text/
 * native`), injected only when the binary is genuinely present. They do NOT
 * use `@/lib/pdf/text`, whose pdfjs extractor loads the MAIN build: that one
 * constructs a `DOMMatrix` at import, so on the worker it threw before reading
 * a byte and every pdf-to-word/excel/powerpoint job failed with
 * `internal_error` while the processor still advertised itself as ready.
 *
 * PDF to PowerPoint also gets `scanPages` (`./page-scan`): pdfjs's LEGACY
 * build, which does run under Node, reading each page's pictures, positioned
 * text and drawing — and since 2026-10-17 PDF to Word reads its pictures
 * through the same reader. It is injected under the same presence-only rule — when
 * the legacy build and its canvas resolve here — and bounded by the same
 * timeout pdftotext runs under, and the output ceiling.
 *
 * And `repairPdf`: the worker's own Repair PDF engine — `runRepair` over the
 * native qpdf runner (`../pdf-structure`), not a second implementation — for
 * a PDF the page reader cannot read ahead. Present only where qpdf is; where
 * it is not, the engine refuses such a file instead of rebuilding it.
 */
import { resolveNativePdfTextConfig } from "@/lib/workers/pdf-text/native-config";
import {
  nativePdfOfficeExportDeps,
  type PdfTextSeams,
} from "@/lib/workers/pdf-text/native";
import { runRepair } from "@/lib/workers/pdf-structure/engine";
import {
  nativePdfStructureDeps,
  type QpdfStructureSeams,
} from "@/lib/workers/pdf-structure/native";
import type { PdfOfficeExportDeps } from "./engine";
import type { RunControl } from "../attempt-abort";
import { scanPdfPages } from "./page-scan";
import { PAGE_SCAN_DEADLINE_MS, PDF_TEXT_DEADLINE_MS } from "./scan-deadline";
import { nodePdfjsAvailable } from "./pdfjs-node";

export interface PdfOfficeExportSeams extends PdfTextSeams {
  pdfjsAvailable?: () => boolean;
  /** qpdf's process and PATH probe, for the repair engine. */
  structure?: QpdfStructureSeams;
  /**
   * The page reader, where there is one (defaults to `scanPdfPages`, here).
   * The daemon's stands for the one its child has (`../isolate/deps`).
   */
  scanPages?: PdfOfficeExportDeps["scanPages"];
}

export function pdfOfficeExportDeps(
  env: Record<string, string | undefined> = process.env,
  seams: PdfOfficeExportSeams = {},
): PdfOfficeExportDeps {
  // Review of pdf-to-powerpoint#2 (2026-11-29): the page states the sum
  // of both deadlines as an upper bound, so an override may lower them but
  // never raise them past the stated figures (`./scan-deadline`).
  const textTimeout = Math.min(
    resolveNativePdfTextConfig(env).timeoutMs,
    PDF_TEXT_DEADLINE_MS,
  );
  const base = nativePdfOfficeExportDeps(
    { ...env, PDFXYZ_PDF_TEXT_TIMEOUT_MS: String(textTimeout) },
    seams,
  );
  const scanTimeoutMs = Math.min(
    resolveNativePdfTextConfig(env).timeoutMs,
    PAGE_SCAN_DEADLINE_MS,
  );
  const available = (seams.pdfjsAvailable ?? (() => nodePdfjsAvailable()))();
  const structure = nativePdfStructureDeps(env, seams.structure);
  return {
    ...base,
    ...(available ? { scanPages: seams.scanPages ?? scanPdfPages } : {}),
    ...(structure.qpdf
      ? {
          repairPdf: async (bytes: Uint8Array, control?: RunControl) => {
            const run = await runRepair(bytes, structure, control?.signal);
            return run.ok ? run.output : null;
          },
        }
      : {}),
    limits: { ...base.limits, scanTimeoutMs },
  };
}
