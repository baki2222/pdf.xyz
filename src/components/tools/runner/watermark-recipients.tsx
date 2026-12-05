"use client";

import { useId } from "react";
import { Download, FileArchive } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { baseName, downloadBytes } from "@/lib/pdf/browser";
import {
  recipientNames,
  recipientsProblem,
  WATERMARK_MAX_RECIPIENTS,
} from "@/lib/pdf/watermark-recipients";
import { formatBytes } from "@/lib/utils";
import { ErrorNote, ResultPanel, outputFile } from "./runner-kit";
import { useZipDownload } from "./use-zip-download";

/** The run, in this chunk: the editor imports it from here when Run is pressed. */
export { watermarkForRecipients } from "@/lib/pdf/watermark-recipients";

/**
 * What a failed ZIP adds here: the way round it on this page is fewer names
 * (each name is one more copy of the whole file), which the hook's generic
 * "fewer pages or files" does not say (review of lane w2, 2026-11-29).
 */
export const RECIPIENTS_ZIP_FALLBACK =
  "Here that means fewer names: each name is one more copy of the whole file.";

/**
 * Add Watermark's one copy per name (audit watermark-pdf#3, 2026-11-29): the
 * list of names, and the result, a ZIP with one watermarked PDF per name.
 * Its own chunk, fetched when "One copy per name" is ticked, so a visit that
 * never asks for it never downloads it.
 */

/** This chunk's marker, held off every first load by lazy-chunks.test.ts. */
export const WATERMARK_RECIPIENTS_CHUNK = "pdfxyz:lazy:watermark-recipients";

/** The name list: one name per line, counted as the engine will read it. */
export function WatermarkRecipientsField({
  value,
  inputBytes,
  onChange,
}: {
  value: string;
  /** The file's size: names × it is what the run holds. */
  inputBytes: number;
  onChange: (
    value: string,
    list: { names: string[]; problem: string | null },
  ) => void;
}) {
  const id = useId();
  const count = recipientNames(value).length;
  const problem = recipientsProblem(count, inputBytes);
  return (
    <div
      className="flex flex-col gap-1"
      data-chunk={WATERMARK_RECIPIENTS_CHUNK}
    >
      <label className="text-muted flex flex-col gap-1 text-xs">
        Names, one per line
        <textarea
          rows={4}
          value={value}
          onChange={(event) => {
            const next = event.target.value;
            const names = recipientNames(next);
            onChange(next, {
              names,
              problem: recipientsProblem(names.length, inputBytes),
            });
          }}
          aria-describedby={id}
          placeholder={"Ann Lee\nBob Smith"}
          className="border-line bg-wash text-fg placeholder:text-muted focus:border-accent/40 rounded-ctl border px-3 py-1.5 text-sm outline-none"
        />
      </label>
      <p id={id} className="text-muted text-xs">
        Each name gets its own copy, with {"{name}"} in the text filled with
        that name; two or more copies come in one ZIP. {count} of up to{" "}
        {WATERMARK_MAX_RECIPIENTS} names.
      </p>
      {problem && <ErrorNote message={problem} />}
    </div>
  );
}

export interface RecipientCopy {
  name: string;
  bytes: Uint8Array;
}

/**
 * The finished run: one PDF per name, downloaded as one ZIP when there are
 * two or more, and as the PDF itself when the list held one name.
 */
export function WatermarkRecipientsResult({
  files,
  sourceName,
  onReset,
  onAdjust,
}: {
  files: RecipientCopy[];
  sourceName: string;
  onReset: () => void;
  onAdjust: () => void;
}) {
  const { zipping, zipError, downloadZip } = useZipDownload();
  const total = files.reduce((sum, f) => sum + f.bytes.byteLength, 0);
  const zipName = `${baseName(sourceName || "document")}-watermarked.zip`;
  return (
    <ResultPanel
      title={`${files.length} watermarked cop${files.length === 1 ? "y" : "ies"} made`}
      summary={`One PDF per name · ${formatBytes(total)}${files.length > 1 ? " · bundled as a ZIP" : ""}`}
      onReset={onReset}
      output={files.map((f) => outputFile(f.bytes, f.name))}
      onAdjust={onAdjust}
    >
      <div className="flex w-full flex-col gap-3">
        {zipError && <ErrorNote message={zipError} />}
        {files.length === 1 ? (
          <button
            type="button"
            onClick={() => downloadBytes(files[0]!.bytes, files[0]!.name)}
            className={buttonVariants({ variant: "primary", size: "lg" })}
          >
            <Download className="size-4" aria-hidden />
            Download watermarked PDF
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              if (zipping) return;
              void downloadZip(files, zipName, {
                compression: "STORE",
                fallback: RECIPIENTS_ZIP_FALLBACK,
              });
            }}
            aria-disabled={zipping || undefined}
            aria-busy={zipping}
            className={buttonVariants({ variant: "primary", size: "lg" })}
          >
            <FileArchive className="size-4" aria-hidden />
            {zipping ? "Preparing ZIP…" : `Download ZIP (${files.length} PDFs)`}
          </button>
        )}
      </div>
    </ResultPanel>
  );
}
