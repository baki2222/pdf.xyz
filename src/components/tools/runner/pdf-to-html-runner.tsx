"use client";

import { useState } from "react";
import { Download, FileCode2 } from "lucide-react";
import { downloadBlob } from "@/lib/pdf/browser";
import type { PdfToHtmlResult } from "@/lib/pdf/pdf-to-html";
import {
  htmlOutputName,
  PAGE_MARKS_HINT,
  PICTURES_HINT,
  REPEATED_PARTS_HINT,
  reflowSummary,
} from "@/lib/pdf/reflow-options";
import { buttonVariants } from "@/components/ui/button";
import {
  NO_OUTPUT,
  outputFile,
  ResultPanel,
  RunnerSection,
} from "./runner-kit";
import { FormAnswersNote } from "./form-answers-note";
import { NoSelectableTextNote } from "./no-text-note";
import { ReflowNotes, ReflowRunRow, useReflowRun } from "./reflow-parts";
import { FileHeader, SinglePdfRunner } from "./single-pdf-runner";
import type { LoadedPdf } from "./use-single-pdf";

/**
 * The file as the frame on this page shows it. A web link opens in a new
 * tab, since a site inside the frame would be blocked, and a link to a place
 * names the frame's own address: a bare "#place" there means this page's.
 * Neither pattern can be the document's text, where < and " are escaped.
 */
const framed = (html: string) =>
  html
    .replaceAll('<a href="#', '<a href="about:srcdoc#')
    .replaceAll(
      ' rel="noopener noreferrer">',
      ' rel="noopener noreferrer" target="_blank">',
    );

/** PDF to HTML (audit catalogue-missing-tools#4, search-demand#9). */
export function PdfToHtmlRunner() {
  return (
    <SinglePdfRunner
      hint="One PDF · its text and pictures become one web page, made in your browser"
      handoffSlug="pdf-to-html"
      toolName="PDF to HTML"
      writesPdf={false}
      reader="pdfjs"
    >
      {(pdf, reset) => <HtmlEditor pdf={pdf} onStartOver={reset} />}
    </SinglePdfRunner>
  );
}

function HtmlEditor({
  pdf,
  onStartOver,
}: {
  pdf: LoadedPdf;
  onStartOver: () => void;
}) {
  const run = useReflowRun<PdfToHtmlResult>();
  const { busy, result } = run;
  const [pictures, setPictures] = useState(true);
  const [pageMarks, setPageMarks] = useState(false);
  const [removeRepeatedLines, setRemoveRepeatedLines] = useState(true);

  const onRun = () =>
    run.start(async (control) => {
      const { pdfToHtml } = await import("@/lib/pdf/pdf-to-html");
      return pdfToHtml(pdf.bytes, {
        sourceName: pdf.file.name,
        pictures,
        pageMarks,
        removeRepeatedLines,
        ...control,
      });
    });

  if (result) {
    const { file } = result;
    const name = htmlOutputName(pdf.file.name);
    return (
      <ResultPanel
        title={file ? "HTML file ready" : "No selectable text found"}
        summary={
          file
            ? reflowSummary(result)
            : "This PDF needs OCR before it can become a web page."
        }
        onReset={onStartOver}
        tone={file ? "ok" : "warn"}
        output={
          file
            ? outputFile(file, name)
            : NO_OUTPUT("no selectable text, so no HTML was written")
        }
        onAdjust={run.reset}
      >
        {file ? (
          <div className="flex w-full flex-col gap-4">
            <ReflowNotes result={result} />
            <div>
              <button
                type="button"
                onClick={() => downloadBlob(file, name)}
                className={buttonVariants({ variant: "primary", size: "lg" })}
              >
                <Download className="size-4" aria-hidden />
                Download HTML
              </button>
            </div>
            {result.preview ? (
              // Sandboxed with no scripts and no origin: nothing in it can
              // reach this page.
              <iframe
                title="Preview of the HTML file"
                sandbox="allow-popups allow-popups-to-escape-sandbox"
                srcDoc={framed(result.preview)}
                className="border-line bg-canvas rounded-panel h-[60vh] w-full border"
              />
            ) : (
              <p className="text-muted text-sm">
                The file is too large to show here. Download it to read it.
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <FormAnswersNote
              count={result.losses.formAnswers}
              madeFile={false}
            />
            <NoSelectableTextNote />
          </div>
        )}
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />
      <RunnerSection title="Options">
        <p className="text-muted text-sm leading-relaxed">
          You get the text in reading order, not a copy of how the pages look.
        </p>
        <label className="text-muted flex min-h-11 items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={pictures}
            // A guard, not `disabled`: a disabled input drops the focus.
            onChange={(event) => {
              if (!busy) setPictures(event.target.checked);
            }}
            aria-disabled={busy || undefined}
            className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4"
          />
          <span className="flex flex-col gap-0.5">
            <span className="text-fg font-medium">Keep the pictures</span>
            <span className="text-muted text-xs leading-relaxed">
              {PICTURES_HINT}
            </span>
          </span>
        </label>
        <label className="text-muted flex min-h-11 items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={removeRepeatedLines}
            onChange={(event) => {
              if (!busy) setRemoveRepeatedLines(event.target.checked);
            }}
            aria-disabled={busy || undefined}
            className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4"
          />
          <span className="flex flex-col gap-0.5">
            <span className="text-fg font-medium">
              Leave out repeated headers and footers
            </span>
            <span className="text-muted text-xs leading-relaxed">
              {REPEATED_PARTS_HINT}
            </span>
          </span>
        </label>
        <label className="text-muted flex min-h-11 items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={pageMarks}
            onChange={(event) => {
              if (!busy) setPageMarks(event.target.checked);
            }}
            aria-disabled={busy || undefined}
            className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4"
          />
          <span className="flex flex-col gap-0.5">
            <span className="text-fg font-medium">Show page numbers</span>
            <span className="text-muted text-xs leading-relaxed">
              {PAGE_MARKS_HINT}
            </span>
          </span>
        </label>
      </RunnerSection>
      <ReflowRunRow run={run} onRun={onRun}>
        <FileCode2 className="size-4" aria-hidden />
        Convert to HTML
      </ReflowRunRow>
    </div>
  );
}

export default PdfToHtmlRunner;
