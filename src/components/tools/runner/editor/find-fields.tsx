"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { detectFormFields } from "@/lib/pdf/form-detect-read";
import {
  FOUND_MISSES,
  PAGES_CHANGED,
  addWords,
  foundWords,
  namesSignature,
  placedDrafts,
  rowWords,
  stillFree,
  suggestionsFrom,
  toFieldObjects,
  turnsOf,
  type FoundField,
} from "@/lib/pdf/editor/found-fields";
import type { ExportFrame } from "@/lib/pdf/editor/geometry";
import {
  newObjectId,
  type EditorObject,
  type FieldObject,
  type Rect,
} from "@/lib/pdf/editor/model";
import type { PageRef } from "@/lib/pdf/editor/pages";
import { cn } from "@/lib/utils";
import { errorMessage, Spinner } from "../runner-kit";

/**
 * The editor's "Find fields" (audit edit-pdf#5, 2026-12-26): it looks for the
 * blanks of a flat form, outlines what it would suggest on the pages and lists
 * it, all ticked. NOTHING IS A FIELD until Add is pressed, and then all of
 * them are one step to undo. The finder is Create Fillable Forms' own
 * (`form-detect-read.ts`); that tool's panel edits builder cards, so this one
 * shares none of it.
 *
 * Fetched when the button is pressed, with the finder. `src/deploy/lazy-chunks.test.ts`
 * holds {@link FIND_FIELDS_CHUNK} off every first load and bounds the fetch.
 */
export const FIND_FIELDS_CHUNK = "pdfxyz:lazy:editor-find-fields";

/** What a run found, held by the editor: the pages draw it too. */
export interface Found {
  /** The page list it was made under. It is of no use to another. */
  for: readonly PageRef[];
  list: FoundField[];
  /** What the search did, line by line. */
  words: string[];
  /** The keys that were unticked. */
  off: ReadonlySet<string>;
  /** The row last looked at. */
  at: string | null;
  Outlines: typeof FoundOutlines;
}

type Run =
  | { status: "running"; done: number; total: number }
  | { status: "stopped" }
  | { status: "failed"; message: string }
  | { status: "done" };

/** The reader, behind a seam: pdf.js cannot open a worker in jsdom. */
export const findDeps = { detect: detectFormFields };

type BoundsOf = (obj: EditorObject) => Rect;

const flip = (off: ReadonlySet<string>, keys: string[], on: boolean) => {
  const next = new Set(off);
  for (const k of keys)
    if (on) next.delete(k);
    else next.add(k);
  return next;
};

export function FindFields({
  place,
  bytes,
  pages,
  frames,
  objects,
  boundsOf,
  takenNames,
  found,
  onFound,
  onShow,
  onAdd,
  onClose,
}: {
  /** In a phone's dock, above the pages, or in the column beside them. */
  place: "dock" | "above" | "beside";
  bytes: Uint8Array;
  pages: readonly PageRef[];
  frames: readonly ExportFrame[];
  objects: readonly EditorObject[];
  boundsOf: BoundsOf;
  /** The form's field names, the file's and the editor's. */
  takenNames: () => ReadonlySet<string>;
  found: Found | null;
  onFound: (found: Found | null) => void;
  /** Bring this place into view. */
  onShow: (field: FoundField) => void;
  onAdd: (fields: FieldObject[]) => void;
  onClose: () => void;
}) {
  // The window's width moves this panel to another place, where it is mounted
  // again: what was found, and unticked, is still there.
  const [kept] = useState(found !== null);
  const [run, setRun] = useState<Run>(
    kept ? { status: "done" } : { status: "running", done: 0, total: 0 },
  );
  // Each search, and the page list it reads.
  const [search, setSearch] = useState({
    n: 0,
    pages: found?.for ?? pages,
  });
  const stop = useRef<AbortController | null>(null);
  // Cancel can be pressed before the effect below has started the search.
  const stopped = useRef(kept);
  const root = useRef<HTMLElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const latest = useRef({ pages, frames, objects, boundsOf, onFound });
  useEffect(() => {
    latest.current = { pages, frames, objects, boundsOf, onFound };
  });

  useEffect(() => {
    if (stopped.current) return;
    const controller = new AbortController();
    stop.current = controller;
    const { signal } = controller;
    const at = latest.current;
    findDeps
      .detect(bytes, {
        signal,
        turn: turnsOf(at.pages),
        signatures: namesSignature,
        drafts: placedDrafts(at.objects, at.pages, at.frames, at.boundsOf),
        onPage: (done, total) => {
          if (!signal.aborted) setRun({ status: "running", done, total });
        },
      })
      .then(
        (report) => {
          if (signal.aborted) return;
          const list = suggestionsFrom(report, at.pages, at.frames);
          setRun({ status: "done" });
          latest.current.onFound({
            for: at.pages,
            list,
            words: foundWords(report, at.pages, list),
            off: new Set(),
            at: null,
            Outlines: FoundOutlines,
          });
        },
        (err: unknown) => {
          if (!signal.aborted)
            setRun({ status: "failed", message: errorMessage(err) });
        },
      );
    return () => controller.abort();
  }, [bytes, search]);

  // The pages moved under it: what it reads, or has read, is of the old list.
  const stale = search.pages !== pages;
  useEffect(() => {
    if (stale) stop.current?.abort();
  }, [stale]);

  // The end of a search is read out from its first line, unless the visitor
  // went on to do something else meanwhile.
  const ended = stale || run.status !== "running";
  useEffect(() => {
    if (!ended) return;
    const active = document.activeElement;
    if (
      !active ||
      active === document.body ||
      root.current?.contains(active) ||
      active.closest("[data-find-fields-button]")
    )
      summary.current?.focus({ preventScroll: true });
  }, [ended]);

  const again = () => {
    stopped.current = false;
    onFound(null);
    setRun({ status: "running", done: 0, total: 0 });
    setSearch((s) => ({ n: s.n + 1, pages }));
  };

  const list = useMemo(
    () =>
      found && found.for === pages
        ? stillFree(found.list, objects, boundsOf)
        : [],
    [found, pages, objects, boundsOf],
  );
  const chosen = list.filter((f) => !found!.off.has(f.key));
  const byPage = new Map<number, FoundField[]>();
  for (const f of list) byPage.set(f.page, [...(byPage.get(f.page) ?? []), f]);
  const tick = (keys: string[], on: boolean) =>
    found && onFound({ ...found, off: flip(found.off, keys, on) });
  const show = (f: FoundField) => {
    if (found && found.at !== f.key) onFound({ ...found, at: f.key });
    onShow(f);
  };

  return (
    <section
      ref={root}
      role="region"
      aria-label="Find fields"
      data-find-fields={FIND_FIELDS_CHUNK}
      className={cn(
        "border-line bg-panel flex flex-col gap-2 border p-3",
        place === "dock"
          ? "rounded-t-panel mx-1 max-h-[45dvh] border-b-0 shadow-lg"
          : "rounded-panel max-h-[45dvh]",
      )}
      // Beside the pages it is as tall as they are.
      style={
        place === "beside" ? { maxHeight: "min(76vh, 1100px)" } : undefined
      }
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-fg text-sm font-semibold">Find fields</h3>
        <button
          type="button"
          aria-label="Close Find fields"
          title="Close (Esc)"
          onClick={onClose}
          className="text-muted hover:text-fg rounded-ctl tap inline-flex size-9 shrink-0 items-center justify-center"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>

      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
        <div
          ref={summary}
          // With no tick box below, this is what the keyboard scrolls by.
          tabIndex={list.length > 0 ? -1 : 0}
          data-find-fields-summary=""
          className={cn(
            "text-muted flex flex-col gap-1 text-xs leading-relaxed",
            list.length > 0 && "outline-none",
          )}
        >
          {stale ? (
            <p>{PAGES_CHANGED}</p>
          ) : run.status === "running" ? (
            <p className="flex items-center gap-2">
              <Spinner />
              {run.total > 0
                ? `Looking at page ${Math.min(run.done + 1, run.total)} of ${run.total}…`
                : "Looking at the pages…"}
            </p>
          ) : run.status === "stopped" ? (
            <p>Stopped. Nothing was added.</p>
          ) : run.status === "failed" ? (
            <p className="text-err">{run.message}</p>
          ) : (
            [...(found?.words ?? []), FOUND_MISSES].map((line) => (
              <p key={line}>{line}</p>
            ))
          )}
        </div>

        {[...byPage].map(([page, rows]) => {
          const on = rows.filter((f) => !found!.off.has(f.key)).length;
          return (
            <div
              key={page}
              role="group"
              aria-label={`Page ${page + 1}`}
              className="flex flex-col gap-1"
            >
              <label className="text-fg tap-row flex min-h-6 items-center gap-2 text-xs font-semibold">
                <input
                  type="checkbox"
                  checked={on === rows.length}
                  ref={(el) => {
                    if (el) el.indeterminate = on > 0 && on < rows.length;
                  }}
                  onChange={(e) =>
                    tick(
                      rows.map((f) => f.key),
                      e.target.checked,
                    )
                  }
                />
                Page {page + 1}: {on} of {rows.length} ticked
              </label>
              <ul
                className={cn(
                  "grid gap-x-3",
                  place === "above" && "sm:grid-cols-2",
                )}
              >
                {rows.map((f) => (
                  <li
                    key={f.key}
                    data-found-row={f.key}
                    className={cn(
                      "rounded-ctl flex min-h-6 min-w-0 items-center gap-2 px-1",
                      f.key === found!.at && "bg-wash",
                    )}
                  >
                    <label className="tap-row flex items-center">
                      <input
                        type="checkbox"
                        checked={!found!.off.has(f.key)}
                        onFocus={() => show(f)}
                        onChange={(e) => tick([f.key], e.target.checked)}
                      />
                      <span className="sr-only">
                        {rowWords(f)}, page {page + 1}
                      </span>
                    </label>
                    {/* For the pointer: the tick box shows the place too,
                        when the keyboard comes to it. */}
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-hidden
                      title="Show it on the page"
                      onClick={() => show(f)}
                      className="text-muted hover:text-fg tap-row min-w-0 flex-1 text-left text-xs"
                    >
                      {rowWords(f)}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {!stale && run.status === "running" ? (
          <button
            type="button"
            onClick={() => {
              stopped.current = true;
              stop.current?.abort();
              setRun({ status: "stopped" });
            }}
            className={buttonVariants({ variant: "secondary", size: "sm" })}
          >
            Cancel
          </button>
        ) : stale || run.status === "stopped" || run.status === "failed" ? (
          <button
            type="button"
            onClick={again}
            className={buttonVariants({ variant: "secondary", size: "sm" })}
          >
            {run.status === "failed" && !stale
              ? "Try again"
              : "Find fields again"}
          </button>
        ) : (
          list.length > 0 && (
            <button
              type="button"
              aria-disabled={chosen.length === 0 || undefined}
              onClick={() => {
                if (chosen.length > 0)
                  onAdd(toFieldObjects(chosen, takenNames(), newObjectId));
              }}
              className={buttonVariants({ variant: "primary", size: "sm" })}
            >
              {addWords(chosen.length)}
            </button>
          )
        )}
      </div>
    </section>
  );
}

/**
 * One page's suggestions, drawn over it: dotted, dimmed when unticked. They
 * are the list again for the pointer, so a screen reader and Tab are given
 * the list alone.
 */
export function FoundOutlines({
  found,
  page,
  objects,
  boundsOf,
  scale,
  live,
  onFound,
}: {
  found: Found;
  page: number;
  /** What is placed on this page. */
  objects: readonly EditorObject[];
  boundsOf: BoundsOf;
  scale: number;
  /** A press ticks and unticks; else it is for the tool that is chosen. */
  live: boolean;
  onFound: (found: Found) => void;
}) {
  const here = stillFree(
    found.list.filter((f) => f.page === page),
    objects,
    boundsOf,
  );
  return (
    <g aria-hidden pointerEvents={live ? undefined : "none"}>
      {here.map(({ key, rect: r }) => {
        const on = !found.off.has(key);
        // A finger needs more than the box; the next box keeps its middle.
        const reach = 3 / scale;
        return (
          <rect
            key={key}
            data-found-field={key}
            data-on={on}
            x={r.x - reach}
            y={r.y - reach}
            width={r.width + reach * 2}
            height={r.height + reach * 2}
            rx={2 / scale}
            fill="#2563eb"
            fillOpacity={on ? 0.14 : 0.02}
            stroke="#2563eb"
            strokeOpacity={on ? 1 : 0.45}
            strokeWidth={(key === found.at ? 2.5 : 1.5) / scale}
            strokeDasharray={`${0.1 / scale} ${4 / scale}`}
            strokeLinecap="round"
            style={{ cursor: "pointer" }}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() =>
              onFound({ ...found, off: flip(found.off, [key], !on), at: key })
            }
          />
        );
      })}
    </g>
  );
}
