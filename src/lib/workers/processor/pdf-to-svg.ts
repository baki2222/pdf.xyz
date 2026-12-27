import type { JobError } from "@/lib/jobs";
import { OFFICE_EXPORT_ERROR_CODES } from "@/lib/jobs/office-export-results";
import {
  parsePdfToSvgOptions,
  PDF_TO_SVG_TOOL,
} from "@/lib/jobs/pdf-to-svg-options";
import { svgPageFileName, svgStem, svgZipName } from "@/lib/pdf/svg-file-names";
import {
  runPdfToSvg,
  type PdfToSvgDeps,
  type PdfToSvgFailure,
} from "../pdf-to-svg/engine";
import type { PdfSecurityDeps } from "../pdf-security/engine";
import { openWithTypedPassword } from "./open-password";
import {
  processorFail,
  processorOk,
  type Processor,
  type ProcessorResult,
} from "./types";

function jobError({ kind, message }: PdfToSvgFailure): JobError {
  switch (kind) {
    case "unsupported":
      return {
        code: "not_implemented",
        message: `${message} See docs/WORKER_ARCHITECTURE.md.`,
        retryable: false,
      };
    case "too_large":
      return { code: "payload_too_large", message, retryable: false };
    case "password_protected":
      return {
        code: OFFICE_EXPORT_ERROR_CODES.passwordProtected,
        message,
        retryable: false,
      };
    case "unreadable":
      return {
        code: OFFICE_EXPORT_ERROR_CODES.unreadable,
        message,
        retryable: false,
      };
    // The same file and the same pages give the same answer.
    case "bad_pages":
    case "no_page":
    case "timeout":
    case "out_of_memory":
      return { code: "unprocessable_entity", message, retryable: false };
    case "failed":
      return { code: "internal_error", message, retryable: true };
  }
}

export interface PdfToSvgChain {
  /** qpdf, for a locked PDF and its typed password (`./open-password`). */
  security?: PdfSecurityDeps;
}

/** PDF to SVG (audit catalogue-missing-tools#4, 2026-12-27). */
export function createPdfToSvgProcessor(
  deps: PdfToSvgDeps,
  chain: PdfToSvgChain = {},
): Processor {
  const ready = deps.open != null;
  return {
    id: "pdf-to-svg",
    tools: [PDF_TO_SVG_TOOL],
    supports: (tool) => tool === PDF_TO_SVG_TOOL,
    capability: () => ({
      id: "pdf-to-svg",
      tools: [PDF_TO_SVG_TOOL],
      ready,
      detail: ready
        ? "PDF to SVG ready: MuPDF draws each chosen page and every SVG is written anew from an allowlist, on an auto-deleting secure worker."
        : "PDF to SVG needs MuPDF's mutool, which isn't available on this worker.",
    }),
    async process(input): Promise<ProcessorResult> {
      if (input.tool !== PDF_TO_SVG_TOOL)
        return processorFail({
          code: "not_implemented",
          message: "This processor only handles PDF to SVG.",
          retryable: false,
        });
      const file = input.inputs[0];
      if (input.inputs.length !== 1 || !file)
        return processorFail({
          code: "unprocessable_entity",
          message: "PDF to SVG accepts exactly one PDF input.",
          retryable: false,
        });
      const parsed = parsePdfToSvgOptions(input.options);
      if (!parsed.ok)
        return processorFail({
          code: parsed.error.body.error.code,
          message: parsed.error.body.error.message,
          retryable: false,
        });
      const opened = await openWithTypedPassword(
        input,
        file.bytes,
        chain.security,
      );
      if (!opened.ok) return opened.result;
      const stem = svgStem(file.filename);
      // In a process of its own on the daemon (`../isolate/deps`).
      const run = await (deps.isolated ?? runPdfToSvg)(
        opened.bytes,
        deps,
        input.signal,
        { ...parsed.value, stem },
      );
      if (!run.ok) return processorFail(jobError(run));
      const { made, pageCount } = run.findings;
      return processorOk(
        [
          {
            filename:
              run.filenameExt === "zip"
                ? svgZipName(stem)
                : svgPageFileName(stem, made[0]!, pageCount),
            contentType: run.contentType,
            bytes: run.output,
          },
        ],
        { ...run.meta },
        { svg: run.findings },
      );
    },
  };
}
