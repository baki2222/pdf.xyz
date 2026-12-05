"use client";

import { useEffect, useState } from "react";
import {
  overlayPreviewPlan,
  type OverlayLayer,
  type OverlayOptions,
  type OverlayPreviewPlan,
} from "@/lib/pdf/overlay";
import { NumberField } from "./stamp-controls";
import { PageStampPreview, type StampPreviewMark } from "./page-stamp-preview";
import { usePageImageState } from "./use-page-image";

/**
 * Overlay PDF's placement preview (audit overlay-pdf#6, 2026-11-29): a base
 * page with the overlay page drawn in the rectangle the run will use, at its
 * opacity and on its layer. The rectangle is `overlayPreviewPlan`'s, which is
 * `placeOverlay`'s (held to pdf.js's reading of the saved file by
 * `overlay-preview.test.ts`). Its own chunk, fetched once an overlay is added.
 */

const BLEND: Record<OverlayLayer, "over" | "under" | "multiply"> = {
  front: "over",
  back: "under",
  multiply: "multiply",
};

/** This chunk's marker, held off every first load by lazy-chunks.test.ts. */
export const OVERLAY_PREVIEW_CHUNK = "pdfxyz:lazy:overlay-preview";

export function OverlayPreview({
  baseBytes,
  basePageCount,
  overlayBytes,
  firstPage,
  options,
  opacity,
  layer,
}: {
  baseBytes: Uint8Array;
  basePageCount: number;
  overlayBytes: Uint8Array;
  /** 1-based: the first base page that gets the overlay, shown first. */
  firstPage: number;
  options: Pick<OverlayOptions, "fit" | "paging" | "pages">;
  /** 0–1. */
  opacity: number;
  layer: OverlayLayer;
}) {
  const [chosen, setChosen] = useState<number | null>(null);
  const page = Math.min(
    Math.max(chosen ?? firstPage, 1),
    Math.max(1, basePageCount),
  );
  const key = JSON.stringify([page, options]);
  const [planned, setPlanned] = useState<{
    of: string;
    overlay: Uint8Array;
    plan: OverlayPreviewPlan;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    overlayPreviewPlan(
      baseBytes,
      overlayBytes,
      page - 1,
      JSON.parse(key)[1],
    ).then(
      (plan) => alive && setPlanned({ of: key, overlay: overlayBytes, plan }),
      () => alive && setPlanned(null),
    );
    return () => {
      alive = false;
    };
  }, [baseBytes, overlayBytes, page, key]);

  const plan =
    planned?.of === key && planned.overlay === overlayBytes
      ? planned.plan
      : null;
  const art = usePageImageState(
    overlayBytes,
    plan && plan.overlayIndex >= 0 ? plan.overlayIndex : null,
    320,
  );
  const marks: StampPreviewMark[] = [];
  if (plan?.rect) {
    if (art.image)
      marks.push({
        kind: "image",
        url: art.image.url,
        box: plan.rect,
        opacity,
        blend: BLEND[layer],
      });
    marks.push({ kind: "outline", box: plan.rect, dashed: true });
  }
  return (
    <PageStampPreview
      pageCount={basePageCount}
      chunk={OVERLAY_PREVIEW_CHUNK}
      bytes={baseBytes}
      index={page - 1}
      sheet={plan?.sheet ?? null}
      marks={marks}
      testId="overlay-preview"
      label={
        plan && !plan.rect
          ? `Page ${page} gets no overlay with these settings`
          : `Page ${page} with overlay page ${(plan?.overlayIndex ?? 0) + 1} drawn where it will go`
      }
    >
      <span>
        {plan && !plan.rect
          ? "This page gets no overlay with these settings."
          : "The dashed box is where the overlay goes; it is drawn at the opacity and on the layer you picked."}
      </span>
      {basePageCount > 1 && (
        <span className="w-40">
          <NumberField
            label="Preview page"
            value={page}
            min={1}
            max={basePageCount}
            onChange={setChosen}
          />
        </span>
      )}
    </PageStampPreview>
  );
}
