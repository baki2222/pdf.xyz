import type { Job } from "@/lib/jobs/types";
import {
  svgToPdfOptionsBag,
  type SvgToPdfOptions,
} from "@/lib/jobs/svg-to-pdf-options";
import { declaredContentTypeFor } from "@/lib/jobs/mime-by-format";
import { withToolOutcome } from "@/lib/telemetry/tool-outcome";
import { loadJobRun } from "./job-run-lazy";
import {
  canRunPdfSecurity,
  finishSecurityJob,
  type FetchLike,
  type PdfSecurityWorkerOptions,
  type PdfSecurityWorkerResult,
} from "./pdf-security-client";
import type { WorkerStatus } from "./status";

/**
 * SVG to PDF's job from the browser: every drawing uploaded in its turn, then
 * ONE job for all of them, in the order they were given, and the shared wait
 * and download. `runSecurityJob` sends one file, so the first half is here.
 */
const TOOL = "svg-to-pdf";

export type SvgToPdfWorkerResult = PdfSecurityWorkerResult;

export interface SvgToPdfWorkerInput {
  files: readonly File[];
  options: SvgToPdfOptions;
}

const defaultFetch: FetchLike = (input, init) =>
  fetch(input, init as RequestInit);

export function runWorkerSvgToPdf(
  input: SvgToPdfWorkerInput,
  opts: PdfSecurityWorkerOptions = {},
): Promise<SvgToPdfWorkerResult> {
  return withToolOutcome(TOOL, () => steps(input, opts));
}

async function steps(
  { files, options }: SvgToPdfWorkerInput,
  opts: PdfSecurityWorkerOptions,
): Promise<SvgToPdfWorkerResult> {
  const fetchImpl = opts.fetchImpl ?? defaultFetch;
  const { signal } = opts;
  const {
    uploadToWorkerSlot,
    workerFileCeilingBytes,
    describeByteCeiling,
    readWorkerError,
  } = await loadJobRun();
  const ceiling = workerFileCeilingBytes(TOOL);
  const large = files.find((file) => file.size > ceiling);
  if (large)
    return {
      ok: false,
      code: "payload_too_large",
      message: `${large.name} is larger than ${describeByteCeiling(ceiling)}, the most this tool accepts per file. Nothing was uploaded.`,
    };
  const inputs: string[] = [];
  for (const file of files) {
    const uploaded = await uploadToWorkerSlot({
      tool: TOOL,
      filename: file.name,
      contentType: declaredContentTypeFor(file.name) ?? "image/svg+xml",
      bytes: new Uint8Array(await file.arrayBuffer()),
      fetchImpl,
      ...(signal ? { signal } : {}),
      // One upload stage, however many files.
      onUploading: () => inputs.length === 0 && opts.onPhase?.("uploading"),
    });
    if (!uploaded.ok) return uploaded;
    inputs.push(uploaded.slot.fileId);
  }
  opts.onPhase?.("uploaded");

  const body = new TextEncoder().encode(
    JSON.stringify({
      tool: TOOL,
      inputs,
      inputNames: files.map((file) => file.name),
      options: svgToPdfOptionsBag(options),
    }),
  );
  const created = await fetchImpl("/api/jobs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body.buffer as ArrayBuffer,
    signal,
  });
  if (!created.ok)
    return readWorkerError(created, "The server could not create the job.");
  const job = (await created.json()) as Job;
  opts.onJobCreated?.(job.jobId);
  return finishSecurityJob(TOOL, job, opts);
}

/** A worker is running, and that image proved that it prints drawings. */
export const canRunSvgToPdf = (
  status: WorkerStatus | null | undefined,
): boolean =>
  !!status &&
  !status.localDevOnly &&
  canRunPdfSecurity(status) &&
  status.svgToPdf === true;
