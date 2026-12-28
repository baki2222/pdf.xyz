"use client";

import dynamic from "next/dynamic";
import { MAX_SOURCE_BYTES, MAX_SOURCE_MB } from "@/lib/tools/limits";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Download, FileText, Keyboard, ShieldCheck, Type } from "lucide-react";
import {
  printablePlainText,
  textPdfOutputName,
  textToPdf,
} from "@/lib/pdf/text-to-pdf";
import { downloadBytes } from "@/lib/pdf/browser";
import { buttonVariants } from "@/components/ui/button";
import { formatBytes } from "@/lib/utils";
import {
  Dropzone,
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  outputFile,
  useAsyncRun,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import {
  HandoffLoadedBadge,
  HandoffLoading,
  HandoffProblem,
} from "./handoff-notice";
import { useToolHandoff } from "./use-tool-handoff";
import { ResultNotes, TextSourceNotes } from "./text-source-notes";
import { decodeTextFile, describeDecoding } from "@/lib/text/decode-text-file";
import {
  TEXT_PICKER_ACCEPT,
  isLikelyTextFile,
  plainTextVerdict,
} from "@/lib/text/plain-text-gate";
import { textRefusal } from "./text-file-reasons";
import { monospaceClaimSentence } from "@/lib/pdf/font-packs";
import {
  DEFAULT_TEXT_PAGE_OPTIONS,
  TEXT_PAGE_SIZES,
  type TextPageOptions,
} from "@/lib/pdf/text-page-options";
import { TextPageSetup } from "./text-page-setup";
import { TEXT_HEADING_HINT, TEXT_HEADING_LABEL } from "./text-heading-copy";
import { regionalChoice, useRegionalPaper } from "../use-regional-paper";
import { lazyPart } from "../lazy-part";

/** One owner for the in-browser source cap: the check and the copy both derive. */

/**
 * The typography promise, derived from the face that keeps it.
 *
 * It used to read "readable monospace typography" unconditionally, and one
 * arrow made it false. Then it read "Latin and Cyrillic text, arrows and box
 * drawing", which was false for ⇒ and for pinyin ǐ: the face draws neither, so
 * those documents still went to a proportional face. Every label now comes
 * from MONOSPACE_CLAIMS, whose members are checked one by one, and the rendered
 * sentence is checked for any category the face only partly draws
 * (`text-to-pdf-claim.test.tsx`). The heading — the file's name unless it
 * is edited — shares the body font when it is shown, so it is named too; a
 * hidden heading is left out of the font choice (audit text-to-pdf#6).
 *
 * It opened "Paginated Letter-size PDF." until 2026-11-16, when the page got
 * a size choice (audit backlog #5); the sizes are now read from the chips'
 * own table, so the sentence names what the chips offer.
 */
const PAGE_LABELS = TEXT_PAGE_SIZES.map((s) => s.label);
/** "A4, US Letter or US Legal": no serial comma, as the facts box and FAQ. */
const PAGE_LIST = `${PAGE_LABELS.slice(0, -1).join(", ")} or ${PAGE_LABELS.at(-1)}`;
const MONOSPACE_CLAIM = `Paginated PDF on ${PAGE_LIST} pages. ${monospaceClaimSentence()} Other characters, in the text or a shown heading, can move the whole document to a proportional Noto face.`;

/**
 * Two or more text files: the batch (batch plan P2), one PDF per file, its
 * own chunk, fetched only when they arrive — never with a visit to this page.
 */
const TextToPdfBatch = dynamic(
  lazyPart(() =>
    import("./batch/text-to-pdf-batch").then((m) => m.TextToPdfBatch),
  ),
  {
    loading: () => (
      <div
        aria-hidden
        className="border-line bg-wash rounded-panel h-40 w-full border"
      />
    ),
  },
);

interface TextSource {
  name: string;
  text: string;
  /** How the picked file was decoded, when that was a guess worth checking. */
  readNote?: string | null;
  /** The heading as edited; absent, it is the file's name. */
  heading?: string;
}

/** The heading a source starts on: its file's name, without the extension. */
const fileStem = (source: TextSource) => source.name.replace(/\.[^/.]+$/, "");
const headingOf = (source: TextSource) => source.heading ?? fileStem(source);

/** The Heading box, the same box the other tools' text fields use. */
const HEADING_INPUT_CLASS =
  "border-line bg-wash text-fg focus:border-accent/40 rounded-ctl border px-3 py-1.5 text-sm outline-none min-h-11 w-full";

export function TextToPdfRunner() {
  const handoff = useToolHandoff("text-to-pdf");
  const boxId = useId();
  const [source, setSource] = useState<TextSource>({
    name: "text.txt",
    text: "",
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const seededRef = useRef(false);
  // Two or more files, picked, dropped or handed over: the batch. Where they
  // came from is kept with them: only handed-over files carry the hand-off
  // notice, never files picked after one was handed over.
  const [many, setMany] = useState<{
    files: File[];
    handedOver: boolean;
  } | null>(null);
  // Page setup, one for the editor and the batch. The paper starts on the
  // browser region's (A4, or Letter in a Letter country) until a chip is
  // pressed; orientation and text size start on the page this tool always
  // drew (`DEFAULT_TEXT_PAGE_OPTIONS`).
  const regional = useRegionalPaper();
  const [chosen, setChosen] = useState<Partial<TextPageOptions>>({});
  const page = useMemo<TextPageOptions>(
    () => ({
      ...DEFAULT_TEXT_PAGE_OPTIONS,
      pageSize: regionalChoice(TEXT_PAGE_SIZES, regional),
      ...chosen,
    }),
    [regional, chosen],
  );
  const choosePage = useCallback(
    (next: Partial<TextPageOptions>) =>
      setChosen((current) => ({ ...current, ...next })),
    [],
  );

  const readTextFile = useCallback(async (file: File) => {
    if (file.size > MAX_SOURCE_BYTES) {
      setLoadError(
        `"${file.name}" is too large for in-browser conversion (max ${MAX_SOURCE_MB} MB).`,
      );
      return;
    }
    // By name, then by its first bytes (audit text-to-pdf#5): a .log, .csv,
    // .json or source file that is text opens; a PNG renamed .log does not.
    const verdict = await plainTextVerdict(file);
    if (!verdict.ok) {
      setLoadError(textRefusal(verdict.why, file.name));
      return;
    }
    // Not `file.text()`: that is UTF-8 or nothing, and it turned a
    // Windows-1252 note into "caf� �q�" and a Notepad "Unicode" save into
    // U+FFFD and NULs — then reported "PDF created". The size gate above stays
    // on bytes, so this is one decode of at most MAX_SOURCE_BYTES.
    // Form feeds are kept: the converter starts a new page at each.
    const decoded = await decodeTextFile(file, { keepFormFeeds: true });
    setSource({
      name: file.name || "text.txt",
      text: decoded.text,
      readNote: describeDecoding(decoded),
    });
    setLoadError(null);
  }, []);

  useEffect(() => {
    if (seededRef.current) return;
    if (handoff.status === "ready" && handoff.files.length > 1) {
      seededRef.current = true;
      queueMicrotask(() => setMany({ files: handoff.files, handedOver: true }));
    } else if (handoff.status === "ready" && handoff.files.length > 0) {
      seededRef.current = true;
      queueMicrotask(() => {
        void readTextFile(handoff.files[0]!);
      });
    }
  }, [handoff.status, handoff.files, readTextFile]);

  const resetMany = useCallback(() => setMany(null), []);
  // A Remove that leaves one file opens it in the editor, as a pick would.
  const narrowTo = useCallback(
    (file: File) => {
      setMany(null);
      void readTextFile(file);
    },
    [readTextFile],
  );

  if (handoff.status === "loading") return <HandoffLoading />;

  if (many)
    return (
      <TextToPdfBatch
        files={many.files}
        onReset={resetMany}
        onSingle={narrowTo}
        page={page}
        onPage={choosePage}
        arrival={
          many.handedOver && handoff.status === "ready"
            ? { origin: handoff.origin, skipped: handoff.skipped }
            : null
        }
      />
    );

  return (
    <div className="flex flex-col gap-4">
      <HandoffProblem handoff={handoff} toolName="Text to PDF" />
      {handoff.status === "ready" && (
        <HandoffLoadedBadge
          origin={handoff.origin}
          count={1}
          skipped={handoff.skipped}
        />
      )}
      <TextToPdfEditor
        boxId={boxId}
        source={source}
        onSource={setSource}
        onFile={(files) =>
          files.length > 1
            ? setMany({ files, handedOver: false })
            : files[0] && void readTextFile(files[0])
        }
        loadError={loadError}
        onClearError={() => setLoadError(null)}
        page={page}
        onPage={choosePage}
      />
    </div>
  );
}

interface Made {
  bytes: Uint8Array;
  /** What it does not show as typed, in a sentence each. */
  notes: string[];
}

function TextToPdfEditor({
  boxId,
  source,
  onSource,
  onFile,
  loadError,
  onClearError,
  page,
  onPage,
}: {
  boxId: string;
  source: TextSource;
  onSource: (source: TextSource) => void;
  onFile: (files: File[]) => void;
  loadError: string | null;
  onClearError: () => void;
  page: TextPageOptions;
  onPage: (next: Partial<TextPageOptions>) => void;
}) {
  const { busy, error, result, run, reset } = useAsyncRun<Made>();
  const headingId = useId();
  const [showHeading, setShowHeading] = useState(true);
  const characterCount = source.text.length;
  const byteCount = new TextEncoder().encode(source.text).byteLength;
  const filename = textPdfOutputName(source.name);
  // Pasted or typed text has no decoder note, so the converter's own count
  // stands in: the same characters it will drop (audit #34).
  const controlsNote = useMemo(() => {
    if (source.readNote) return null;
    const n = printablePlainText(source.text).removed;
    return n > 0
      ? `${n.toLocaleString()} control character${n === 1 ? " is" : "s are"} left out of the PDF — they have no printable shape.`
      : null;
  }, [source.readNote, source.text]);

  const onRun = () =>
    run(async () => {
      const notes: string[] = [];
      const bytes = await textToPdf(source.text, {
        ...page,
        // A cleared box means no heading on the pages, and the Title falls
        // back to the file's name (review, 2026-12-06: it printed "Text
        // document", a heading nobody typed, on every page).
        title: headingOf(source).trim() || fileStem(source),
        showTitle: showHeading && headingOf(source).trim() !== "",
        onNote: (note) => notes.push(note),
      });
      return { bytes, notes };
    });

  if (result) {
    return (
      <ResultPanel
        title="PDF created"
        summary={`${formatBytes(result.bytes.byteLength)} · ${characterCount.toLocaleString()} characters converted`}
        onReset={() => {
          // The result lives in THIS component's hook; emptying the text alone
          // left the success panel up with "0 characters converted".
          reset();
          onSource({ name: "text.txt", text: "" });
          onClearError();
        }}
        output={outputFile(result.bytes, filename)}
        onAdjust={reset}
      >
        <button
          type="button"
          onClick={() => downloadBytes(result.bytes, filename)}
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download PDF
        </button>
        <ResultNotes notes={result.notes} />
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <Dropzone
        pageTarget
        busy={busy}
        onFiles={onFile}
        accept={TEXT_PICKER_ACCEPT}
        multiple
        title="Drop text files here, or"
        hint="One or more text files, such as .txt, .log, .csv or .md · converted locally in your browser"
      />

      <RunnerSection
        title="Text content"
        aside={
          <span className="text-muted text-xs">
            {characterCount.toLocaleString()} chars · {formatBytes(byteCount)}
          </span>
        }
      >
        <textarea
          id={boxId}
          value={source.text}
          onChange={(event) =>
            onSource({ ...source, text: event.target.value })
          }
          placeholder="Paste or type plain text here…"
          className="border-line text-fg focus:border-accent focus:ring-accent/50 bg-canvas rounded-panel [min-height:18rem] w-full resize-y border px-4 py-3 font-mono text-sm leading-6 transition outline-none focus:ring-2"
        />
        <TextSourceNotes
          readNote={source.readNote ?? controlsNote}
          text={source.text}
        />
        <div className="grid gap-3 sm:grid-cols-3">
          <InfoTile
            icon={ShieldCheck}
            title="Private"
            body="The text never leaves your browser."
          />
          <InfoTile icon={Type} title="Formatted" body={MONOSPACE_CLAIM} />
          <InfoTile
            icon={Keyboard}
            title="Flexible"
            body="Load a text file or paste text directly."
          />
        </div>
      </RunnerSection>

      <RunnerSection title={TEXT_HEADING_LABEL}>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={headingId} className="text-fg text-sm font-medium">
            {TEXT_HEADING_LABEL}
          </label>
          <input
            id={headingId}
            type="text"
            value={headingOf(source)}
            readOnly={busy}
            onChange={(event) => {
              if (!busy) onSource({ ...source, heading: event.target.value });
            }}
            className={HEADING_INPUT_CLASS}
          />
          <p className="text-muted text-xs">{TEXT_HEADING_HINT}</p>
        </div>
        <label className="flex min-h-11 items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={showHeading}
            aria-disabled={busy || undefined}
            onChange={(event) => {
              if (!busy) setShowHeading(event.target.checked);
            }}
            className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4"
          />
          {/* Literal, as tick-label-claims reads it; the copy names it through
              TEXT_SHOW_HEADING_LABEL, and the e2e finds it by that name. */}
          Show heading on pages
        </label>
      </RunnerSection>

      <TextPageSetup value={page} onChange={onPage} disabled={busy} />

      {loadError && <ErrorNote message={loadError} />}
      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex justify-end">
          <RunButton onClick={onRun} busy={busy} busyLabel="Creating PDF…">
            <FileText className="size-4" aria-hidden />
            Create PDF
          </RunButton>
        </div>
      </RunBar>
    </div>
  );
}

/**
 * The file this runner opens by name, from its own gate
 * (`@/lib/text/plain-text-gate`, audit text-to-pdf#5). Re-exported so the
 * hand-off gate can be held to it — a file carried here must be one this
 * check passes (`capability.test.ts`). Its bytes are checked on load.
 */
export { isLikelyTextFile };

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

export default TextToPdfRunner;
