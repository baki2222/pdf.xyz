"use client";

import { useEffect, useState } from "react";
import { fromPoints, type LengthUnit } from "@/lib/pdf/length-units";
import {
  resizePreviewPlan,
  type ResizePagePlan,
  type ResizeOptions,
} from "@/lib/pdf/resize";
import { NumberField } from "./stamp-controls";
import { PageStampPreview, type StampPreviewMark } from "./page-stamp-preview";

/**
 * Resize PDF's output preview (audit resize-pdf#6, 2026-11-29): one page as
 * it will come out — the new sheet, where the page lands on it, the blank
 * bands Scale content to fit leaves, what Change canvas only cuts off, and
 * the margins. Every number is `resizePreviewPlan`'s, the plan `resizePdf`
 * writes (held to pdf.js's reading of the saved file by
 * `resize-margins.test.ts`). Its own chunk, fetched with the editor.
 */

type PlanOptions = Pick<
  ResizeOptions,
  "width" | "height" | "orientation" | "mode" | "margins"
>;

const round = (v: number) => Math.round(v * 10) / 10;

/** This chunk's marker, held off every first load by lazy-chunks.test.ts. */
export const RESIZE_PREVIEW_CHUNK = "pdfxyz:lazy:resize-preview";

/** What the plan does to the page, in words, in the reader's unit. */
export function resizePreviewNote(
  plan: ResizePagePlan,
  unit: LengthUnit,
): string {
  const len = (pt: number) => `${fromPoints(Math.max(0, pt), unit)} ${unit}`;
  const { sheet, page } = plan;
  const size = `New page ${fromPoints(sheet.width, unit)} × ${fromPoints(sheet.height, unit)} ${unit}.`;
  const left = round(page.x);
  const top = round(page.y);
  const right = round(sheet.width - page.x - page.width);
  const bottom = round(sheet.height - page.y - page.height);
  if (plan.mode === "fit") {
    const bands: string[] = [];
    if (left > 0.5 || right > 0.5)
      bands.push(`${len(left)} left and ${len(right)} right`);
    if (top > 0.5 || bottom > 0.5)
      bands.push(`${len(top)} top and ${len(bottom)} bottom`);
    return bands.length > 0
      ? `${size} The content is scaled to fit, leaving blank space ${bands.join(", and ")}.`
      : `${size} The content is scaled to fill it.`;
  }
  const cut: string[] = [];
  if (left < -0.5 || right < -0.5)
    cut.push(`${len(-left)} on the left and ${len(-right)} on the right`);
  if (top < -0.5 || bottom < -0.5)
    cut.push(`${len(-top)} at the top and ${len(-bottom)} at the bottom`);
  return cut.length > 0
    ? `${size} The content keeps its size; ${cut.join(", and ")} falls outside the new edges and is hidden (the dashed line shows the page as it was).`
    : `${size} The content keeps its size, with blank space around it.`;
}

export function ResizePreview({
  bytes,
  pageCount,
  firstPage,
  options,
  unit,
}: {
  bytes: Uint8Array;
  pageCount: number;
  /** 1-based: the first page the resize applies to, shown first. */
  firstPage: number;
  options: PlanOptions;
  unit: LengthUnit;
}) {
  const [chosen, setChosen] = useState<number | null>(null);
  const page = Math.min(
    Math.max(chosen ?? firstPage, 1),
    Math.max(1, pageCount),
  );
  const key = JSON.stringify([page, options]);
  const [planned, setPlanned] = useState<{
    of: string;
    plan: ResizePagePlan;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    resizePreviewPlan(bytes, page - 1, JSON.parse(key)[1]).then(
      (plan) => alive && setPlanned({ of: key, plan }),
      () => alive && setPlanned(null),
    );
    return () => {
      alive = false;
    };
  }, [bytes, page, key]);

  const plan = planned?.of === key ? planned.plan : null;
  const marks: StampPreviewMark[] = [];
  if (plan) {
    // The page's old edges: where it lands, and in canvas mode what is cut.
    marks.push({ kind: "outline", box: plan.page, dashed: true });
    const m = options.margins;
    if (m)
      marks.push({
        kind: "outline",
        dashed: false,
        box: {
          x: m.left,
          y: m.top,
          width: plan.sheet.width - m.left - m.right,
          height: plan.sheet.height - m.top - m.bottom,
        },
      });
  }
  return (
    <PageStampPreview
      pageCount={pageCount}
      chunk={RESIZE_PREVIEW_CHUNK}
      bytes={bytes}
      index={page - 1}
      sheet={plan?.sheet ?? null}
      page={plan?.page}
      marks={marks}
      testId="resize-preview"
      label={
        plan
          ? `Page ${page} as it will come out. ${resizePreviewNote(plan, unit)}`
          : `Page ${page}, being laid out`
      }
    >
      {plan && <span>{resizePreviewNote(plan, unit)}</span>}
      {options.margins && <span>The solid line marks the margins.</span>}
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
  );
}
