"use client";

import { useEffect, useState } from "react";
import {
  headerFooterPreview,
  type HeaderFooterOptions,
  type HeaderFooterPreview as Planned,
} from "@/lib/pdf/header-footer";
import { NumberField } from "./stamp-controls";
import { PageStampPreview, type StampPreviewMark } from "./page-stamp-preview";

/**
 * Header & Footer's page preview (audit header-footer#6, 2026-11-29): a page
 * with its header and footer drawn where the run will print them, from the
 * engine's own plan (`headerFooterPreview`), and a warning when text already
 * on the page sits under a band. Its own chunk, fetched with the editor, so
 * the page's first load does not carry it.
 */

/** This chunk's marker, held off every first load by lazy-chunks.test.ts. */
export const HEADER_FOOTER_PREVIEW_CHUNK = "pdfxyz:lazy:header-footer-preview";

/** The overlap warning, by band. Exported for the tests that read it. */
export function overlapWarning(bands: readonly ("header" | "footer")[]) {
  if (bands.length === 0) return null;
  const which =
    bands.length === 2 ? "the header and the footer" : `the ${bands[0]}`;
  return `Text already on this page sits under ${which}, so the two will overlap. A smaller margin moves a line toward the edge and a larger one further in; either, or a smaller font size, can move it clear. Or check that the overlap is what you want.`;
}

export function HeaderFooterPreview({
  bytes,
  pageCount,
  firstPage,
  options,
  colorHex,
}: {
  bytes: Uint8Array;
  pageCount: number;
  /** 1-based: the first page that gets the bands, shown first. */
  firstPage: number;
  options: HeaderFooterOptions;
  colorHex: string;
}) {
  const [chosen, setChosen] = useState<number | null>(null);
  const page = Math.min(
    Math.max(chosen ?? firstPage, 1),
    Math.max(1, pageCount),
  );
  const key = JSON.stringify([page, options]);
  const [planned, setPlanned] = useState<{ of: string; plan: Planned } | null>(
    null,
  );
  useEffect(() => {
    let alive = true;
    headerFooterPreview(bytes, page - 1, JSON.parse(key)[1]).then(
      (plan) => alive && setPlanned({ of: key, plan }),
      // A face that cannot draw the text: the run says why; draw nothing.
      () => alive && setPlanned(null),
    );
    return () => {
      alive = false;
    };
  }, [bytes, page, key]);

  const plan = planned?.plan ?? null;
  const fontSize = options.fontSize ?? 10;
  const marks: StampPreviewMark[] = (plan?.slots ?? []).map((slot) => ({
    kind: "text",
    text: slot.text,
    x: slot.x,
    baseline: slot.baseline,
    size: fontSize,
    width: slot.width,
    color: colorHex,
    box: {
      x: slot.x,
      y: slot.baseline - slot.ascent,
      width: slot.width,
      height: slot.height,
    },
  }));
  const warning = plan ? overlapWarning(plan.overlaps) : null;
  return (
    <div
      className="flex flex-col gap-3"
      data-chunk={HEADER_FOOTER_PREVIEW_CHUNK}
    >
      <PageStampPreview
        bytes={bytes}
        index={page - 1}
        sheet={plan?.sheet ?? null}
        marks={marks}
        testId="header-footer-preview"
        label={`Page ${page} with ${
          marks.length === 0
            ? "no header or footer"
            : marks.map((m) => (m.kind === "text" ? m.text : "")).join(", ")
        }`}
      >
        <span>
          The lines are drawn where they will print. The preview is a guide:
          letters are drawn in your browser&apos;s nearest font, and the saved
          file uses the real one.
          {plan && marks.length === 0
            ? " This page gets no header or footer with the page settings."
            : ""}
        </span>
        {pageCount > 1 && (
          <span className="w-40">
            <NumberField
              label="Preview page"
              value={page}
              min={1}
              max={pageCount}
              onChange={setChosen}
            />
          </span>
        )}
      </PageStampPreview>
      {warning && (
        <p
          role="status"
          data-testid="header-footer-overlap"
          className="border-line bg-wash text-muted rounded-panel border px-4 py-3 text-sm"
        >
          {warning}
        </p>
      )}
    </div>
  );
}
