import type { SvgLetters } from "@/lib/jobs/pdf-to-svg-options";
import {
  canRunPdfSecurity,
  runSecurityJob,
  type PdfSecurityWorkerOptions,
  type PdfSecurityWorkerResult,
} from "./pdf-security-client";
import type { WorkerStatus } from "./status";

/**
 * PDF to SVG's job from the browser, on the shared job lifecycle in
 * `./pdf-security-client`: upload, create the job, wait, download.
 */
export type PdfToSvgWorkerResult = PdfSecurityWorkerResult;

export interface PdfToSvgWorkerInput {
  filename: string;
  bytes: Uint8Array;
  letters: SvgLetters;
  /** As typed; empty for every page. */
  pages: string;
  /** The password of a PDF that needs one to open; sent only when typed. */
  password?: string;
}

export function runWorkerPdfToSvg(
  { filename, bytes, letters, pages, password }: PdfToSvgWorkerInput,
  options: PdfSecurityWorkerOptions = {},
): Promise<PdfToSvgWorkerResult> {
  return runSecurityJob(
    "pdf-to-svg",
    filename,
    bytes,
    {
      letters,
      ...(pages.trim() ? { pages: pages.trim() } : {}),
      ...(password ? { password } : {}),
    },
    options,
  );
}

/** A worker is running, and that image proved that it makes SVGs. */
export const canRunPdfToSvg = (
  status: WorkerStatus | null | undefined,
): boolean =>
  !!status &&
  !status.localDevOnly &&
  canRunPdfSecurity(status) &&
  status.pdfToSvg === true;
