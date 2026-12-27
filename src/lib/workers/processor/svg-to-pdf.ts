import type { JobError } from "@/lib/jobs";
import {
  MAX_DRAWINGS,
  parseSvgToPdfOptions,
} from "@/lib/jobs/svg-to-pdf-options";
import {
  runSvgToPdf,
  SVG_TO_PDF_TOOL,
  type SvgToPdfDeps,
  type SvgToPdfRun,
} from "../svg-to-pdf/engine";
import {
  processorFail,
  processorOk,
  type Processor,
  type ProcessorResult,
} from "./types";

function jobError({
  kind,
  message,
}: Extract<SvgToPdfRun, { ok: false }>): JobError {
  switch (kind) {
    case "unsupported":
      return { code: "not_implemented", message, retryable: false };
    case "too_large":
      return { code: "payload_too_large", message, retryable: false };
    // The same files get the same answer every time.
    case "refused":
      return { code: "unprocessable_entity", message, retryable: false };
    case "failed":
      return { code: "internal_error", message, retryable: true };
  }
}

/** One drawing keeps its name; several share one that says what they are. */
export const svgPdfName = (names: readonly string[]): string => {
  const stem =
    names.length === 1 ? names[0]!.replace(/\.svgz?$/i, "").trim() : "";
  return `${stem || "drawings"}.pdf`;
};

/** SVG to PDF (audit catalogue-missing-tools#10, 2026-12-27). */
export function createSvgToPdfProcessor(deps: SvgToPdfDeps): Processor {
  const ready = deps.printer != null;
  return {
    id: "svg-to-pdf",
    tools: [SVG_TO_PDF_TOOL],
    supports: (tool) => tool === SVG_TO_PDF_TOOL,
    capability: () => ({
      id: "svg-to-pdf",
      tools: [SVG_TO_PDF_TOOL],
      ready,
      detail: ready
        ? "SVG to PDF ready: Chromium prints each drawing on a page of its own size, on an auto-deleting secure worker."
        : "SVG to PDF needs the Chromium renderer, which isn't installed on this worker.",
    }),
    async process(input): Promise<ProcessorResult> {
      const { inputs } = input;
      if (
        input.tool !== SVG_TO_PDF_TOOL ||
        inputs.length < 1 ||
        inputs.length > MAX_DRAWINGS
      )
        return processorFail({
          code: "unprocessable_entity",
          message: `SVG to PDF takes 1 to ${MAX_DRAWINGS} SVG files in one job.`,
          retryable: false,
        });
      const parsed = parseSvgToPdfOptions(input.options);
      if (!parsed.ok)
        return processorFail({
          code: parsed.error.body.error.code,
          message: parsed.error.body.error.message,
          retryable: false,
        });
      const run = await runSvgToPdf(
        inputs.map((file) => ({ name: file.filename, bytes: file.bytes })),
        deps,
        parsed.value,
        input.signal,
      );
      if (!run.ok) return processorFail(jobError(run));
      const { drawings, engine, inputBytes, outputBytes, pages } = run.meta;
      return processorOk(
        [
          {
            filename: svgPdfName(inputs.map((file) => file.filename)),
            contentType: "application/pdf",
            bytes: run.output,
          },
        ],
        // Counts for the worker's log: names stay with the visitor's result.
        { engine, inputBytes, outputBytes, pages },
        { drawings: { drawings } },
      );
    },
  };
}
