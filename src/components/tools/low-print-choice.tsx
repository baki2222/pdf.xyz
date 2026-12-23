"use client";

/**
 * "Low quality only", the box under Protect PDF's Printing (audit
 * protect-pdf#4), drawn by the single-file panel and by the batch. Shown
 * while Printing is ticked and the live worker proves `protectLowPrint`; an
 * older image refuses the value, so the box is never drawn beside one.
 */
import type { PdfPermissions } from "@/lib/jobs/pdf-permissions";
import { LOW_PRINT_NOTE } from "@/lib/jobs/pdf-permission-labels";

/** The choice as a worker without the capability can take it. */
export function permissionsForWorker(
  chosen: PdfPermissions,
  lowPrintOffered: boolean,
): PdfPermissions {
  // A choice made while it was offered becomes "no printing", never full
  // printing: the person asked for a restriction.
  return chosen.print === "low" && !lowPrintOffered
    ? { ...chosen, print: false }
    : chosen;
}

export function LowPrintChoice({
  permissions,
  onChange,
  offered,
  busy = false,
}: {
  permissions: PdfPermissions;
  onChange: (next: PdfPermissions) => void;
  offered: boolean;
  busy?: boolean;
}) {
  if (!offered || !permissions.print) return null;
  return (
    <label className="text-fg tap-row ml-6 flex items-start gap-2.5 text-sm">
      <input
        type="checkbox"
        checked={permissions.print === "low"}
        aria-disabled={busy || undefined}
        onChange={(event) => {
          if (busy) return;
          onChange({
            ...permissions,
            print: event.target.checked ? "low" : true,
          });
        }}
        className="border-line-strong bg-wash accent-accent rounded-ctl mt-0.5 size-4 aria-disabled:opacity-50"
      />
      <span className="flex flex-col gap-0.5">
        {/* LOW_PRINT_LABEL, literal so that tick-label-claims reads it; the
            panel's tests find the box by the constant. */}
        <span>Low quality only</span>
        <span className="text-muted text-xs leading-relaxed">
          {LOW_PRINT_NOTE}
        </span>
      </span>
    </label>
  );
}
