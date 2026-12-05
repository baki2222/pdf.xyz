"use client";

import { TriangleAlert } from "lucide-react";
import { CheckboxField } from "./stamp-controls";

/**
 * Redact PDF's "Flatten only pages with boxes" (audit redact-pdf#6,
 * 2026-11-29): the checkbox and, while it is ticked, the warning that says
 * what the output then is. Its own chunk, so the tool page's first load does
 * not carry it; the runner shows its usual raster warning otherwise.
 */
export function MarkedPagesOption({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <>
      <CheckboxField
        label="Flatten only pages with boxes"
        checked={checked}
        onChange={onChange}
        hint="Pages without a box are copied as they are, with their text still selectable. Form answers and comments on them are drawn into the page where they can be, so they still show but can't be changed; links, signatures and anything that can't be drawn are removed."
      />
      {checked && (
        <div className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-3 border px-4 py-3.5 text-sm">
          <TriangleAlert
            className="text-warn mt-0.5 size-4 shrink-0"
            aria-hidden
          />
          <p className="leading-relaxed">
            <span className="font-semibold">
              Pages with a box are rasterized.
            </span>{" "}
            Each of them is flattened into an image, which is what makes the
            redaction permanent there. The other pages are copied as they are,
            their text still selectable, with form answers and comments drawn
            into the page where they can be; links, signatures and anything that
            can&apos;t be drawn are removed, and the document&apos;s properties,
            bookmarks and attached files are left out.
          </p>
        </div>
      )}
    </>
  );
}
