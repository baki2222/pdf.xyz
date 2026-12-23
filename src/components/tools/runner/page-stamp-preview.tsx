"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePageImageState } from "./use-page-image";
import {
  STAMP_FRAME_STYLE,
  STAMP_PREVIEW_WIDTH,
  stampCaptionPx,
} from "./stamp-preview-frame";

/**
 * One page as a run will leave it, drawn before the run (audit
 * header-footer#6, overlay-pdf#6, resize-pdf#6, 2026-11-29): the page's own
 * render, placed on a sheet, with the planned marks drawn over it. Shared by
 * Header & Footer, Overlay, Resize and Add Page Numbers, modelled on Add
 * Watermark's preview (PR #403).
 *
 * This component plans NOTHING. Every number it draws — the sheet, where the
 * page lands on it, each mark — is handed to it by the tool's engine
 * (`headerFooterPreview`, `overlayPreviewPlan`, `resizePreviewPlan`,
 * `pageNumberPreview`), the
 * same planning function the run itself calls, and each engine's test holds
 * those numbers to the saved file. So the preview and the output cannot
 * drift without a test going red.
 *
 * It draws on a canvas, so what a reader sees is pixels a test can read
 * (`e2e/page-stamp-preview.spec.ts` reads ink inside each mark's box);
 * `data-marks` lists the boxes in sheet points for that reading, and marks
 * a text mark drawn bold, in italics, or in another face.
 */

const PIXEL_RATIO = 2;

/** A box in sheet points, from the sheet's TOP-left. */
export interface SheetBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type StampPreviewMark =
  | {
      kind: "text";
      text: string;
      /** Left edge and baseline, in sheet points from the top-left. */
      x: number;
      baseline: number;
      /** Font size and measured width, in points. */
      size: number;
      width: number;
      color: string;
      /** The box the line occupies, for `data-marks` and the warning. */
      box: SheetBox;
      /** Drawn bold (Add Page Numbers' Bold). Absent means regular. */
      bold?: boolean;
      /** Drawn in italics (Add Page Numbers' Italic). Absent means upright. */
      italic?: boolean;
      /** CSS font families to draw it in. Absent means sans-serif. */
      face?: string;
    }
  | {
      kind: "fill";
      /** A filled box, such as the one behind a page number. */
      box: SheetBox;
      color: string;
      opacity: number;
    }
  | {
      kind: "image";
      url: string;
      box: SheetBox;
      opacity: number;
      /** `multiply` lets the page show through white; `under` draws it below. */
      blend: "over" | "multiply" | "under";
    }
  | {
      kind: "outline";
      box: SheetBox;
      /** Dashed for a guide (a margin, a cut edge); solid for an edge. */
      dashed: boolean;
    };

/**
 * This module's marker in the build: `src/deploy/lazy-chunks.test.ts` holds
 * the chunk that carries it off every first load (review of lane w2,
 * 2026-11-29: the previews were lazy only by comment).
 */
export const PAGE_STAMP_PREVIEW_CHUNK = "pdfxyz:lazy:page-stamp-preview";

export interface PageStampPreviewProps {
  bytes: Uint8Array;
  /** 0-based page of `bytes` drawn as the page. */
  index: number;
  /** The sheet as a reader sees it, in points; null while it is planned. */
  sheet: { width: number; height: number } | null;
  /** Where the page lands on the sheet; the whole sheet when omitted. */
  page?: SheetBox;
  marks: readonly StampPreviewMark[];
  /** The accessible description of what is drawn. */
  label: string;
  testId: string;
  /** Lines under the picture: notes, a page stepper. */
  children?: ReactNode;
  /** The calling preview's own chunk marker, drawn on the figure. */
  chunk?: string;
  /** Pages in the file: the caption keeps room for a page stepper past 1. */
  pageCount: number;
}

const images = new Map<string, Promise<HTMLImageElement | null>>();

/** Load an object URL as an image once; null when it will not decode. */
function loadImage(url: string): Promise<HTMLImageElement | null> {
  let found = images.get(url);
  if (!found) {
    found = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
    images.set(url, found);
    if (images.size > 32) images.delete(images.keys().next().value!);
  }
  return found;
}

export function PageStampPreview({
  bytes,
  index,
  sheet,
  page,
  marks,
  label,
  testId,
  children,
  chunk,
  pageCount,
}: PageStampPreviewProps) {
  const picture = usePageImageState(bytes, index, STAMP_PREVIEW_WIDTH);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [drawn, setDrawn] = useState<string | null>(null);
  const url = picture.image?.url ?? null;
  const pageState = picture.state;
  // What this draw is of, so a stale draw never marks the canvas as current.
  const key = JSON.stringify([sheet, page, marks, url, pageState]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !sheet) return;
    let alive = true;
    (async () => {
      const scale = (STAMP_PREVIEW_WIDTH * PIXEL_RATIO) / sheet.width;
      const pageImage = url ? await loadImage(url) : null;
      const markImages = await Promise.all(
        marks.map((m) => (m.kind === "image" ? loadImage(m.url) : null)),
      );
      if (!alive) return;
      canvas.width = Math.round(sheet.width * scale);
      canvas.height = Math.round(sheet.height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, sheet.width, sheet.height);
      const where = page ?? { x: 0, y: 0, ...sheet };
      const drawImage = (
        img: HTMLImageElement,
        box: SheetBox,
        opacity: number,
        op: GlobalCompositeOperation,
      ) => {
        ctx.save();
        ctx.globalAlpha = opacity;
        ctx.globalCompositeOperation = op;
        ctx.drawImage(img, box.x, box.y, box.width, box.height);
        ctx.restore();
      };
      // An image drawn UNDER the page goes first; the page then multiplies
      // over it, so its white shows what is beneath, as a letterhead does.
      marks.forEach((m, i) => {
        const img = markImages[i];
        if (m.kind === "image" && m.blend === "under" && img)
          drawImage(img, m.box, m.opacity, "source-over");
      });
      if (pageImage)
        drawImage(
          pageImage,
          where,
          1,
          marks.some((m) => m.kind === "image" && m.blend === "under")
            ? "multiply"
            : "source-over",
        );
      marks.forEach((m, i) => {
        if (m.kind === "image") {
          const img = markImages[i];
          if (img && m.blend !== "under")
            drawImage(
              img,
              m.box,
              m.opacity,
              m.blend === "multiply" ? "multiply" : "source-over",
            );
        } else if (m.kind === "fill") {
          ctx.save();
          ctx.globalAlpha = m.opacity;
          ctx.fillStyle = m.color;
          ctx.fillRect(m.box.x, m.box.y, m.box.width, m.box.height);
          ctx.restore();
        } else if (m.kind === "outline") {
          ctx.save();
          ctx.strokeStyle = m.dashed ? "#2563eb" : "#64748b";
          // In CSS pixels: 1.5 wide, dashes 6 on and 4 off.
          const px = PIXEL_RATIO / scale;
          ctx.lineWidth = 1.5 * px;
          ctx.setLineDash(m.dashed ? [6 * px, 4 * px] : []);
          ctx.strokeRect(m.box.x, m.box.y, m.box.width, m.box.height);
          ctx.restore();
        } else {
          ctx.save();
          ctx.fillStyle = m.color;
          ctx.font = `${m.italic ? "italic " : ""}${m.bold ? "bold " : ""}${m.size}px ${m.face ?? "Helvetica, Arial, sans-serif"}`;
          ctx.textBaseline = "alphabetic";
          // Stretched to the width the run measured, so the browser's own
          // face cannot make the line longer or shorter than it prints.
          const natural = ctx.measureText(m.text).width;
          const stretch = natural > 0 ? m.width / natural : 1;
          ctx.translate(m.x, m.baseline);
          ctx.scale(stretch, 1);
          ctx.fillText(m.text, 0, 0);
          ctx.restore();
        }
      });
      setDrawn(key);
    })();
    return () => {
      alive = false;
    };
    // `key` carries every input the draw reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const boxes = marks.map((m) => ({
    kind: m.kind,
    ...m.box,
    // Undefined ones are left out by JSON.stringify.
    ...(m.kind === "text" && { bold: m.bold, italic: m.italic, face: m.face }),
  }));
  return (
    <figure
      className="flex flex-col items-center gap-2"
      data-chunk={chunk ?? PAGE_STAMP_PREVIEW_CHUNK}
    >
      {/* A square frame with the sheet fitted inside it: the figure's
          height never depends on the page's shape (stamp-preview-frame.tsx). */}
      <div
        className="flex w-full items-center justify-center"
        style={STAMP_FRAME_STYLE}
      >
        <div
          className="rounded-sheet relative overflow-hidden bg-white shadow-md ring-1 ring-black/10"
          style={{
            aspectRatio: sheet ? `${sheet.width} / ${sheet.height}` : "3 / 4",
            ...(sheet && sheet.width >= sheet.height
              ? { width: "100%" }
              : { height: "100%" }),
          }}
        >
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={label}
            data-testid={testId}
            data-sheet={sheet ? `${sheet.width} ${sheet.height}` : ""}
            data-page={JSON.stringify(page ?? null)}
            data-marks={JSON.stringify(boxes)}
            data-state={
              drawn === key && pageState !== "loading" ? "drawn" : "drawing"
            }
            className="absolute inset-0 size-full"
          />
        </div>
      </div>
      <figcaption
        className="text-muted flex flex-col items-center gap-2 text-center text-xs leading-relaxed"
        style={{ minHeight: stampCaptionPx(pageCount) }}
      >
        {pageState === "failed" && (
          <span>
            The page itself could not be drawn, so the marks are shown on a
            blank sheet of the same size.
          </span>
        )}
        {children}
      </figcaption>
    </figure>
  );
}
