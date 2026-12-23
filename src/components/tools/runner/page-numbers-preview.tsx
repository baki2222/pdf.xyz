"use client";

import { useEffect, useMemo, useState } from "react";
import {
  pageNumberLabels,
  type PageNumberOptions,
} from "@/lib/pdf/page-numbers";
import {
  pageNumberPreview,
  pageNumberPreviewPages,
  type PageNumberPreview as Planned,
} from "@/lib/pdf/page-numbers-preview";
import { rgbToHex } from "@/lib/pdf/stamp";
import { PageStampPreview, type StampPreviewMark } from "./page-stamp-preview";

/**
 * Add Page Numbers' page preview (audit page-numbers#7, 2026-11-06): the
 * label drawn on a picture of the first page that gets a number and of the
 * first even page after it, where Facing pages moves it to the other side,
 * from the engine's own plan (`pageNumberPreview`). Its own chunk, fetched
 * with the editor once a file is open, so the page's first load does not
 * carry it.
 */

/** This chunk's marker, held off every first load by lazy-chunks.test.ts. */
export const PAGE_NUMBERS_PREVIEW_CHUNK = "pdfxyz:lazy:page-numbers-preview";

/** Said when the label's own font has no bold or italic to set it in. */
export const PAGE_NUMBER_PLAIN_FACE =
  "This label's font has no bold or italic, so it prints regular and upright, as drawn here.";

/** What one figure's picture says, for a screen reader. */
function describe(page: number, plan: Planned | null): string {
  if (!plan) return `Page ${page}`;
  if (!plan.label) return `Page ${page} with no number`;
  return `Page ${page} with ${plan.label.text}${plan.mirrored ? ", on the other side for facing pages" : ""}`;
}

function marksOf(plan: Planned | null, colorHex: string): StampPreviewMark[] {
  if (!plan?.label) return [];
  const { label } = plan;
  const marks: StampPreviewMark[] = [];
  if (plan.box)
    marks.push({
      kind: "fill",
      box: plan.box,
      color: rgbToHex(plan.box.color),
      opacity: plan.box.opacity,
    });
  marks.push({
    kind: "text",
    text: label.text,
    x: label.x,
    baseline: label.baseline,
    size: label.size,
    width: label.width,
    color: colorHex,
    // Bold only when the face the run picks is bold, not when the box is
    // ticked: a Bengali label stays regular in the file.
    ...(label.bold && { bold: true }),
    ...(label.italic && { italic: true }),
    ...(label.family === "times" && { face: "Times New Roman, serif" }),
    ...(label.family === "courier" && { face: "Courier New, monospace" }),
    box: {
      x: label.x,
      y: label.baseline - label.ascent,
      width: label.width,
      height: label.height,
    },
  });
  return marks;
}

export function PageNumbersPreview({
  bytes,
  pageCount,
  options,
  colorHex,
}: {
  bytes: Uint8Array;
  pageCount: number;
  options: PageNumberOptions;
  /** The ink, as a colour-input value. */
  colorHex: string;
}) {
  const key = JSON.stringify(options);
  const shown = useMemo(() => {
    try {
      return pageNumberPreviewPages(
        pageNumberLabels(pageCount, JSON.parse(key) as PageNumberOptions).plan,
      );
    } catch {
      return [];
    }
  }, [pageCount, key]);
  const [planned, setPlanned] = useState<{
    of: string;
    plans: Planned[];
  } | null>(null);
  useEffect(() => {
    let alive = true;
    const settings = JSON.parse(key) as PageNumberOptions;
    Promise.all(shown.map((i) => pageNumberPreview(bytes, i, settings))).then(
      (plans) => alive && setPlanned({ of: key, plans }),
      // A face that cannot draw the label: the run says why; draw nothing.
      () => alive && setPlanned(null),
    );
    return () => {
      alive = false;
    };
  }, [bytes, key, shown]);

  if (shown.length === 0)
    return (
      <p className="text-muted text-xs">
        No page gets a number with these settings, so there is nothing to
        preview.
      </p>
    );
  // Bold or Italic is ticked and the face this label needs has neither.
  const label = planned?.plans[0]?.label;
  const plain =
    label?.family === "other" &&
    ((options.italic && !label.italic) ||
      (options.weight === "bold" && !label.bold));
  return (
    <div className="flex flex-col gap-3">
      <div
        className="grid grid-cols-2 gap-3"
        data-chunk={PAGE_NUMBERS_PREVIEW_CHUNK}
      >
        {shown.map((index, i) => {
          const plan = planned?.plans[i] ?? null;
          const marks = marksOf(plan, colorHex);
          return (
            <PageStampPreview
              key={index}
              pageCount={1}
              bytes={bytes}
              index={index}
              sheet={plan?.sheet ?? null}
              marks={marks}
              chunk={PAGE_NUMBERS_PREVIEW_CHUNK}
              testId={`page-numbers-preview-${i === 0 ? "first" : "even"}`}
              label={describe(index + 1, plan)}
            >
              <span>
                {i === 0
                  ? `Page ${index + 1}, the first with a number.`
                  : `Page ${index + 1}, an even page${plan?.mirrored ? ": left and right swap for facing pages" : ""}.`}
              </span>
            </PageStampPreview>
          );
        })}
      </div>
      {plain && <p className="text-muted text-xs">{PAGE_NUMBER_PLAIN_FACE}</p>}
    </div>
  );
}
