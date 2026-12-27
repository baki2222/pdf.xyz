import {
  FileDown,
  FileText,
  Gauge,
  Hash,
  Languages,
  type LucideIcon,
} from "lucide-react";
import {
  OCR_OUTPUT_MODES,
  describeOcrLanguage,
  type OcrResultMeta,
} from "@/lib/jobs/ocr";
import { ocrConfidenceLooksLow } from "@/lib/jobs/ocr-confidence-advice";

/** A photo with one of the page options ticked goes to the server as a PDF. */
function OcrPhotoNote() {
  return (
    <p className="text-muted text-xs leading-relaxed">
      Your browser puts this photo on a PDF page first, so it can be
      straightened, turned or cleaned up. The result then has no Confidence row.
    </p>
  );
}

/** Files dropped beside a running job, past the first: named, never lost. */
function OcrDroppedNote({ count }: { count: number }) {
  return (
    <p className="text-warn text-xs leading-relaxed" role="status">
      Only the first file was added, because a job is running. The other{" "}
      {count === 1 ? "file was" : `${count} files were`} not uploaded; add them
      once it ends, and two or more open as a batch.
    </p>
  );
}

/**
 * The photo's note; with `dropped` the one about files left out; with `meta`
 * the summary of a finished job.
 */
export function OcrNote({
  dropped,
  meta,
}: {
  dropped?: number;
  meta?: Parameters<typeof OcrResultSummary>[0]["meta"];
}) {
  if (meta) return <OcrResultSummary meta={meta} />;
  return dropped === undefined ? (
    <OcrPhotoNote />
  ) : (
    <OcrDroppedNote count={dropped} />
  );
}

/**
 * The honest, structural summary of a completed OCR run — the safe, content-free
 * {@link OcrResultMeta} the worker attached to the job record (`Job.results.ocr`),
 * surfaced from the job status API. It shows ONLY structural facts — how many
 * pages, what was produced, which languages, and how many characters the text
 * sidecar holds — and NEVER any recognized text. Every field is optional: a value
 * the backend could not determine is simply omitted, so nothing is fabricated to
 * fill a row. Renders nothing when there is no safe fact to show. Exported for a
 * focused render test of the "structural only, graceful when missing" contract.
 */
export function OcrResultSummary({ meta }: { meta: OcrResultMeta }) {
  const rows: { icon: LucideIcon; label: string; value: string }[] = [];

  if (meta.pageCount !== null) {
    rows.push({
      icon: FileText,
      label: meta.pageCount === 1 ? "Page" : "Pages",
      value: meta.pageCount.toLocaleString(),
    });
  }
  rows.push({
    icon: FileDown,
    label: "Output",
    value:
      OCR_OUTPUT_MODES.find((mode) => mode.id === meta.outputMode)?.label ??
      meta.outputMode,
  });
  if (meta.languages.length > 0) {
    rows.push({
      icon: Languages,
      label: meta.languages.length === 1 ? "Language" : "Languages",
      value: meta.languages.map(describeOcrLanguage).join(", "),
    });
  }
  if (meta.textCharacters !== null) {
    rows.push({
      icon: Hash,
      label: "Text extracted",
      value: `${meta.textCharacters.toLocaleString()} character${
        meta.textCharacters === 1 ? "" : "s"
      }`,
    });
  }
  // Present for image inputs, absent for PDFs — OCRmyPDF reports none. An absent row
  // is the honest rendering; a dash or a zero would read as a broken feature or, worse,
  // as a measured lack of confidence.
  if (meta.meanConfidence !== null) {
    rows.push({
      icon: Gauge,
      label: "Confidence",
      value: `${Math.round(meta.meanConfidence * 100)}%`,
    });
  }

  if (rows.length === 0) return null;

  const looksLow = ocrConfidenceLooksLow(meta);
  const languageNames = meta.languages.map(describeOcrLanguage).join(", ");

  return (
    <div className="border-line bg-wash rounded-ctl mt-1 flex flex-col gap-1 border p-3">
      <h4 className="text-faint kicker">Recognition summary</h4>
      <dl>
        {rows.map((row) => (
          <div
            key={row.label}
            className="flex items-center justify-between gap-3 border-b py-1.5 last:border-b-0"
          >
            <dt className="text-muted inline-flex items-center gap-2 text-xs">
              <row.icon className="text-muted size-3.5" aria-hidden />
              {row.label}
            </dt>
            <dd className="text-fg text-right text-xs font-medium">
              {row.value}
            </dd>
          </div>
        ))}
      </dl>
      {/*
        Shown on every run, both engines, needing no new data — and it is the piece
        that would actually have helped. OCR against the wrong language completes
        successfully and returns confident-looking nonsense, so a user with unusable
        output has no reason to suspect the setting rather than the tool.
      */}
      {languageNames.length > 0 && (
        <p className="text-muted pt-1 text-xs leading-relaxed">
          Recognized as <span className="text-muted">{languageNames}</span>. If
          the text looks wrong, run it again with the language actually printed
          on the page — OCR returns plausible-looking gibberish for the wrong
          language rather than an error.
        </p>
      )}
      {looksLow && (
        <p className="border-warn/40 bg-warn/10 text-warn rounded-panel mt-1 border px-2.5 py-2 text-xs leading-relaxed">
          {/*
            Deliberately a list of causes, not a diagnosis. Nothing here identifies
            script, so "this document appears to be Bengali" would be invention. The
            wrong language is one candidate among several ordinary ones.
          */}
          Recognition confidence was low. That usually means the scan is blurry,
          skewed or low-resolution — or that the page is not in the language you
          selected.
        </p>
      )}
    </div>
  );
}
