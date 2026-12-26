"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Eraser, Undo2 } from "lucide-react";
import type { ImageSignature } from "@/lib/pdf/signature";
import { ChipButton } from "./runner-kit";
import { canvasPixels, signatureFromPixels } from "./signature-bitmap";
import { SIGNATURE_INKS, tintInk } from "@/lib/pdf/editor/signature-ink";
import { cn } from "@/lib/utils";

/**
 * A lightweight, SSR-safe canvas signature pad. Strokes are dark ink drawn on a
 * transparent canvas — the light card behind it only makes them visible on
 * screen — so the exported PNG overlays cleanly onto a PDF page. After each
 * stroke ends the drawing is cropped to its ink (`signature-image.ts`), so the
 * Size control sizes the signature and not the pad, encoded, and handed to
 * `onChange`; an empty pad reports `null`.
 *
 * `ink` (audit sign-pdf#2) is the stroke colour. The exported pixels are
 * tinted to it (`tintInk`), and a change of ink recolours what is already
 * drawn, on screen and in the export alike.
 *
 * One finger draws at a time (a palm laid down beside it adds nothing), a tap
 * leaves a dot (the dot of an i left no ink until 2026-12-26), and a stroke
 * that runs off the pad goes on when it comes back.
 */

/**
 * The pad's own pixels: the same on a phone and on a computer, however wide it
 * is shown. Three times the 520 x 180 it had until 2026-12-26, when a
 * signature that went into a document or was downloaded came out a few hundred
 * pixels wide and blurred on a phone's screen or on paper.
 */
export const PAD_WIDTH = 1560;
export const PAD_HEIGHT = 540;
const STROKE_WIDTH = 7.5;

type Point = { x: number; y: number };

export function SignaturePad({
  onChange,
  className,
  ink = SIGNATURE_INKS[0].hex,
}: {
  onChange: (signature: ImageSignature | null) => void;
  className?: string;
  ink?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // The pointer that is drawing: any other is ignored until it is lifted.
  const drawingRef = useRef<{ pointer: number } | null>(null);
  // What is drawn, stroke by stroke, so the last one can be taken back.
  const strokesRef = useRef<Point[][]>([]);
  // Exports are async; only the latest one may report, or a slow encode of an
  // earlier stroke could overwrite the finished drawing.
  const exportSeq = useRef(0);
  const [hasInk, setHasInk] = useState(false);

  const context = useCallback((): CanvasRenderingContext2D | null => {
    const canvas = canvasRef.current;
    return canvas ? canvas.getContext("2d") : null;
  }, []);

  const inkRef = useRef(ink);

  // Configure the stroke look once the canvas is mounted (client only).
  useEffect(() => {
    const ctx = context();
    if (!ctx) return;
    ctx.strokeStyle = inkRef.current;
    ctx.lineWidth = STROKE_WIDTH;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
  }, [context]);

  // Map a pointer event to backing-store coordinates — the canvas renders
  // responsively, so the CSS box and the fixed backing size differ.
  const pointOf = useCallback((event: { clientX: number; clientY: number }) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY,
    };
  }, []);

  const exportInk = useCallback(() => {
    const seq = ++exportSeq.current;
    const canvas = canvasRef.current;
    const pixels =
      canvas && strokesRef.current.length > 0 ? canvasPixels(canvas) : null;
    if (!pixels) {
      onChange(null);
      return;
    }
    void signatureFromPixels(tintInk(pixels, inkRef.current), {
      removeBackground: false,
    })
      .catch(() => null)
      .then((signature) => {
        if (seq === exportSeq.current) onChange(signature);
      });
  }, [onChange]);

  // A new ink: new strokes take it, and what is drawn is recoloured in place
  // (keeping each pixel's alpha) and exported again.
  useEffect(() => {
    if (inkRef.current === ink) return;
    inkRef.current = ink;
    const canvas = canvasRef.current;
    const ctx = context();
    if (!canvas || !ctx) return;
    ctx.strokeStyle = ink;
    if (strokesRef.current.length === 0) return;
    ctx.save();
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = ink;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
    exportInk();
  }, [ink, context, exportInk]);

  /** Ink from one point to the next; a point on itself is a dot. */
  const line = (ctx: CanvasRenderingContext2D, from: Point, to: Point) => {
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    // A canvas draws nothing for a line of no length.
    ctx.lineTo(to.x === from.x ? to.x + 0.01 : to.x, to.y);
    ctx.stroke();
  };

  const startStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const ctx = context();
    // Another finger, or a mouse button that is not the main one.
    if (!ctx || drawingRef.current || event.button > 0) return;
    event.preventDefault();
    drawingRef.current = { pointer: event.pointerId };
    // A mouse that leaves the pad keeps drawing, as a finger does by itself.
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // The pointer is gone already: the stroke ends with its next event.
    }
    const at = pointOf(event);
    strokesRef.current.push([at]);
    line(ctx, at, at);
    setHasInk(true);
  };

  const extendStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (drawingRef.current?.pointer !== event.pointerId) return;
    const ctx = context();
    const stroke = strokesRef.current.at(-1);
    if (!ctx || !stroke) return;
    // Every place the pointer was at since the last event: a quick stroke is
    // a curve and not a few straight lines.
    const seen = event.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const each of seen.length > 0 ? seen : [event]) {
      const to = pointOf(each);
      line(ctx, stroke.at(-1)!, to);
      stroke.push(to);
    }
  };

  const endStroke = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (drawingRef.current?.pointer !== event.pointerId) return;
    drawingRef.current = null;
    exportInk();
  };

  /** Keep the first `count` strokes, on screen and in what is handed on. */
  const keepStrokes = (count: number) => {
    const canvas = canvasRef.current;
    const ctx = context();
    if (!canvas || !ctx) return;
    drawingRef.current = null;
    strokesRef.current = strokesRef.current.slice(0, count);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const stroke of strokesRef.current)
      stroke.forEach((to, i) => line(ctx, stroke[Math.max(0, i - 1)]!, to));
    setHasInk(count > 0);
    exportInk();
  };

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="border-line rounded-panel relative overflow-hidden border bg-white">
        <canvas
          ref={canvasRef}
          width={PAD_WIDTH}
          height={PAD_HEIGHT}
          aria-label="Signature drawing area"
          onPointerDown={startStroke}
          onPointerMove={extendStroke}
          onPointerUp={endStroke}
          onPointerCancel={endStroke}
          onPointerLeave={endStroke}
          className="block aspect-[26/9] w-full cursor-crosshair [touch-action:none] select-none"
        />
        <span
          className="pointer-events-none absolute inset-x-8 bottom-10 h-px bg-slate-300"
          aria-hidden
        />
        {!hasInk && (
          <span className="text-muted pointer-events-none absolute inset-x-0 bottom-3 text-center text-xs">
            Draw your signature above
          </span>
        )}
      </div>
      <div className="flex items-center justify-end gap-2">
        <p className="text-muted mr-auto text-xs">
          With a keyboard, use Type instead.
        </p>
        <ChipButton
          onClick={() => keepStrokes(strokesRef.current.length - 1)}
          disabled={!hasInk}
          title="Undo the last stroke"
        >
          <Undo2 className="size-3.5" aria-hidden />
          Undo
        </ChipButton>
        <ChipButton
          onClick={() => keepStrokes(0)}
          disabled={!hasInk}
          title="Clear signature"
        >
          <Eraser className="size-3.5" aria-hidden />
          Clear
        </ChipButton>
      </div>
    </div>
  );
}
