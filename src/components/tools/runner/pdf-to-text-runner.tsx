"use client";

import Link from "next/link";
import {
  AlertTriangle,
  Download,
  FileText,
  Search,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  pagesWithoutText,
  textOutputName,
  type ExtractedPdfText,
} from "@/lib/pdf/text";
import {
  extractTextWithOptions,
  pageMarker,
  windowsText,
  windowsTextName,
  type PdfToTextOptions,
} from "@/lib/pdf/pdf-to-text-options";
import {
  extractedPagesLabel,
  extractedTextSummary,
} from "@/lib/pdf/text-summary";
import { withoutUnmappedGlyphs } from "@/lib/pdf/text-unmapped";
import { formatPageNumbers, parsePageList } from "@/lib/pdf/ranges";
import { downloadBlob } from "@/lib/pdf/browser";
import { buttonVariants } from "@/components/ui/button";
import { formatBytes } from "@/lib/utils";
import { CopyTextButton } from "../copy-text-button";
import {
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  errorMessage,
  useAsyncRun,
  NO_OUTPUT,
  textOutputFile,
} from "./runner-kit";
import { TextField } from "./stamp-controls";
import { RunBar } from "./run-bar";
import { FileHeader, SinglePdfRunner } from "./single-pdf-runner";
import type { LoadedPdf } from "./use-single-pdf";

type AiResultViews = typeof import("../ai-result-views");
import {
  NoSelectableTextNote,
  OCR_TOOL_HREF,
  OCR_TOOL_NAME,
} from "./no-text-note";
import { FormAnswersNote } from "./form-answers-note";

/** What the runner's extraction returns; the rest from the real one. */
type Extracted = ExtractedPdfText & {
  unreadable?: number[];
  formAnswers?: number;
};
type Extract = (
  bytes: Uint8Array,
  options?: PdfToTextOptions,
) => Promise<Extracted>;

/**
 * `extract` is a seam for tests (pdf-to-text-result-line.test.tsx): pdf-lib's
 * standard fonts cannot draw an astral character, so that test hands in an
 * extraction holding some instead of mocking `@/lib/pdf/text`, which under
 * `isolate: false` would leave this module bound to the stub for later files
 * (mock-isolation.test.ts). The page passes nothing.
 */
export function PdfToTextRunner({
  extract = extractTextWithOptions,
}: {
  extract?: Extract;
} = {}) {
  return (
    <SinglePdfRunner
      hint="One PDF · extracts selectable text locally in your browser"
      handoffSlug="pdf-to-text"
      toolName="PDF to Text"
      writesPdf={false}
      reader="pdfjs"
    >
      {(pdf, reset) => (
        <PdfToTextEditor pdf={pdf} onReset={reset} extract={extract} />
      )}
    </SinglePdfRunner>
  );
}

export function PdfToTextEditor({
  pdf,
  onReset,
  extract,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
  extract: Extract;
}) {
  const { busy, error, result, run, reset } = useAsyncRun<
    Extracted & {
      unmapped: number;
      views: AiResultViews;
      selected: number[] | null;
    }
  >();
  // A page range ("" = every page) and page markers (audit pdf-to-text#6).
  const [rangeInput, setRangeInput] = useState("");
  const [markers, setMarkers] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // "x / y pages" and Cancel while it reads (audit pdf-to-text#3).
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runBarRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  // The text box comes from the AI result views chunk, fetched BESIDE the
  // extraction (never after it, and never with the page): the box draws at
  // most PAGE_TEXT_LIMIT characters, so a whole book is not put in the DOM.
  // A failed fetch fails the run, and the next press tries again.
  const onRun = () => {
    let selected: number[] | null = null;
    if (rangeInput.trim()) {
      try {
        selected = parsePageList(rangeInput, pdf.pageCount).map((i) => i + 1);
      } catch (err) {
        setFormError(errorMessage(err));
        return;
      }
    }
    setFormError(null);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setProgress({ done: 0, total: selected?.length ?? pdf.pageCount });
    void run(async () => {
      const [text, views] = await Promise.all([
        extract(pdf.bytes, {
          ...(selected ? { pages: selected } : {}),
          ...(markers ? { markers: true } : {}),
          signal: controller.signal,
          onPage: (done, total) => setProgress({ done, total }),
        }),
        import("../ai-result-views"),
      ]);
      if (controller.signal.aborted)
        throw new Error("Text extraction was cancelled.");
      // NULs pdf.js gives for glyphs with no letter never reach the TXT,
      // the box or the clipboard; the count is shown instead
      // (pdf-to-text-bangla.test.tsx).
      return { ...withoutUnmappedGlyphs(text), views, selected };
    });
  };

  // Stop the read in hand and go back to the settings: the reader stops at
  // the next page, and `reset` drops the run, so neither a result nor the
  // "cancelled" error is drawn, and nothing downloads. Cancel removes itself,
  // so focus goes to the run button.
  const onCancel = () => {
    abortRef.current?.abort();
    setProgress(null);
    reset();
    runBarRef.current
      ?.querySelector<HTMLElement>("[data-run-trigger]")
      ?.focus();
  };

  if (result) {
    const filename = textOutputName(pdf.file.name);
    // Pages the TXT has nothing from, listed under the result. The pages
    // label and the result line share one definition (./text-summary). A
    // page that could not be read has a marker line in the TXT, not text:
    // it is counted as giving nothing, and named in its own note.
    const unreadable = result.unreadable ?? [];
    const counted = {
      ...result,
      pageCount: result.pages.length,
      pages: result.pages.map((page) =>
        unreadable.includes(page.pageNumber) ? { ...page, text: "" } : page,
      ),
    };
    const empty = pagesWithoutText(result.pages);
    const chosen = result.selected
      ? ` · page${result.selected.length === 1 ? "" : "s"} ${formatPageNumbers(result.selected)} of ${pdf.pageCount}`
      : "";
    // The result's ONE output file, kept per result (`textOutputFile`): it
    // encodes the text once, so the size on Download TXT costs nothing on a
    // re-render. Encoding it inline here ran over the whole text on every
    // render (audit pdf-to-text#4; pdf-to-text-encode-once.test.tsx).
    const txt = result.hasText
      ? textOutputFile(result, result.text, filename)
      : null;
    return (
      <ResultPanel
        title={result.hasText ? "Text extracted" : "No selectable text found"}
        summary={
          result.hasText
            ? `${extractedTextSummary(counted)!}${chosen}`
            : `Scanned/image-only PDFs need OCR. This browser tool only extracts embedded selectable text.`
        }
        announcement={
          result.hasText && (empty.length > 0 || unreadable.length > 0)
            ? `Text extracted from ${extractedPagesLabel(counted)}`
            : undefined
        }
        onReset={onReset}
        tone={result.hasText ? "ok" : "warn"}
        output={txt ?? NO_OUTPUT("no selectable text, so no TXT was written")}
        onAdjust={reset}
      >
        {result.hasText ? (
          <div className="flex flex-col gap-4">
            {unreadable.length > 0 && (
              <UnreadablePagesNote pages={unreadable} />
            )}
            {empty.length > 0 && <EmptyPagesNote pages={empty} />}
            {result.unmapped > 0 && <UnmappedNote count={result.unmapped} />}
            <FormAnswersNote count={result.formAnswers ?? 0} />
            {/* A named, focusable region: a keyboard can scroll it (axe
                scrollable-region-focusable, found on the result 2026-11-17). */}
            <result.views.LongText
              label="Extracted text"
              text={result.text}
              className="border-line text-fg bg-canvas rounded-panel focus-visible:ring-ok/50 max-h-72 overflow-auto border p-4 text-sm leading-6 whitespace-pre-wrap outline-none focus-visible:ring-2"
            />
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
              <button
                type="button"
                onClick={() =>
                  downloadBlob(
                    new Blob([result.text], {
                      type: "text/plain;charset=utf-8",
                    }),
                    filename,
                  )
                }
                className={buttonVariants({ variant: "primary", size: "lg" })}
              >
                <Download className="size-4" aria-hidden />
                Download TXT ({formatBytes(txt?.size ?? 0)})
              </button>
              {/* The same text the TXT holds, in one press: the page's first
                  use is pasting it into an email or a spreadsheet, and
                  selecting a whole document in the box above is close to
                  impossible on a phone (audit pdf-to-text#5). */}
              <CopyTextButton
                text={result.text}
                label="Copy text"
                {...(result.views.cutForPage(result.text).cut
                  ? { failed: result.views.COPY_FAILED_CUT }
                  : {})}
              />
              <button
                type="button"
                aria-describedby="windows-txt-note"
                onClick={() =>
                  downloadBlob(
                    new Blob([windowsText(result.text)], {
                      type: "text/plain;charset=utf-8",
                    }),
                    windowsTextName(pdf.file.name),
                  )
                }
                className={buttonVariants({ variant: "secondary", size: "lg" })}
              >
                TXT for Excel and older Windows
              </button>
            </div>
            <p id="windows-txt-note" className="text-muted text-xs">
              Use the Excel and older Windows file if accented letters or other
              scripts come out wrong. The text is the same.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <FormAnswersNote count={result.formAnswers ?? 0} madeFile={false} />
            <NoSelectableTextNote />
          </div>
        )}
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <FileHeader pdf={pdf} />

      <RunnerSection
        title="Extract text"
        aside={
          <span className="text-muted text-xs">
            {pdf.pageCount} page{pdf.pageCount === 1 ? "" : "s"}
          </span>
        }
      >
        <div className="grid gap-3 sm:grid-cols-3">
          <InfoTile
            icon={ShieldCheck}
            title="Private"
            body="Runs locally in your browser — the file is not uploaded."
          />
          <InfoTile
            icon={FileText}
            title="Selectable text"
            body="Extracts embedded text exactly; scanned pages need OCR."
          />
          <InfoTile
            icon={Search}
            title="Plain TXT"
            body="Preview text here, then download a clean .txt file."
          />
        </div>
      </RunnerSection>

      <RunnerSection title="Options">
        <TextField
          label="Pages (leave empty for every page)"
          value={rangeInput}
          onChange={(value) => {
            if (busy) return;
            setRangeInput(value);
            setFormError(null);
          }}
          placeholder="e.g. 1-3, 5"
        />
        <label className="text-muted flex min-h-11 items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={markers}
            onChange={(event) => {
              if (!busy) setMarkers(event.target.checked);
            }}
            aria-disabled={busy || undefined}
            className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4"
          />
          <span className="flex flex-col gap-0.5">
            <span className="text-fg font-medium">
              Add a line before each page
            </span>
            <span className="text-muted text-xs leading-relaxed">
              {`Each page starts with a line such as “${pageMarker(3)}”, so you can find the page breaks in the TXT.`}
            </span>
          </span>
        </label>
      </RunnerSection>

      {formError && <ErrorNote message={formError} />}
      {error && <ErrorNote message={error} />}

      <RunBar>
        <div
          ref={runBarRef}
          className="flex flex-wrap items-start justify-end gap-3"
        >
          {busy && (
            <button
              type="button"
              onClick={onCancel}
              className={buttonVariants({ variant: "secondary", size: "lg" })}
            >
              Cancel
            </button>
          )}
          <RunButton
            onClick={onRun}
            busy={busy}
            busyLabel="Extracting text…"
            progress={progress && { ...progress, unit: "pages" }}
          >
            <FileText className="size-4" aria-hidden />
            Extract text
          </RunButton>
        </div>
      </RunBar>
    </div>
  );
}

/** Names the pages that could not be read, which the TXT marks in place. */
function UnreadablePagesNote({ pages }: { pages: number[] }) {
  const one = pages.length === 1;
  return (
    <p
      role="status"
      className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-2 border px-4 py-3 text-sm leading-relaxed"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        <strong className="font-semibold">
          {one ? "Page" : "Pages"} {formatPageNumbers(pages)} could not be read
        </strong>
        , so the TXT has a line saying so in {one ? "its" : "their"} place, and
        every other page is in it. The file may be damaged there; Repair PDF can
        sometimes fix that.
      </span>
    </p>
  );
}

/** Names the pages nothing was extracted from, and where to take them. */
function EmptyPagesNote({ pages }: { pages: number[] }) {
  const one = pages.length === 1;
  return (
    <p
      role="status"
      className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-2 border px-4 py-3 text-sm leading-relaxed"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        <strong className="font-semibold">
          {one ? "Page" : "Pages"} {formatPageNumbers(pages)}{" "}
          {one ? "has" : "have"} no selectable text
        </strong>
        , so nothing from {one ? "it" : "them"} is in this TXT.{" "}
        {one ? "It may be" : "They may be"} blank, or a scanned image — to get
        text from scanned pages, use <OcrLink />.
      </span>
    </p>
  );
}

/**
 * Says letters are missing when the PDF gave no letter for some glyphs:
 * their NULs are dropped from the TXT, so the file alone would look
 * complete. Joined scripts such as Bangla are where it happens.
 */
function UnmappedNote({ count }: { count: number }) {
  const one = count === 1;
  return (
    <p
      role="status"
      className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-2 border px-4 py-3 text-sm leading-relaxed"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        <strong className="font-semibold">
          Some letters could not be read
        </strong>
        : {count.toLocaleString("en-US")} {one ? "mark" : "marks"} in this PDF{" "}
        {one ? "has" : "have"} no letter stored for {one ? "it" : "them"}, so{" "}
        {one ? "it is" : "they are"} left out of this TXT. This happens most
        with joined scripts such as Bangla, where vowel signs can also come out
        in the wrong order. Check the text against the page before you use it.
      </span>
    </p>
  );
}

function OcrLink() {
  return (
    <Link
      href={OCR_TOOL_HREF}
      className="font-semibold underline underline-offset-2"
    >
      {OCR_TOOL_NAME}
    </Link>
  );
}

function InfoTile({
  icon: Icon,
  title,
  body,
}: {
  icon: typeof FileText;
  title: string;
  body: string;
}) {
  return (
    <div className="border-line bg-wash rounded-panel border p-4">
      <div className="text-fg mb-2 flex items-center gap-2 text-sm font-semibold">
        <Icon className="text-accent size-4" aria-hidden />
        {title}
      </div>
      <p className="text-muted text-xs leading-relaxed">{body}</p>
    </div>
  );
}

export default PdfToTextRunner;
