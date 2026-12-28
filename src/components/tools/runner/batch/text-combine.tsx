"use client";

/**
 * Text to PDF's "One combined PDF" (audit wave 2, text-to-pdf#4): the text
 * files of a batch become ONE PDF, in the order listed, each starting on a
 * new page and laid out as it would be alone (`textsToPdf`). Until this,
 * the batch made one PDF per file and sent the reader on to Merge PDF.
 *
 * Read as the editor reads a picked file: the bytes half of the gate first
 * (`headLooksBinary`), then `decodeTextFile` with form feeds kept. Nothing
 * is uploaded.
 */
import { useMemo, type ReactNode } from "react";
import { Download, FileText, Info } from "lucide-react";
import type { BatchRejection } from "@/lib/batch/limits";
import { downloadBytes } from "@/lib/pdf/browser";
import { PdfEngineError } from "@/lib/pdf/engine";
import {
  isBlankText,
  textPdfOutputName,
  textsToPdf,
} from "@/lib/pdf/text-to-pdf";
import type { TextPageOptions } from "@/lib/pdf/text-page-options";
import { decodeTextFile, describeDecoding } from "@/lib/text/decode-text-file";
import { headLooksBinary } from "@/lib/text/plain-text-gate";
import { formatBytes } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { NAME_WRAP } from "@/components/ui/name-wrap";
import {
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  outputFile,
  useAsyncRun,
} from "../runner-kit";
import { RunBar } from "../run-bar";

/** The combined file's name: "combined-text-pdf.pdf". */
export const COMBINED_TEXT_NAME = textPdfOutputName("combined-text.txt");

interface Combined {
  bytes: Uint8Array;
  notes: string[];
  /** How many files went in: blank ones are left out. */
  combined: number;
}

const files_ = (n: number) => `${n} text file${n === 1 ? "" : "s"}`;

export function TextCombine({
  files,
  rejected,
  page,
  settings,
  onReset,
}: {
  /** The files the batch took, in the order the PDF follows. */
  files: readonly File[];
  rejected: readonly BatchRejection<File>[];
  page: TextPageOptions;
  settings: ReactNode;
  onReset: () => void;
}) {
  const { busy, error, result, run, reset } = useAsyncRun<Combined>();
  const totalBytes = useMemo(
    () => files.reduce((sum, f) => sum + f.size, 0),
    [files],
  );

  const onRun = () =>
    run(async () => {
      const sections = [];
      const notes: string[] = [];
      let binary = 0;
      for (const file of files) {
        const name = file.name || "text.txt";
        // A blank file, or one named as text that holds other data, is left
        // out with a note: this view has no remove control, so a refusal
        // asking the reader to choose another file was a dead end (review
        // and verify of lane w4).
        if (await headLooksBinary(file)) {
          binary += 1;
          notes.push(`"${name}" was left out: it holds data that isn't text.`);
          continue;
        }
        const decoded = await decodeTextFile(file, { keepFormFeeds: true });
        if (isBlankText(decoded.text)) {
          notes.push(`"${name}" was left out because it is empty.`);
          continue;
        }
        const note = describeDecoding(decoded);
        if (note) notes.push(`${name}: ${note}`);
        sections.push({
          text: decoded.text,
          title: name.replace(/\.[^/.]+$/, ""),
        });
      }
      if (sections.length === 0)
        throw new PdfEngineError(
          binary === 0
            ? "Every file is empty, so there is nothing to put in the PDF. Choose files with some text."
            : "None of these files holds text to put in the PDF. Choose text files, such as .txt, .log, .csv or .md.",
        );
      const bytes = await textsToPdf(sections, {
        ...page,
        title: "Combined text",
        onNote: (note) => notes.push(note),
      });
      return { bytes, notes, combined: sections.length };
    });

  if (result) {
    return (
      <ResultPanel
        title="PDF created"
        summary={`${formatBytes(result.bytes.byteLength)} · ${files_(result.combined)} combined, each starting on a new page`}
        onReset={onReset}
        output={outputFile(result.bytes, COMBINED_TEXT_NAME)}
        onAdjust={reset}
      >
        <button
          type="button"
          onClick={() => downloadBytes(result.bytes, COMBINED_TEXT_NAME)}
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download PDF
        </button>
        {result.notes.map((note) => (
          <p key={note} className="text-muted text-xs leading-relaxed">
            {note}
          </p>
        ))}
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="bg-panel border-line rounded-panel flex items-start gap-2.5 border p-4">
        <Info className="text-accent mt-0.5 size-4 shrink-0" aria-hidden />
        <p className="text-muted text-sm leading-relaxed">
          <span className="text-fg">One combined PDF</span>: the files below go
          into one PDF in this order, each starting on a new page with its own
          name as the heading, in your browser — nothing is uploaded.
        </p>
      </div>
      {rejected.length > 0 && (
        <ErrorNote
          message={`Left out: ${rejected.map((r) => `${r.file.name} (${r.reason})`).join("; ")}`}
        />
      )}
      <RunnerSection
        title="Files, in order"
        aside={
          <span className="text-muted text-xs">
            {files_(files.length)} · {formatBytes(totalBytes)}
          </span>
        }
      >
        <ol className="text-muted flex flex-col gap-1 text-sm">
          {files.map((file, i) => (
            <li key={`${file.name}-${file.size}-${i}`} className={NAME_WRAP}>
              {`${i + 1}. `}
              <span className="text-fg">{file.name}</span> ·{" "}
              {formatBytes(file.size)}
            </li>
          ))}
        </ol>
      </RunnerSection>
      {settings}
      {error && <ErrorNote message={error} />}
      <RunBar>
        <div className="flex justify-end">
          <RunButton
            onClick={onRun}
            busy={busy}
            disabled={files.length === 0}
            busyLabel="Creating PDF…"
          >
            <FileText className="size-4" aria-hidden />
            Combine into one PDF
          </RunButton>
        </div>
      </RunBar>
    </div>
  );
}
