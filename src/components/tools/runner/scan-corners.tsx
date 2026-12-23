"use client";

/**
 * Scan to PDF's corner editor (audit scan-to-pdf#1): one photo, large, with a
 * handle on each corner of the page in it. Apply crops the page to them and
 * straightens it (`@/lib/pdf/scan-perspective`). It opens on the corners the
 * page already has, else on a suggestion (`@/lib/pdf/scan-page-edges`), else
 * on the whole photo; a suggestion changes nothing until Apply is pressed.
 *
 * The photo is shown as the page is: upright and with the page's quarter
 * turns, so "top left" is what the reader sees as top left. The corners are
 * handed back as places on the photo before those turns.
 *
 * Loaded with next/dynamic when first opened (`scan-runner.tsx`): a scan that
 * is never cropped does not fetch it. A native `<dialog>`, like the page zoom
 * (`./page-zoom-dialog`): the focus trap is the browser's own. A press on the
 * backdrop does not close it, because a drag may end there.
 */
/* eslint-disable @next/next/no-img-element -- the photo is an in-tab data URL */
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import {
  context2d,
  drawTurned,
  photoThumbnail,
  type QuarterTurns,
} from "@/lib/pdf/scan-browser";
import {
  WHOLE_PHOTO,
  isUsableCorners,
  isWholePhoto,
  turnCorners,
  type ScanCorners,
  type ScanPoint,
} from "@/lib/pdf/scan-perspective";
import { suggestCorners } from "@/lib/pdf/scan-page-edges";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ChipButton } from "./runner-kit";
import {
  CORNERS_APPLY_LABEL,
  CORNERS_FOUND,
  CORNERS_HINT,
  CORNERS_KEPT,
  CORNERS_LABEL,
  CORNERS_NOT_FOUND,
  CORNERS_REFUSED,
  CORNERS_SUGGEST_LABEL,
  CORNERS_WHOLE_LABEL,
  CORNER_NAMES,
} from "./scan-corners-copy";

/** The photo's long side here, in pixels, and the copy the search reads. */
const VIEW_SIDE_PX = 1200;
/** This chunk's marker in the build: `src/deploy/lazy-chunks.test.ts`. */
export const SCAN_CORNERS_CHUNK = "pdfxyz:lazy:scan-corners";
const SEARCH_SIDE_PX = 320;
/** Half a handle: the photo is inset by it, so no handle leaves the box. */
const HANDLE_HALF_PX = 22;
/** One arrow press, as a share of the photo; ten times it with Shift. */
const STEP = 0.002;

interface Shown {
  url: string;
  width: number;
  height: number;
  suggestion: ScanCorners | null;
}

async function readPhoto(file: Blob, turns: QuarterTurns): Promise<Shown> {
  const bitmap = await photoThumbnail(file, VIEW_SIDE_PX);
  try {
    const canvas = drawTurned(bitmap, turns, VIEW_SIDE_PX);
    const small = drawTurned(canvas, 0, SEARCH_SIDE_PX);
    const { data } = context2d(small).getImageData(
      0,
      0,
      small.width,
      small.height,
    );
    return {
      url: canvas.toDataURL("image/jpeg", 0.85),
      width: canvas.width,
      height: canvas.height,
      suggestion: suggestCorners(data, small.width, small.height),
    };
  } finally {
    bitmap.close();
  }
}

const percent = (v: number) => `${Math.round(v * 100)}%`;
const clamp = (v: number) => Math.min(1, Math.max(0, v));

export function ScanCorners({
  file,
  page,
  turns,
  corners,
  onApply,
  onClose,
}: {
  file: File;
  /** "page 2", for the heading. */
  page: string;
  turns: QuarterTurns;
  corners?: ScanCorners;
  /** The page's corners; undefined is the whole photo. */
  onApply: (corners: ScanCorners | undefined) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const hintId = useId();
  const [photo, setPhoto] = useState<Shown | null>(null);
  const [failed, setFailed] = useState(false);
  const [shape, setShape] = useState<ScanCorners>(WHOLE_PHOTO);
  const [said, setSaid] = useState("");
  // The handle in hand, by pointer or by focus: drawn filled.
  const [held, setHeld] = useState<number | null>(null);
  const dragRef = useRef<{ x: number; y: number; from: ScanPoint } | null>(
    null,
  );
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    let live = true;
    readPhoto(file, turns).then(
      (read) => {
        if (!live) return;
        setPhoto(read);
        if (isUsableCorners(corners)) {
          setShape(turnCorners(corners, turns));
          setSaid(CORNERS_KEPT);
        } else {
          setShape(read.suggestion ?? WHOLE_PHOTO);
          setSaid(read.suggestion ? CORNERS_FOUND : CORNERS_NOT_FOUND);
        }
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
    // Opened for one page as it is: it is mounted afresh for the next.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    const onDialogClose = () => closeRef.current();
    dialog.addEventListener("close", onDialogClose);
    return () => {
      dialog.removeEventListener("close", onDialogClose);
      if (dialog.open && typeof dialog.close === "function") dialog.close();
      opener?.focus({ preventScroll: true });
    };
  }, []);

  /** Move one corner; a move that leaves no page is not made. */
  const place = (index: number, to: ScanPoint, speak: boolean) => {
    const at = { x: clamp(to.x), y: clamp(to.y) };
    const next = shape.map((p, i) =>
      i === index ? at : p,
    ) as unknown as ScanCorners;
    if (!isUsableCorners(next)) {
      setSaid(CORNERS_REFUSED);
      return;
    }
    setShape(next);
    setSaid(
      speak
        ? `${CORNER_NAMES[index]}: ${percent(at.x)} from the left, ${percent(at.y)} from the top.`
        : "",
    );
  };

  const outline = shape.map((p) => `${p.x * 100},${p.y * 100}`).join(" ");
  const all = (next: ScanCorners, words: string) => {
    setShape(next);
    setSaid(words);
  };

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={headingId}
      data-scan-corners={SCAN_CORNERS_CHUNK}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
      className={cn(
        "bg-panel text-fg border-line shadow-lift m-auto border p-0",
        "max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:border-0",
        "sm:rounded-panel sm:w-[48rem] sm:max-w-[calc(100vw-2rem)]",
        "backdrop:bg-scrim",
      )}
    >
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 id={headingId} className="text-sm font-semibold">
            {CORNERS_LABEL} {page}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="border-line text-muted hover:text-fg rounded-ctl grid h-11 w-11 place-items-center border"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <p id={hintId} className="text-muted text-xs">
          {CORNERS_HINT}
        </p>
        <div className="bg-wash rounded-panel grid place-items-center">
          {photo ? (
            <div
              ref={frameRef}
              className="relative"
              style={{ margin: HANDLE_HALF_PX }}
            >
              <img
                src={photo.url}
                width={photo.width}
                height={photo.height}
                alt={`The photo of ${page}`}
                draggable={false}
                className="block h-auto w-auto max-w-full select-none"
                style={{ maxHeight: "max(9rem, calc(100dvh - 23rem))" }}
              />
              <svg
                aria-hidden
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 size-full"
              >
                <path
                  d={`M0 0H100V100H0Z M${outline.replaceAll(" ", " L")}Z`}
                  fill="#000"
                  fillOpacity={0.45}
                  fillRule="evenodd"
                />
                {/* Dark under light: seen on white paper and on a dark desk. */}
                {(
                  [
                    ["#0f172a", 4],
                    ["#fff", 2],
                  ] as const
                ).map(([stroke, width]) => (
                  <polygon
                    key={stroke}
                    points={outline}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={width}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </svg>
              {shape.map((p, i) => (
                <button
                  key={CORNER_NAMES[i]}
                  type="button"
                  aria-label={CORNER_NAMES[i]}
                  aria-describedby={hintId}
                  data-corner={i}
                  className="absolute grid h-11 w-11 place-items-center rounded-full"
                  style={{
                    left: `${p.x * 100}%`,
                    top: `${p.y * 100}%`,
                    transform: "translate(-50%, -50%)",
                    touchAction: "none",
                    cursor: "move",
                  }}
                  onFocus={() => setHeld(i)}
                  onBlur={() => setHeld(null)}
                  onPointerDown={(event) => {
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                    dragRef.current = {
                      x: event.clientX,
                      y: event.clientY,
                      from: p,
                    };
                    setHeld(i);
                  }}
                  onPointerMove={(event) => {
                    const drag = dragRef.current;
                    const box = frameRef.current?.getBoundingClientRect();
                    if (!drag || !box?.width || !box.height) return;
                    // By how far the pointer moved, not where it is: a thumb
                    // that lands beside the corner does not make it jump.
                    place(
                      i,
                      {
                        x: drag.from.x + (event.clientX - drag.x) / box.width,
                        y: drag.from.y + (event.clientY - drag.y) / box.height,
                      },
                      false,
                    );
                  }}
                  onPointerUp={() => {
                    dragRef.current = null;
                  }}
                  onPointerCancel={() => {
                    dragRef.current = null;
                  }}
                  onKeyDown={(event) => {
                    const step = STEP * (event.shiftKey ? 10 : 1);
                    const [dx, dy] = {
                      ArrowLeft: [-step, 0],
                      ArrowRight: [step, 0],
                      ArrowUp: [0, -step],
                      ArrowDown: [0, step],
                    }[event.key] ?? [0, 0];
                    if (!dx && !dy) return;
                    event.preventDefault();
                    place(i, { x: p.x + dx!, y: p.y + dy! }, true);
                  }}
                >
                  {/* Hollow, so the paper's corner shows through it. */}
                  <span
                    aria-hidden
                    className="size-5 rounded-full"
                    style={{
                      border: "3px solid #fff",
                      boxShadow: "0 0 0 2px #0f172a, inset 0 0 0 1px #0f172a",
                      backgroundColor:
                        held === i ? "rgb(255 255 255 / 0.6)" : "transparent",
                    }}
                  />
                </button>
              ))}
            </div>
          ) : (
            <p className="text-muted p-4 text-sm">
              {failed
                ? "This photo could not be opened here. Remove the page and add the photo again."
                : "Opening the photo…"}
            </p>
          )}
        </div>
        <p role="status" className="text-muted min-h-8 text-xs">
          {said}
        </p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <ChipButton disabled={!photo} onClick={() => all(WHOLE_PHOTO, "")}>
              {CORNERS_WHOLE_LABEL}
            </ChipButton>
            {photo?.suggestion && (
              <ChipButton onClick={() => all(photo.suggestion!, CORNERS_FOUND)}>
                {CORNERS_SUGGEST_LABEL}
              </ChipButton>
            )}
          </div>
          <button
            type="button"
            aria-disabled={!photo || undefined}
            onClick={() => {
              if (!photo) return;
              const kept = turnCorners(shape, (4 - turns) % 4);
              onApply(isWholePhoto(kept) ? undefined : kept);
            }}
            className={buttonVariants({ variant: "primary", size: "lg" })}
          >
            {CORNERS_APPLY_LABEL}
          </button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
