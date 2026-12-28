"use client";

import { RunReason } from "@/components/tools/runner/run-reason";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  CheckSquare,
  Copy,
  Download,
  FlipVertical2,
  Hash,
  RefreshCw,
  Redo2,
  RotateCcw,
  RotateCw,
  Square,
  Trash2,
  Undo2,
} from "lucide-react";
import { organizePages } from "@/lib/pdf/engine";
import { getUprightPageSizes } from "@/lib/pdf/crop";
import { downloadBytes } from "@/lib/pdf/browser";
import { outputName } from "@/lib/pdf/files";
import { buttonVariants } from "@/components/ui/button";
import { formatBytes } from "@/lib/utils";
import {
  ChipButton,
  ErrorNote,
  PreviewStatus,
  ResultPanel,
  RunButton,
  RunnerSection,
  outputFile,
  useAnnouncer,
  useAsyncRun,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import { useUnsavedGuard } from "./use-unsaved-guard";
import { PageTile, TileAction } from "./page-tile";
import { LazyPageZoomDialog, ZoomButton } from "./page-zoom-lazy";
import { FileHeader, SinglePdfRunner } from "./single-pdf-runner";
import { OwnerPasswordDoor } from "./owner-password-door";
import { usePdfThumbnails } from "./use-pdf-thumbnails";
import {
  canRedo,
  canUndo,
  initHistory,
  isDirty,
  organizeReducer,
  sourcePageCount,
  type OrganizeItem,
  type PageSize,
} from "./organize-history";
import {
  EMPTY_SELECTION,
  pruneSelection,
  selectAll,
  selectPage,
  selectedInOrder,
} from "./organize-selection";
import type { LoadedPdf } from "./use-single-pdf";

/** Under the selection buttons while no page is picked (audit organize-pages#3). */
export const SELECT_HINT =
  "No pages selected. Press a page or its select box, or hold Shift for a run of pages.";

/**
 * Shown with the count when the selection holds every page of the document,
 * so Delete is off. It was a title= tooltip only, which keyboard and touch
 * users never see (review of lane w1, finding 7).
 */
const KEEP_A_PAGE_NOTE =
  "Delete is off: the document must keep at least one page.";

/** How a tile and its announcements name an entry: "Page 3", "Blank page". */
function nameOf(item: OrganizeItem, capital = true): string {
  if (item.blank) return capital ? "Blank page" : "blank page";
  return `${capital ? "Page" : "page"} ${item.sourceIndex + 1}`;
}

export function OrganizeRunner() {
  return (
    <OwnerPasswordDoor
      tool="organize-pages"
      toolName="Organize Pages"
      editor={(pdf, reset) => <OrganizeEditor pdf={pdf} onReset={reset} />}
    >
      {(errorAside, editor) => (
        <SinglePdfRunner
          hint="One PDF · reorder, rotate, duplicate, delete, or add blank pages"
          handoffSlug="organize-pages"
          toolName="Organize Pages"
          errorAside={errorAside}
        >
          {editor}
        </SinglePdfRunner>
      )}
    </OwnerPasswordDoor>
  );
}

function OrganizeEditor({
  pdf,
  onReset,
}: {
  pdf: LoadedPdf;
  onReset: () => void;
}) {
  const initial = useMemo<OrganizeItem[]>(
    () =>
      pdf.rotations.map((rotation, i) => ({
        uid: `s${i}`,
        sourceIndex: i,
        rotation,
      })),
    [pdf],
  );

  const [history, dispatch] = useReducer(organizeReducer, initial, initHistory);
  const items = history.present;
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const [grabbedUid, setGrabbedUid] = useState<string | null>(null);
  // The tile whose "Move to position" field is open (audit organize-pages#4),
  // the position typed into it, and why it was refused, if it was.
  const [movingUid, setMovingUid] = useState<string | null>(null);
  const [moveTo, setMoveTo] = useState("");
  const [moveError, setMoveError] = useState<string | null>(null);
  // Multi-select (audit organize-pages#3): the picked pages, by uid. Read
  // through `pruneSelection`, so a page an undo removed is not still picked.
  const [rawSelection, setSelection] = useState(EMPTY_SELECTION);
  const [bulkTo, setBulkTo] = useState("");
  const [bulkError, setBulkError] = useState<string | null>(null);
  // The page whose Move to position button gets focus after the next render:
  // the moved page, or the one whose field was closed.
  const refocusUid = useRef<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const uidRef = useRef(pdf.pageCount);
  // The bytes AND the page count they were built with: the result screen
  // describes the file, not whatever the arrangement became afterwards.
  const { busy, error, result, run, reset } = useAsyncRun<{
    bytes: Uint8Array;
    pageCount: number;
  }>();
  const { announce, node: announcer } = useAnnouncer();
  const { thumbs, rendered, status, capped, eagerCount, requestPage, retry } =
    usePdfThumbnails(pdf.bytes, pdf.pageCount);
  // The enlarged page is the tile's: in the new order, turned as it will be
  // written. Previous / Next walk the new order, not the file's.
  const [zoom, setZoom] = useState<number | null>(null);

  // Every source page's upright size, so an inserted blank can match the tile
  // it goes beside. Read once per file (the editor is keyed by file); the
  // insert buttons wait for it rather than guess a size.
  const [sizes, setSizes] = useState<PageSize[] | null>(null);
  useEffect(() => {
    let alive = true;
    getUprightPageSizes(pdf.bytes)
      .then((read) => {
        if (alive) setSizes(read);
      })
      .catch(() => {
        // Without sizes there is nothing to match, so insert stays disabled.
      });
    return () => {
      alive = false;
    };
  }, [pdf.bytes]);

  const selection = pruneSelection(rawSelection, items);
  const selected = selectedInOrder(selection, items);
  const dirty = isDirty(items, initial);
  useUnsavedGuard(dirty && !result, "your new page order");
  const undoable = canUndo(history);
  const redoable = canRedo(history);

  const doUndo = () => {
    if (!undoable) return;
    dispatch({ type: "undo" });
    announce("Undo.");
  };
  const doRedo = () => {
    if (!redoable) return;
    dispatch({ type: "redo" });
    announce("Redo.");
  };

  // Ctrl/⌘+Z to undo, Ctrl/⌘+Shift+Z or Ctrl+Y to redo — while the editor is
  // on screen and focus isn't in a text field (this editor has none, but guard
  // anyway so the shortcut is safe to own globally). Not on the result screen:
  // the same component renders it, and an undo there rewrote the arrangement
  // under a file that was already built. `dispatch` is stable; we re-bind on
  // `history` changes so canUndo/canRedo read the current timeline.
  //
  // A LAYOUT effect, so the shortcut is unbound in the same commit that
  // draws the result. A passive effect's cleanup ran a task later, and a
  // Ctrl+Z inside that gap undid the arrangement under the built file
  // (`runner-flows.test.tsx`, "pressed the moment the result is drawn").
  const showingResult = result !== null;
  useLayoutEffect(() => {
    if (showingResult) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        if (canUndo(history)) {
          dispatch({ type: "undo" });
          announce("Undo.");
        }
      } else if ((key === "z" && e.shiftKey) || key === "y") {
        e.preventDefault();
        if (canRedo(history)) {
          dispatch({ type: "redo" });
          announce("Redo.");
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [history, announce, showingResult]);

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || to === from) return;
    const item = items[from];
    if (!item) return;
    dispatch({ type: "move", from, to });
    announce(
      `Moved ${nameOf(item, false)} to position ${to + 1} of ${items.length}.`,
    );
  };

  const rotateItem = (index: number) =>
    dispatch({ type: "rotate", index, delta: 90 });

  const duplicateItem = (index: number) => {
    const item = items[index];
    if (!item) return;
    dispatch({ type: "duplicate", index, uid: `d${uidRef.current++}` });
    announce(`Duplicated ${nameOf(item, false)}.`);
  };

  const deleteItem = (index: number) => {
    const item = items[index];
    if (!item || !canDelete(item)) return;
    dispatch({ type: "delete", index });
    announce(`Deleted ${nameOf(item, false)}.`);
  };

  const canDelete = (item: OrganizeItem) =>
    Boolean(item.blank) || sourcePageCount(items) > 1;

  const insertBlank = (index: number, side: "before" | "after") => {
    const item = items[index];
    if (!item || !sizes) return;
    dispatch({
      type: "insertBlank",
      index,
      side,
      uid: `b${uidRef.current++}`,
      sizes,
    });
    announce(`Inserted a blank page ${side} ${nameOf(item, false)}.`);
  };

  const pressSelect = (item: OrganizeItem, mode: "toggle" | "range") => {
    const next = selectPage(selection, items, item.uid, mode);
    setSelection(next);
    const n = next.uids.size;
    announce(
      `${next.uids.has(item.uid) ? "Selected" : "Unselected"} ${nameOf(item, false)}. ${n} page${n === 1 ? "" : "s"} selected.`,
    );
  };
  const count = (n: number) => `${n} page${n === 1 ? "" : "s"}`;
  // Deleting the selection would leave none of the document's own pages.
  const keepsAPage =
    sourcePageCount(items.filter((item) => !selection.uids.has(item.uid))) > 0;
  const rotateSelected = (delta: number) => {
    if (selected.length === 0) return;
    dispatch({ type: "rotateMany", uids: selected, delta });
    announce(
      `Rotated ${count(selected.length)} ${delta > 0 ? "right" : "left"}.`,
    );
  };
  const duplicateSelected = () => {
    if (selected.length === 0) return;
    const newUids: Record<string, string> = {};
    for (const uid of selected) newUids[uid] = `d${uidRef.current++}`;
    dispatch({ type: "duplicateMany", uids: selected, newUids });
    announce(`Duplicated ${count(selected.length)}.`);
  };
  const deleteSelected = () => {
    if (selected.length === 0 || !keepsAPage) return;
    dispatch({ type: "deleteMany", uids: selected });
    announce(`Deleted ${count(selected.length)}.`);
  };
  const moveSelected = (index: number, where: string) => {
    if (selected.length === 0) return;
    dispatch({ type: "moveMany", uids: selected, index });
    announce(`Moved ${count(selected.length)} to ${where}.`);
  };
  const lastBulkPosition = items.length - selected.length + 1;
  const submitBulkMove = () => {
    const to = Number(bulkTo.trim());
    if (!Number.isInteger(to) || to < 1 || to > lastBulkPosition) {
      setBulkError(`Type a position from 1 to ${lastBulkPosition}.`);
      return;
    }
    setBulkError(null);
    setBulkTo("");
    moveSelected(to - 1, `position ${to}`);
  };

  const onHandleKeyDown =
    (item: OrganizeItem, i: number) => (e: React.KeyboardEvent) => {
      const n = items.length;
      const src = nameOf(item, false);
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (grabbedUid === item.uid) {
          setGrabbedUid(null);
          announce(`Dropped ${src} at position ${i + 1} of ${n}.`);
        } else {
          setGrabbedUid(item.uid);
          announce(`Grabbed ${src}. Use arrow keys to move, Enter to drop.`);
        }
        return;
      }
      if (e.key === "Escape") {
        if (grabbedUid === item.uid) {
          e.preventDefault();
          setGrabbedUid(null);
          announce("Move cancelled.");
        }
        return;
      }
      if (grabbedUid !== item.uid) return;

      let target = -1;
      let delta = 0;
      switch (e.key) {
        case "ArrowLeft":
        case "ArrowUp":
          delta = -1;
          break;
        case "ArrowRight":
        case "ArrowDown":
          delta = 1;
          break;
        case "Home":
          target = 0;
          break;
        case "End":
          target = n - 1;
          break;
        default:
          return;
      }
      e.preventDefault();
      if (target >= 0) {
        if (target !== i) {
          dispatch({ type: "moveUidTo", uid: item.uid, index: target });
          announce(`Moved ${src} to position ${target + 1} of ${n}.`);
        }
      } else {
        const to = i + delta;
        if (to >= 0 && to < n) {
          dispatch({ type: "moveUidBy", uid: item.uid, delta });
          announce(`Moved ${src} to position ${to + 1} of ${n}.`);
        }
      }
    };

  // The wanted page is forgotten only once its button has focus, or once the
  // page is gone. It was forgotten on the effect's first run, and a passive
  // effect left over from an earlier render (thumbnails still drawing) could
  // be that run: it read the tile while it still showed the field, found no
  // button, cleared the wish, and focus stayed on <body> (review of lane w1a,
  // 2026-11-28: 3 of 6 runs of organize-move-to.mobile under load). A layout
  // effect also runs in the commit that draws the button, before paint.
  useLayoutEffect(() => {
    const uid = refocusUid.current;
    if (!uid) return;
    const at = items.findIndex((item) => item.uid === uid);
    if (at < 0) {
      refocusUid.current = null;
      return;
    }
    const button = listRef.current?.children[at]?.querySelector<HTMLElement>(
      'button[data-action="move-to"]',
    );
    if (!button) return;
    refocusUid.current = null;
    button.focus();
  });

  const openMoveTo = (item: OrganizeItem) => {
    setMovingUid(item.uid);
    setMoveTo("");
    setMoveError(null);
  };
  const closeMoveTo = (uid: string) => {
    setMovingUid(null);
    setMoveError(null);
    refocusUid.current = uid;
  };
  /** Take the page to the typed position in one step, or say why not. */
  const submitMoveTo = (item: OrganizeItem, from: number) => {
    const n = items.length;
    const to = Number(moveTo.trim());
    if (!Number.isInteger(to) || to < 1 || to > n) {
      setMoveError(`Type a position from 1 to ${n}.`);
      return;
    }
    if (to - 1 !== from) {
      dispatch({ type: "moveUidTo", uid: item.uid, index: to - 1 });
    }
    announce(`Moved ${nameOf(item, false)} to position ${to} of ${n}.`);
    closeMoveTo(item.uid);
  };

  const onRun = () => {
    const plan = items.map(({ sourceIndex, rotation, blank }) =>
      blank ? { sourceIndex, rotation, blank } : { sourceIndex, rotation },
    );
    return run(async () => ({
      bytes: await organizePages(pdf.bytes, plan),
      pageCount: plan.length,
    }));
  };

  if (result) {
    const { bytes, pageCount } = result;
    return (
      <ResultPanel
        title="Pages organized"
        summary={`${pageCount} page${pageCount === 1 ? "" : "s"} in your new order · ${formatBytes(bytes.byteLength)}`}
        onReset={onReset}
        output={outputFile(bytes, outputName(pdf.file.name, "organized"))}
        onAdjust={reset}
        expectedPages={pageCount}
      >
        <button
          type="button"
          onClick={() =>
            downloadBytes(bytes, outputName(pdf.file.name, "organized"))
          }
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download organized PDF
        </button>
      </ResultPanel>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {announcer}
      <FileHeader pdf={pdf} />

      <RunnerSection
        title="Arrange pages"
        aside={
          <span className="text-muted text-xs">
            {items.length} page{items.length === 1 ? "" : "s"} in output
          </span>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <ChipButton
            onClick={doUndo}
            disabled={!undoable}
            title="Undo (Ctrl/⌘+Z)"
          >
            <Undo2 className="size-3.5" aria-hidden />
            Undo
          </ChipButton>
          <ChipButton
            onClick={doRedo}
            disabled={!redoable}
            title="Redo (Ctrl/⌘+Shift+Z)"
          >
            <Redo2 className="size-3.5" aria-hidden />
            Redo
          </ChipButton>
          <span className="bg-wash mx-1 h-4 w-px" aria-hidden />
          <ChipButton
            onClick={() => {
              dispatch({ type: "reverse" });
              announce("Reversed page order.");
            }}
          >
            <FlipVertical2 className="size-3.5" aria-hidden />
            Reverse
          </ChipButton>
          <ChipButton
            onClick={() => {
              dispatch({ type: "reset", items: initial });
              setGrabbedUid(null);
              announce("Reset to the original order.");
            }}
            disabled={!dirty}
          >
            <RefreshCw className="size-3.5" aria-hidden />
            Reset
          </ChipButton>
          <span className="bg-wash mx-1 h-4 w-px" aria-hidden />
          <ChipButton
            onClick={() => {
              setSelection(selectAll(items));
              announce(`All ${count(items.length)} selected.`);
            }}
            disabled={selected.length === items.length}
          >
            <CheckSquare className="size-3.5" aria-hidden />
            Select all
          </ChipButton>
          <ChipButton
            onClick={() => {
              setSelection(EMPTY_SELECTION);
              announce("Selection cleared.");
            }}
            disabled={selected.length === 0}
          >
            <Square className="size-3.5" aria-hidden />
            Clear selection
          </ChipButton>
        </div>
        {/* Always drawn, so its buttons do not jump in under the pointer and
            focus is not lost when a delete empties the selection. */}
        <div
          role="group"
          aria-label="Selected pages"
          className="flex flex-wrap items-center gap-2"
        >
          <span className="text-muted text-xs" aria-live="polite">
            {selected.length === 0
              ? SELECT_HINT
              : keepsAPage
                ? `${count(selected.length)} selected`
                : `${count(selected.length)} selected. ${KEEP_A_PAGE_NOTE}`}
          </span>
          <ChipButton
            onClick={() => rotateSelected(-90)}
            disabled={selected.length === 0}
          >
            <RotateCcw className="size-3.5" aria-hidden />
            Rotate left
          </ChipButton>
          <ChipButton
            onClick={() => rotateSelected(90)}
            disabled={selected.length === 0}
          >
            <RotateCw className="size-3.5" aria-hidden />
            Rotate right
          </ChipButton>
          <ChipButton
            onClick={duplicateSelected}
            disabled={selected.length === 0}
          >
            <Copy className="size-3.5" aria-hidden />
            Duplicate
          </ChipButton>
          <ChipButton
            onClick={deleteSelected}
            disabled={selected.length === 0 || !keepsAPage}
          >
            <Trash2 className="size-3.5" aria-hidden />
            Delete
          </ChipButton>
          <ChipButton
            onClick={() => moveSelected(0, "the start")}
            disabled={selected.length === 0}
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            Move to start
          </ChipButton>
          <ChipButton
            onClick={() => moveSelected(Number.MAX_SAFE_INTEGER, "the end")}
            disabled={selected.length === 0}
          >
            <ArrowRight className="size-3.5" aria-hidden />
            Move to end
          </ChipButton>
          <form
            className="flex flex-wrap items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              submitBulkMove();
            }}
          >
            <label htmlFor="organize-bulk-move" className="sr-only">
              {`Move the selected pages to position, 1 to ${lastBulkPosition}`}
            </label>
            <input
              id="organize-bulk-move"
              type="number"
              inputMode="numeric"
              min={1}
              max={lastBulkPosition}
              step={1}
              value={bulkTo}
              placeholder="Position"
              readOnly={selected.length === 0}
              aria-invalid={bulkError ? true : undefined}
              aria-describedby={bulkError ? "organize-bulk-error" : undefined}
              onChange={(event) => {
                setBulkTo(event.target.value);
                setBulkError(null);
              }}
              className="border-line text-fg focus:border-accent/40 focus:ring-accent/50 bg-canvas rounded-ctl tnum w-20 shrink-0 border px-2 py-1 text-right text-xs transition outline-none focus:ring-2"
            />
            <ChipButton
              onClick={submitBulkMove}
              disabled={selected.length === 0}
            >
              Move to position
            </ChipButton>
            {bulkError && (
              <p
                id="organize-bulk-error"
                role="alert"
                className="text-warn text-xs"
              >
                {bulkError}
              </p>
            )}
          </form>
        </div>
      </RunnerSection>

      <PreviewStatus
        rendered={rendered}
        total={pdf.pageCount}
        status={status}
        capped={capped}
        eager={eagerCount}
        onRetry={retry}
      />

      <ul
        ref={listRef}
        role="list"
        aria-label="Pages — drag a tile, use its move buttons or Move to position, or grab its handle and use the arrow keys to reorder"
        className="border-line bg-wash rounded-panel grid max-h-[58vh] list-none grid-cols-2 gap-3 overflow-auto border p-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6"
      >
        {items.map((item, i) => (
          <PageTile
            key={item.uid}
            label={nameOf(item)}
            ariaLabel={`${nameOf(item)}, position ${i + 1} of ${items.length}`}
            rotation={item.rotation}
            thumbnail={item.blank ? undefined : thumbs[item.sourceIndex]}
            blankSheet={item.blank}
            loading={status === "rendering"}
            onEnterView={
              capped && !item.blank
                ? () => requestPage(item.sourceIndex)
                : undefined
            }
            cornerBadge={i + 1}
            selected={selection.uids.has(item.uid)}
            onPicturePress={(event) =>
              pressSelect(item, event.shiftKey ? "range" : "toggle")
            }
            draggable
            onDragStart={() => setDragIndex(i)}
            onDragOver={(e) => {
              e.preventDefault();
              setOverIndex(i);
            }}
            onDrop={() => {
              if (dragIndex !== null) move(dragIndex, i);
              setDragIndex(null);
              setOverIndex(null);
            }}
            onDragEnd={() => {
              setDragIndex(null);
              setOverIndex(null);
            }}
            dropTarget={
              overIndex === i && dragIndex !== null && dragIndex !== i
            }
            dimmed={dragIndex === i}
            dragHandle={{
              grabbed: grabbedUid === item.uid,
              label:
                grabbedUid === item.uid
                  ? `${nameOf(item)}, position ${i + 1} of ${items.length}. Grabbed — arrow keys move, Enter drops, Escape cancels.`
                  : `Reorder ${nameOf(item, false)}, position ${i + 1} of ${items.length}. Press Enter or Space to grab.`,
              onToggle: () =>
                setGrabbedUid((g) => (g === item.uid ? null : item.uid)),
              onKeyDown: onHandleKeyDown(item, i),
            }}
            actions={
              movingUid === item.uid ? (
                <form
                  className="flex flex-wrap items-center justify-center gap-1"
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitMoveTo(item, i);
                  }}
                >
                  <label htmlFor={`move-to-${item.uid}`} className="sr-only">
                    {`New position for ${nameOf(item, false)}, 1 to ${items.length}`}
                  </label>
                  <input
                    id={`move-to-${item.uid}`}
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={items.length}
                    step={1}
                    value={moveTo}
                    placeholder={`1-${items.length}`}
                    autoFocus
                    aria-invalid={moveError ? true : undefined}
                    aria-describedby={
                      moveError ? `move-to-error-${item.uid}` : undefined
                    }
                    onChange={(event) => {
                      setMoveTo(event.target.value);
                      setMoveError(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        submitMoveTo(item, i);
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        closeMoveTo(item.uid);
                      }
                    }}
                    className="border-line text-fg focus:border-accent/40 focus:ring-accent/50 bg-canvas rounded-ctl tnum w-20 shrink-0 border px-2 py-1 text-right text-xs transition outline-none focus:ring-2"
                  />
                  <ChipButton onClick={() => submitMoveTo(item, i)}>
                    Move
                  </ChipButton>
                  <ChipButton onClick={() => closeMoveTo(item.uid)}>
                    Cancel
                  </ChipButton>
                  {moveError && (
                    <p
                      id={`move-to-error-${item.uid}`}
                      role="alert"
                      className="text-warn text-xs"
                    >
                      {moveError}
                    </p>
                  )}
                </form>
              ) : (
                <>
                  {/* Multi-select (audit organize-pages#3): a press picks
                    the page, Shift picks the run from the last one pressed;
                    Ctrl/Cmd adds one, as a plain press does. */}
                  <button
                    type="button"
                    data-action="select"
                    aria-pressed={selection.uids.has(item.uid)}
                    aria-label={`Select ${nameOf(item, false)}`}
                    title={`Select ${nameOf(item, false)} (Shift for a run of pages)`}
                    onClick={(event) => {
                      event.stopPropagation();
                      pressSelect(item, event.shiftKey ? "range" : "toggle");
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.shiftKey &&
                        (event.key === "Enter" || event.key === " ")
                      ) {
                        event.preventDefault();
                        event.stopPropagation();
                        pressSelect(item, "range");
                      }
                    }}
                    className="border-line bg-wash text-muted rounded-ctl tap hover:bg-wash hover:text-fg grid size-7 place-items-center border transition"
                  >
                    {selection.uids.has(item.uid) ? (
                      <CheckSquare
                        className="text-accent size-3.5"
                        aria-hidden
                      />
                    ) : (
                      <Square className="size-3.5" aria-hidden />
                    )}
                  </button>
                  {/* A blank sheet has nothing to enlarge. */}
                  {!item.blank && (
                    <ZoomButton
                      pageNumber={item.sourceIndex + 1}
                      onClick={() => setZoom(i)}
                    />
                  )}
                  <TileAction
                    title={`Move ${nameOf(item, false)} left`}
                    onClick={() => move(i, i - 1)}
                    disabled={i === 0}
                  >
                    <ArrowLeft className="size-3.5" aria-hidden />
                  </TileAction>
                  <TileAction
                    title={`Rotate ${nameOf(item, false)} right`}
                    onClick={() => rotateItem(i)}
                  >
                    <RotateCw className="size-3.5" aria-hidden />
                  </TileAction>
                  <TileAction
                    title={`Duplicate ${nameOf(item, false)}`}
                    onClick={() => duplicateItem(i)}
                  >
                    <Copy className="size-3.5" aria-hidden />
                  </TileAction>
                  <TileAction
                    title={`Delete ${nameOf(item, false)}`}
                    onClick={() => deleteItem(i)}
                    disabled={!canDelete(item)}
                    danger
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </TileAction>
                  <TileAction
                    title={`Insert blank page before ${nameOf(item, false)}`}
                    onClick={() => insertBlank(i, "before")}
                    disabled={!sizes}
                  >
                    <BetweenVerticalStart className="size-3.5" aria-hidden />
                  </TileAction>
                  <TileAction
                    title={`Insert blank page after ${nameOf(item, false)}`}
                    onClick={() => insertBlank(i, "after")}
                    disabled={!sizes}
                  >
                    <BetweenVerticalEnd className="size-3.5" aria-hidden />
                  </TileAction>
                  <TileAction
                    title={`Move ${nameOf(item, false)} right`}
                    onClick={() => move(i, i + 1)}
                    disabled={i === items.length - 1}
                  >
                    <ArrowRight className="size-3.5" aria-hidden />
                  </TileAction>
                  {/* One step to any position, on a phone too, where a native
                    drag never fires (audit organize-pages#4). */}
                  <TileAction
                    title={`Move ${nameOf(item, false)} to position…`}
                    onClick={() => openMoveTo(item)}
                    marker="move-to"
                  >
                    <Hash className="size-3.5" aria-hidden />
                  </TileAction>
                </>
              )
            }
          />
        ))}
      </ul>

      {zoom !== null && (
        <LazyPageZoomDialog
          bytes={pdf.bytes}
          pageCount={items.length}
          pages={items}
          index={zoom}
          onIndex={setZoom}
          onClose={() => setZoom(null)}
        />
      )}

      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-muted text-xs">
            Badge shows the new position; label shows the original page. Grab a
            tile&apos;s handle and use arrow keys, or press Ctrl/⌘+Z to undo.
          </p>
          <RunReason
            reason={
              !dirty ? "Rearrange, rotate, add or delete a page first." : null
            }
          >
            {(describedBy) => (
              <RunButton
                onClick={onRun}
                busy={busy}
                describedBy={describedBy}
                disabled={!dirty}
                busyLabel="Building…"
              >
                <Download className="size-4" aria-hidden />
                Apply &amp; export
              </RunButton>
            )}
          </RunReason>
        </div>
      </RunBar>
    </div>
  );
}

export default OrganizeRunner;
