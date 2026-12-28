"use client";

import { useEffect, useRef } from "react";
import { boxOnSheet } from "@/lib/pdf/form-preview";
import type { FieldPlaces } from "@/lib/pdf/field-places";
import type { FieldPlace } from "@/lib/pdf/existing-fields";
import { buttonVariants } from "@/components/ui/button";
import { usePageImageState } from "./use-page-image";

/**
 * Fill Forms' page view (finding forms-3, 2026-12-28): the page a row's box
 * is on, as a reader sees it, with every box of the form drawn and the box
 * of the row in use marked. A press on a box goes to its row. The rows stay
 * the whole tool: nothing is typed here, and a file whose page cannot be
 * drawn is filled as before.
 *
 * One button on the sheet, over the marked box, is the keyboard's way back
 * to the row (packed tick boxes are closer than 24 px, so a button each
 * would be packed targets; `create-forms-preview.tsx` draws its boxes the
 * same way for the same reason). A pointer presses the sheet itself.
 *
 * Fetched when a form is open (`src/deploy/lazy-chunks.test.ts`).
 */
export const FILL_FORMS_PAGE_CHUNK = "pdfxyz:lazy:fill-forms-page";

/** Both at least 4.5:1 on the white page; the marked box is thicker too. */
const INK = { active: "#1d4ed8", other: "#334155" } as const;

/** How far from a box (points) a press still means that box. */
const NEAR = 10;

/** The box a press at `at` means: the smallest one it is in, else the nearest. */
export function boxAt<T extends FieldPlace>(
  boxes: readonly T[],
  at: { x: number; y: number },
): T | null {
  let best: T | null = null;
  let score = Infinity;
  for (const b of boxes) {
    const dx = Math.max(b.x - at.x, 0, at.x - b.x - b.width);
    const dy = Math.max(b.y - at.y, 0, at.y - b.y - b.height);
    const away = Math.hypot(dx, dy);
    if (away > NEAR) continue;
    // Any box it is in comes before any box it is beside.
    const s = away === 0 ? b.width * b.height * 1e-9 : 1 + away;
    if (s < score) {
      score = s;
      best = b;
    }
  }
  return best;
}

export interface FillFormsPageProps {
  bytes: Uint8Array;
  places: FieldPlaces;
  labels: Readonly<Record<string, string>>;
  /** The field whose row is in use. */
  active: string | null;
  /** The page shown, 1-based. */
  page: number;
  onPage: (page: number) => void;
  /** Go to a field's row. */
  onGoTo: (name: string) => void;
  /** Counts the times a row asked to be shown here: the focus comes along. */
  asked: number;
}

export function FillFormsPage({
  bytes,
  places,
  labels,
  active,
  page,
  onPage,
  onGoTo,
  asked,
}: FillFormsPageProps) {
  const image = usePageImageState(bytes, page - 1, 360);
  const button = useRef<HTMLButtonElement | null>(null);
  const seen = useRef(asked);
  useEffect(() => {
    if (seen.current === asked) return;
    seen.current = asked;
    button.current?.focus({ preventScroll: true });
    button.current?.scrollIntoView?.({ block: "center" });
  }, [asked]);

  const size = places.sizes[page - 1];
  if (!size) return null;
  const boxes = places.fields.flatMap((f) =>
    f.kind === "other"
      ? []
      : f.places
          .filter((p) => p.page === page)
          .map((p) => ({ ...p, name: f.name })),
  );
  const marked = boxes.find((b) => b.name === active) ?? null;
  const pct = (share: number) => `${share * 100}%`;
  const pages = [
    ...new Set(
      places.fields.flatMap((f) =>
        f.kind === "other" ? [] : f.places.map((p) => p.page),
      ),
    ),
  ].sort((a, b) => a - b);
  const before = pages.filter((p) => p < page).at(-1);
  const after = pages.find((p) => p > page);

  return (
    <figure className="flex flex-col gap-2" data-chunk={FILL_FORMS_PAGE_CHUNK}>
      <div
        data-testid="fill-forms-page"
        className="rounded-sheet relative w-full overflow-hidden bg-white shadow-md ring-1 ring-black/10"
        style={{
          aspectRatio: `${size.width} / ${size.height}`,
          cursor: "pointer",
        }}
        onClick={(event) => {
          // The button's own press, from the keyboard, is not a place.
          if (event.detail === 0) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          const hit = boxAt(boxes, {
            x: ((event.clientX - rect.left) / rect.width) * size.width,
            y: (1 - (event.clientY - rect.top) / rect.height) * size.height,
          });
          if (hit) onGoTo(hit.name);
        }}
      >
        {image.image && (
          // eslint-disable-next-line @next/next/no-img-element -- a blob: URL of a local render
          <img
            src={image.image.url}
            alt={image.image.note ?? ""}
            draggable={false}
            className="absolute inset-0 size-full"
          />
        )}
        {boxes.map((b, i) => {
          const s = boxOnSheet(b, size);
          const on = b.name === active;
          const ink = on ? INK.active : INK.other;
          return (
            <span
              key={i}
              aria-hidden
              data-box-of={b.name}
              data-active={on || undefined}
              className="rounded-tag absolute"
              style={{
                left: pct(s.left),
                bottom: pct(s.bottom),
                width: pct(s.width),
                height: pct(s.height),
                border: `${on ? 2 : 1}px ${on ? "solid" : "dashed"} ${ink}`,
                background: `${ink}${on ? "33" : "0f"}`,
                pointerEvents: "none",
              }}
            />
          );
        })}
        {marked &&
          (() => {
            const s = boxOnSheet(marked, size);
            return (
              <button
                ref={button}
                type="button"
                aria-label={`${labels[marked.name] ?? marked.name}: go to its answer in the list`}
                className="rounded-tag focus-visible:ring-accent/50 absolute outline-none focus-visible:ring-2"
                style={{
                  left: `calc(${pct(s.left)} + (${pct(s.width)} - max(${pct(s.width)}, 24px)) / 2)`,
                  bottom: `calc(${pct(s.bottom)} + (${pct(s.height)} - max(${pct(s.height)}, 24px)) / 2)`,
                  width: `max(${pct(s.width)}, 24px)`,
                  height: `max(${pct(s.height)}, 24px)`,
                  background: "transparent",
                  border: 0,
                  padding: 0,
                }}
                onClick={(event) => {
                  if (event.detail === 0) onGoTo(marked.name);
                }}
              />
            );
          })()}
      </div>
      <figcaption className="text-muted text-xs leading-relaxed">
        Page {page} of {places.sizes.length}. Press a box to go to its answer in
        the list.
        {image.state === "failed" &&
          " The page itself could not be drawn, so the boxes are shown on a blank sheet."}
      </figcaption>
      {pages.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {[
            { to: before, words: "Previous page" },
            { to: after, words: "Next page" },
          ].map(({ to, words }) => (
            <button
              key={words}
              type="button"
              aria-disabled={to === undefined || undefined}
              onClick={() => to !== undefined && onPage(to)}
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              {words}
            </button>
          ))}
        </div>
      )}
    </figure>
  );
}
