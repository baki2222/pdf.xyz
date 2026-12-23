"use client";

/**
 * The "Clean up noisy scans" box (audit ocr-pdf#7), in OCR PDF's settings and
 * under every "Recognise text in scans (OCR)" switch. One component, so the
 * words and the rule are the same in each.
 *
 * `offered` is the live worker's own proof (`ocrClean` on its heartbeat). The
 * box is drawn either way, so nothing on the page moves when the worker
 * answers; without the proof it cannot be ticked and says so.
 */
import { useId } from "react";
import {
  OCR_CLEAN_HINT,
  OCR_CLEAN_LABEL,
  OCR_CLEAN_UNAVAILABLE,
} from "@/lib/jobs/ocr-clean";

export function OcrCleanChoice({
  checked,
  onChange,
  offered,
  busy = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** null: the worker has not answered yet. */
  offered: boolean | null;
  busy?: boolean;
}) {
  const id = useId();
  const blocked = busy || offered !== true;
  return (
    <label className="text-muted flex min-h-11 items-start gap-2.5 text-sm">
      <input
        type="checkbox"
        data-ocr-clean=""
        checked={checked}
        // Guarded, never `disabled`: focus stays put (#46).
        onChange={(event) => {
          if (!blocked) onChange(event.target.checked);
        }}
        aria-disabled={blocked || undefined}
        aria-labelledby={`${id}-name`}
        aria-describedby={`${id}-hint`}
        className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4 aria-disabled:opacity-50"
      />
      <span className="flex flex-col gap-0.5">
        <span id={`${id}-name`} className="text-fg font-medium">
          {OCR_CLEAN_LABEL}
        </span>
        <span id={`${id}-hint`} className="text-muted text-xs leading-relaxed">
          {offered === false ? OCR_CLEAN_UNAVAILABLE : OCR_CLEAN_HINT}
        </span>
      </span>
    </label>
  );
}
