"use client";

import {
  createElement,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { FileText, ShieldAlert } from "lucide-react";
import { loadedPreflightHint } from "@/components/intent/preflight-hint-chunk";
import { hintNeedFor } from "@/lib/intent/hint-tools";
import { formatBytes } from "@/lib/utils";
import { Dropzone, ErrorNote, Spinner } from "./runner-kit";
import {
  HandoffLoadedBadge,
  HandoffLoading,
  HandoffProblem,
  type Arrival,
} from "./handoff-notice";
import {
  editorKey,
  useSinglePdf,
  type LoadedPdf,
  type PdfReader,
  type SinglePdfError,
} from "./use-single-pdf";
import { useToolRun } from "./tool-context";
import { useToolHandoff, type ToolHandoff } from "./use-tool-handoff";
import { lazyPart } from "../lazy-part";

/** The open editor as its page's "replace" target — fetched with the file. */
const EditorBox = lazy(
  lazyPart(
    () => import("../replace-boxes").then((m) => ({ default: m.EditorBox })),
    () => null,
  ),
);

/** What a tool's batch is handed when two or more PDFs arrive. */
export interface SinglePdfBatch {
  files: File[];
  /** Back to the empty drop box. */
  onReset: () => void;
  /** A Remove left one file: open it here, in the single-file editor. */
  onSingle: (file: File) => void;
  arrival: Arrival | null;
}

/**
 * Handles the shared "load one PDF" lifecycle — dropzone, reading state, and
 * errors — then renders an editor for the loaded document. The editor subtree is
 * keyed by the opened file ({@link editorKey}), so a fresh file always gets
 * fresh editor state, which lets each editor initialize its state directly
 * from props (no syncing effects).
 *
 * Handoff-aware: pass `handoffSlug` to let this runner claim a workspace hand-off
 * for that tool and pre-load its first PDF, or pass an already-claimed `handoff`
 * (when a parent decided single-vs-batch). Direct visits with no hand-off behave
 * exactly as before — a plain file picker.
 *
 * REPLACE. While a document is open, the editor is its page's drop target
 * (`@/lib/intent/page-target`, verb "replace"): a PDF dropped or pasted
 * anywhere on the page opens in its place, through the same `open` a pick
 * uses — after `confirmLeave()`, so unsaved work is asked about first
 * (the editors that register it are WP-08's). It is registered after the
 * drop zone it replaced unmounted and before any secondary zone the editor
 * renders, and secondary zones never register (`Dropzone`'s `pageTarget`
 * is opt-in), so Sign PDF's signature-image zone cannot take the page's
 * drops from it. It does not take a file while a run is in flight — read
 * from the editor's own `aria-busy`, the statement a screen reader hears
 * — and a file that is not a PDF goes to the ticket dialog rather than
 * closing the editor on an error.
 *
 * A REPLACE IS SAID, AND FOCUS SURVIVES IT — "Replaced alpha.pdf with
 * beta.pdf in Rotate PDF.", and focus that was inside the old editor moves
 * into the new one (`replace-target.test.tsx`).
 *
 * All of that is `EditorBox` (`../replace-boxes`), fetched as the editor
 * first opens — with the first file, not with the page. React reveals a
 * lazy component up to 300 ms after the editor it sits in, so a file
 * released meanwhile waits for it rather than going to the ticket dialog:
 * the editor is drawn as the page's target to be (`data-page-drop-target`;
 * `targetsArrived` in the registry). The tool it names is its page's
 * (`data-tool-name`).
 *
 * A file that already carries digital signatures gets a notice above the
 * editor, before Run: every PDF a client tool saves is a full pdf-lib rewrite,
 * so those signatures stop verifying in the copy. Tools whose output is not a
 * PDF (text, images, Markdown) pass `writesPdf={false}` — there is no copy of
 * the file for the warning to be about. `signed-input-notice.test.tsx` holds
 * every runner to the catalog's own `outputs`.
 */
export function SinglePdfRunner({
  hint,
  children,
  handoffSlug,
  handoff: providedHandoff,
  toolName = "this tool",
  writesPdf = true,
  reader = "pdf-lib",
  prepare,
  openProtected = false,
  errorAside,
  signedNotice,
  batch,
}: {
  hint?: string;
  children: (pdf: LoadedPdf, reset: () => void) => ReactNode;
  /** Tool slug to self-claim a workspace hand-off for. */
  handoffSlug?: string;
  /** A hand-off already claimed by a parent (skips self-claiming). */
  handoff?: ToolHandoff;
  /** Tool name for honest hand-off error copy. */
  toolName?: string;
  /**
   * Whether the tool saves a PDF made from this file. Defaults to true — the
   * safe direction: a needless warning costs a sentence, a missing one costs
   * someone's counterparty signature.
   */
  writesPdf?: boolean;
  /**
   * `"pdfjs"` only for tools that never hand the bytes to pdf-lib — see
   * {@link PdfReader}.
   */
  reader?: PdfReader;
  /** Fetched while the file opens, before the editor draws — see `useSinglePdf`. */
  prepare?: () => Promise<void>;
  /**
   * Open a PDF whose author restricted it (no password needed to open) with
   * those restrictions on `pdf.protection` — see `useSinglePdf`.
   */
  openProtected?: boolean;
  /**
   * Drawn IN PLACE of the refusal when it returns one (not null): a
   * password field and the refusal worded for it — Grayscale PDF's, and the
   * owner-password field's, which points at the field (review 2026-11-17:
   * the tool-wide "Unlock PDF first, then try again" sat over it). One
   * prop, so no page that has no field pays for a second.
   */
  errorAside?: (error: SinglePdfError) => ReactNode;
  /**
   * A tool that KEEPS existing signatures for some files says so in its own
   * words (the editor appends to a signed file, `editor/editor-session`);
   * returning null leaves the warning below in place.
   */
  signedNotice?: (pdf: LoadedPdf) => ReactNode;
  /**
   * The tool's batch (batch plan P1), drawn when two or more files arrive —
   * picked, dropped or handed over. The tool loads it with `next/dynamic`
   * inside this callback, so a page pays for it only then. Without it the
   * drop box takes one file, as before.
   */
  batch?: (props: SinglePdfBatch) => ReactNode;
}) {
  // A tool with a preflight hint (E.9) probes the file as it opens.
  const slug = useToolRun()?.slug ?? "";
  const { pdf, loading, error, open, clear } = useSinglePdf({
    reader,
    preflight: hintNeedFor(slug),
    prepare,
    openProtected,
  });
  // Self-claim only when a parent hasn't already provided a claimed hand-off.
  const selfHandoff = useToolHandoff(providedHandoff ? undefined : handoffSlug);
  const handoff = providedHandoff ?? selfHandoff;
  const editorRef = useRef<HTMLDivElement>(null);
  const [many, setMany] = useState<File[] | null>(null);

  // Pre-load the first handed-off PDF exactly once — or, for a tool with a
  // batch, every handed-off file once there are two or more.
  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current) return;
    const files = handoff.status === "ready" ? handoff.files : [];
    if (batch && files.length > 1) {
      openedRef.current = true;
      queueMicrotask(() => setMany(files));
    } else if (files[0]) {
      openedRef.current = true;
      void open(files[0]);
    }
  }, [handoff.status, handoff.files, open, batch]);

  // A batch narrowed to one file by Remove opens it here; the editor takes
  // focus as that file opens, since the Remove button that had it is gone.
  const [narrowed, setNarrowed] = useState<File | null>(null);
  useEffect(() => {
    if (pdf && pdf.file === narrowed) editorRef.current?.focus();
  }, [pdf, narrowed]);

  const resetMany = useCallback(() => setMany(null), []);
  const narrowTo = useCallback(
    (file: File) => {
      setNarrowed(file);
      setMany(null);
      void open(file);
    },
    [open],
  );

  if (batch && many) {
    return batch({
      files: many,
      onReset: resetMany,
      onSingle: narrowTo,
      arrival:
        handoff.status === "ready" && many === handoff.files
          ? { origin: handoff.origin, skipped: handoff.skipped }
          : null,
    });
  }

  if (pdf) {
    return (
      <div
        key={editorKey(pdf)}
        ref={editorRef}
        data-single-pdf-runner="loaded"
        data-page-drop-target=""
        tabIndex={pdf.file === narrowed ? -1 : undefined}
        className="flex flex-col gap-4"
      >
        {/* Said of the file that came over, not of one chosen after it. */}
        {handoff.status === "ready" && handoff.files.includes(pdf.file) && (
          <HandoffLoadedBadge
            origin={handoff.origin}
            count={1}
            skipped={handoff.skipped}
            fileName={pdf.file.name}
          />
        )}
        {writesPdf &&
          pdf.digitalSignatures > 0 &&
          (signedNotice?.(pdf) ?? (
            <SignedInputNotice
              count={pdf.digitalSignatures}
              toolName={toolName}
            />
          ))}
        {children(pdf, clear)}
        <Suspense fallback={null}>
          <EditorBox
            editor={editorRef}
            from={pdf.file.name}
            open={open}
            toolName={toolName}
          />
        </Suspense>
      </div>
    );
  }

  // While claiming a hand-off, or reading the file it delivered, show a
  // dedicated "bringing your files over" block rather than the empty picker.
  if (handoff.status === "loading" || (handoff.status === "ready" && loading)) {
    return <HandoffLoading />;
  }

  return (
    <div data-single-pdf-runner="empty" className="flex flex-col gap-4">
      <HandoffProblem handoff={handoff} toolName={toolName} />
      {loading ? (
        <div className="border-line bg-wash text-muted rounded-panel flex items-center justify-center gap-2 border px-6 py-12 text-sm">
          <Spinner />
          Reading your PDF…
        </div>
      ) : (
        <Dropzone
          pageTarget
          onFiles={(files) =>
            batch && files.length > 1
              ? setMany(files)
              : files[0] && open(files[0])
          }
          multiple={!!batch}
          hint={hint}
        />
      )}
      {error &&
        (errorAside?.(error) ?? (
          <ErrorNote message={error.message} cause={error} />
        ))}
    </div>
  );
}

/**
 * The file is already digitally signed, and the copy this tool saves will not
 * keep those signatures valid. Shown before Run, not after: by the download it
 * is too late to choose a different route for a signed contract.
 */
export function SignedInputNotice({
  count,
  toolName,
}: {
  count: number;
  toolName: string;
}) {
  const one = count === 1;
  return (
    <div
      role="note"
      data-signed-input-notice
      className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-3 border px-4 py-3 text-sm"
    >
      <ShieldAlert className="text-warn mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        This PDF is digitally signed — it carries {count} certificate signature
        {one ? "" : "s"}. Saving from {toolName} writes a new copy of the file,
        and in it {one ? "that signature" : "those signatures"} will no longer
        verify: Acrobat and other readers show {one ? "it" : "them"} as invalid
        or report the document as altered. Keep the signed original for anything
        that relies on {one ? "it" : "them"}.{" "}
        <a
          href="/tools/verify-pdf-signatures"
          target="_blank"
          className="font-medium underline underline-offset-2"
        >
          Verify PDF Signatures
        </a>{" "}
        shows what {one ? "it says" : "they say"} now, in a new tab.
      </span>
    </div>
  );
}

/**
 * Consistent file header shown at the top of each single-file editor — and
 * the place its one preflight hint is drawn (E.9), on a line of its own
 * under the name, when the file's probe found one for this tool.
 *
 * "Change file" (organize-6, 2026-12-28) opens the page's own chooser, as
 * "Open files" in the site header does, and the file goes to the page's
 * target: this editor, which it replaces (`EditorBox`). So it shows only
 * inside one (`data-page-drop-target`); the note above a file opened with
 * its password has its own way back (`./owner-password-pdf`). On a phone the
 * name keeps the first line to itself.
 */
export function FileHeader({
  pdf,
  aside,
}: {
  /** Only the name, size and page count are shown, so only they are required. */
  pdf: Pick<LoadedPdf, "file" | "pageCount" | "probe">;
  aside?: ReactNode;
}) {
  const slug = useToolRun()?.slug;
  // Loaded with the probe; absent for a file that was never probed. A
  // stable component from a module held once (`preflight-hint-chunk`), not
  // one made during render; `createElement` says so to the linter.
  const hint = pdf.probe !== undefined ? loadedPreflightHint() : null;
  return (
    <div
      data-file-header=""
      className="bg-panel border-line rounded-panel flex flex-wrap items-center gap-3 border px-3.5 py-3"
    >
      <FileText className="text-accent size-4 shrink-0" aria-hidden />
      <span className="text-fg min-w-0 flex-1 truncate text-sm">
        {pdf.file.name}
      </span>
      {aside}
      <span className="flex shrink-0 items-center gap-3 max-sm:w-full">
        <span className="text-muted text-xs">
          {pdf.pageCount} page{pdf.pageCount === 1 ? "" : "s"} ·{" "}
          {formatBytes(pdf.file.size)}
        </span>
        <button
          type="button"
          ref={(el) => {
            if (el) el.hidden = !el.closest("[data-page-drop-target]");
          }}
          onClick={() =>
            void import("@/lib/intent/page-target").then(
              (page) => page.requestFilePick(),
              () => {},
            )
          }
          className="text-accent h-11 text-xs font-medium underline underline-offset-2"
          // A finger's height without a taller strip; a class for it would be
          // in every page's stylesheet.
          style={{ marginBlock: "-0.75rem" }}
        >
          Change file
        </button>
      </span>
      {slug &&
        hint &&
        createElement(hint, { slug, probe: pdf.probe, file: pdf.file })}
    </div>
  );
}
