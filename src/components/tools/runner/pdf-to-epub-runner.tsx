"use client";

import { useEffect, useState } from "react";
import { BookOpen, Download } from "lucide-react";
import { downloadBlob } from "@/lib/pdf/browser";
import type { PdfToEpubResult } from "@/lib/pdf/pdf-to-epub";
import {
  EPUB_LANGUAGES,
  epubOutputName,
  PICTURES_HINT,
  REPEATED_PARTS_HINT,
  reflowSummary,
  UNKNOWN_LANGUAGE,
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

const FIELD_CLASS =
  "border-line bg-canvas text-fg focus:border-accent/40 focus:ring-accent/50 rounded-ctl w-full border px-3.5 py-2.5 text-sm transition outline-none focus:ring-2";

/** Contents entries shown on the page; the file has them all. */
const CONTENTS_SHOWN = 40;

/** PDF to EPUB (audit catalogue-missing-tools#5, search-demand#9). */
export function PdfToEpubRunner() {
  return (
    <SinglePdfRunner
      hint="One PDF · its text and pictures become an e-book, made in your browser"
      handoffSlug="pdf-to-epub"
      toolName="PDF to EPUB"
      writesPdf={false}
      reader="pdfjs"
    >
      {(pdf, reset) => <EpubEditor pdf={pdf} onStartOver={reset} />}
    </SinglePdfRunner>
  );
}

/** The document's language, when the list does not have it, by its name. */
function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}

function EpubEditor({
  pdf,
  onStartOver,
}: {
  pdf: LoadedPdf;
  onStartOver: () => void;
}) {
  const run = useReflowRun<PdfToEpubResult>();
  const { busy, result } = run;
  // What was typed or picked, over what the PDF says of itself.
  const [typed, setTyped] = useState<{
    title?: string;
    author?: string;
    language?: string;
  }>({});
  const [found, setFound] = useState<{
    title: string | null;
    author: string | null;
    language: string | null;
  } | null>(null);
  const [pictures, setPictures] = useState(true);
  const [removeRepeatedLines, setRemoveRepeatedLines] = useState(true);

  useEffect(() => {
    let live = true;
    void import("@/lib/pdf/reflow-read")
      .then(({ readDocumentFacts }) => readDocumentFacts(pdf.bytes))
      // No facts is an empty form; the run reports a file it cannot read.
      .then((facts) => live && setFound(facts))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [pdf.bytes]);

  const fileTitle = epubOutputName(pdf.file.name).replace(/\.epub$/, "");
  const title = typed.title ?? found?.title ?? "";
  const author = typed.author ?? found?.author ?? "";
  const language = typed.language ?? found?.language ?? UNKNOWN_LANGUAGE;
  const own = found?.language;
  const set = (next: typeof typed) => {
    if (!busy) setTyped({ ...typed, ...next });
  };

  const onRun = () =>
    run.start(async (control) => {
      const { pdfToEpub } = await import("@/lib/pdf/pdf-to-epub");
      return pdfToEpub(pdf.bytes, {
        sourceName: pdf.file.name,
        title,
        author,
        // Nothing picked and nothing stated: the letters may show it.
        language: typed.language ?? found?.language ?? "",
        pictures,
        removeRepeatedLines,
        ...control,
      });
    });

  if (result) {
    const { file, contents } = result;
    const name = epubOutputName(pdf.file.name);
    const entries = contents.flatMap(function flat(entry): {
      title: string;
      depth: number;
    }[] {
      return [
        { title: entry.title, depth: 0 },
        ...entry.children
          .flatMap(flat)
          .map((child) => ({ ...child, depth: child.depth + 1 })),
      ];
    });
    return (
      <ResultPanel
        title={file ? "EPUB ready" : "No selectable text found"}
        summary={
          file
            ? reflowSummary(result)
            : "This PDF needs OCR before it can become an e-book."
        }
        onReset={onStartOver}
        tone={file ? "ok" : "warn"}
        output={
          file
            ? outputFile(file, name)
            : NO_OUTPUT("no selectable text, so no EPUB was written")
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
                Download EPUB
              </button>
            </div>
            <section
              aria-labelledby="epub-contents"
              className="border-line bg-wash rounded-panel flex flex-col gap-2 border p-4"
            >
              <h3 id="epub-contents" className="text-fg text-sm font-semibold">
                Table of contents
              </h3>
              <p className="text-muted text-xs leading-relaxed">
                {result.contentsFrom === "bookmarks"
                  ? "From the PDF’s bookmarks."
                  : result.contentsFrom === "headings"
                    ? "This PDF has no bookmarks, so these are its headings."
                    : "This PDF has no bookmarks and no headings we could find, so the book is one chapter."}
              </p>
              {entries.length > 0 && (
                <ul className="text-fg flex flex-col gap-1 text-sm">
                  {entries.slice(0, CONTENTS_SHOWN).map((entry, i) => (
                    <li
                      key={i}
                      style={{
                        paddingInlineStart: `${Math.min(entry.depth, 4)}rem`,
                      }}
                      className="wrap-anywhere"
                    >
                      {entry.title}
                    </li>
                  ))}
                </ul>
              )}
              {entries.length > CONTENTS_SHOWN && (
                <p className="text-muted text-xs">
                  Showing the first {CONTENTS_SHOWN} of {entries.length}. All
                  are in the book.
                </p>
              )}
            </section>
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
      <RunnerSection title="About the book">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-2 sm:col-span-2">
            <span className="text-muted text-sm">Title</span>
            <input
              type="text"
              value={title}
              placeholder={fileTitle}
              onChange={(event) => set({ title: event.target.value })}
              readOnly={busy}
              maxLength={500}
              className={FIELD_CLASS}
            />
          </label>
          <label className="flex flex-col gap-2">
            <span className="text-muted text-sm">Author</span>
            <input
              type="text"
              value={author}
              onChange={(event) => set({ author: event.target.value })}
              readOnly={busy}
              maxLength={500}
              className={FIELD_CLASS}
            />
          </label>
          <label className="flex flex-col gap-2">
            <span className="text-muted text-sm">Language</span>
            <select
              value={language}
              onChange={(event) => set({ language: event.target.value })}
              aria-disabled={busy || undefined}
              className={FIELD_CLASS}
            >
              <option value={UNKNOWN_LANGUAGE}>Not stated</option>
              {own && !EPUB_LANGUAGES.some(([tag]) => tag === own) && (
                <option value={own}>{languageName(own)}</option>
              )}
              {EPUB_LANGUAGES.map(([tag, name]) => (
                <option key={tag} value={tag}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </RunnerSection>
      <RunnerSection title="Options">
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
      </RunnerSection>
      <ReflowRunRow run={run} onRun={onRun}>
        <BookOpen className="size-4" aria-hidden />
        Convert to EPUB
      </ReflowRunRow>
    </div>
  );
}

export default PdfToEpubRunner;
