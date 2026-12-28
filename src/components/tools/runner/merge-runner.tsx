"use client";

// Cover thumbnails are pre-rendered PNG blobs (object URLs); see page-tile.tsx.
/* eslint-disable @next/next/no-img-element */

import { RunReason } from "@/components/tools/runner/run-reason";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Download,
  FileText,
  GripVertical,
  Layers,
  Plus,
  X,
} from "lucide-react";
import { getPageRotations, mergePdfs } from "@/lib/pdf/engine";
import { downloadBytes, readFileBytes } from "@/lib/pdf/browser";
import { baseName, mergedOutputName } from "@/lib/pdf/files";
import { MERGE_ACCEPT, partitionMergeFiles } from "./merge-inputs";
// A JPG or PNG becomes a one-page PDF (audit merge-pdf#4): the step loads
// when the first photo arrives, not with the page.
const loadMergeImages = () => import("./merge-images");
// "Make every page the same size" (audit merge-pdf#7): the resizer and its
// size table load when the box is ticked, never with the page.
type SameSizeLib = typeof import("@/lib/pdf/merge-same-size");
const loadSameSize = () => import("@/lib/pdf/merge-same-size");
import type { MergePageSizeId } from "@/lib/pdf/merge-same-size";
import { regionalChoice, useRegionalPaper } from "../use-regional-paper";
import {
  MERGE_MODE_LABEL,
  MERGE_MODES,
  MERGE_SORT_LABEL,
  MERGE_SORTS,
  sortMergeItems,
  type MergeMode,
  type MergeSort,
} from "@/lib/pdf/merge-order";
import { parsePageList } from "@/lib/pdf/ranges";
import { causeOf, remedyFor, type RemedyInput } from "@/lib/pdf/remedies";
import { naturalOrder, orderNote } from "@/lib/intent/defaults";
import type { Thumbnail } from "@/lib/pdf/render-utils";
import type { Rotation } from "@/lib/pdf/types";
import { buttonVariants } from "@/components/ui/button";
import { cn, formatBytes } from "@/lib/utils";
import { NAME_WRAP } from "@/components/ui/name-wrap";
import {
  ChipButton,
  Dropzone,
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  Spinner,
  errorMessage,
  outputFile,
  reorder,
  useAnnouncer,
  useAsyncRun,
} from "./runner-kit";
import { OrderNote } from "./order-note";
import { RunBar } from "./run-bar";
import {
  HandoffLoadedBadge,
  HandoffLoading,
  HandoffProblem,
} from "./handoff-notice";
import { useToolHandoff } from "./use-tool-handoff";
import type { OwnerOpened } from "./owner-unlock";
import { LazyMergePageGrid } from "./merge-page-grid-lazy";
import type { MergePage, PagesStep, PagesUndo } from "./merge-pages-state";
import { lazyPart } from "../lazy-part";

/** Arrange pages' list helpers, loaded with the mode, not with the page. */
type ArrangeLib = typeof import("./merge-pages-state");

/** A greyed-out option looks it, not only says it (review of 2026-11-17). */
const OFF_STYLE = { opacity: 0.5, cursor: "not-allowed" } as const;
const INPUT_OFF_STYLE = { cursor: "not-allowed" } as const;

interface MergeItem {
  id: string;
  name: string;
  size: number;
  bytes: Uint8Array;
  pageCount: number;
  /** Each page's rotation as a viewer shows it; `pageCount` long. */
  rotations: Rotation[];
  /** First-page preview; `null` until (or unless) it renders. */
  cover: Thumbnail | null;
  /** Where it came in the drop: "Keep drop order" sorts by this. */
  seq: number;
  /** The file's last-modified time (ms), for "Oldest first" / "Newest first". */
  modified: number;
  /** The pages to take, as typed ("1-3, 5"); empty takes every page. */
  range: string;
  /** Made from a JPG or PNG photo: the run button then counts "files". */
  photo?: boolean;
  /** Alternate pages only: take this file's pages last first. */
  reverse: boolean;
}

/** An item's page selection, read: the 0-based pages, or why it can't be. */
function selectionOf(
  item: MergeItem,
):
  | { pages: number[] | undefined; error: null }
  | { pages: null; error: string } {
  if (item.range.trim() === "") return { pages: undefined, error: null };
  try {
    return { pages: parsePageList(item.range, item.pageCount), error: null };
  } catch (err) {
    return { pages: null, error: errorMessage(err) };
  }
}

/** A file we couldn't add, with the specific reason (validation or parse). */
interface Rejection {
  name: string;
  reason: string;
  /** What the refusal says about why, for its fix (an encrypted file). */
  cause?: RemedyInput;
  /** The file, kept for an encrypted one: the owner-password field reads it. */
  file?: File;
}

/**
 * The owner-password field and its note (`./owner-password`), fetched only
 * when an encrypted file has been refused (competitor-audit backlog #11).
 * The merged PDF is a NEW file with no encryption, so only the owner
 * password may add a restricted file to it (`openForCopy`); the open
 * password of a file whose author restricts it, or none, is refused. The
 * refusal and its field are drawn OUTSIDE the warning box's live region.
 */
const OwnerRefusal = dynamic(
  lazyPart(() => import("./owner-password").then((m) => m.OwnerRefusal)),
  { loading: () => null },
);
const OwnerOpenedNote = dynamic(
  lazyPart(() => import("./owner-password").then((m) => m.OwnerOpenedNote)),
  { loading: () => null },
);

export function MergeRunner() {
  const [items, setItems] = useState<MergeItem[]>([]);
  const [rejections, setRejections] = useState<Rejection[]>([]);
  // The refusals on the page now, for a password whose check ends later.
  const refused = useRef(rejections);
  useEffect(() => {
    refused.current = rejections;
  }, [rejections]);
  // The field opened a file: say how, and what the merged PDF keeps. `n`
  // draws the note afresh, so it takes the focus each time.
  const [opened, setOpened] = useState<{ n: number; owner: boolean } | null>(
    null,
  );
  const [loading, setLoading] = useState(0);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const idRef = useRef(0);
  const seqRef = useRef(0);
  // The list as last drawn, for a drop to ask whether it is the first.
  const itemsRef = useRef<MergeItem[]>([]);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  // The reason a natural order was applied, while it still stands.
  const [ordered, setOrdered] = useState<string | null>(null);
  const mounted = useRef(true);
  // Every cover object URL we create, so we can revoke them on unmount.
  const coverUrls = useRef<Set<string>>(new Set());
  const {
    busy,
    error,
    result: merged,
    run,
    reset,
  } = useAsyncRun<{
    bytes: Uint8Array;
    contentsPages: number;
    blankPages: number;
    /** What to say of file names not drawn as they are (`name-runs.ts`). */
    nameNote?: string;
  }>();
  const result = merged?.bytes ?? null;
  const { announce, node: announcer } = useAnnouncer();
  const [fileBookmarks, setFileBookmarks] = useState(false);
  const bookmarksId = useId();
  const [contentsPage, setContentsPage] = useState(false);
  const contentsId = useId();
  const [blankAfterOdd, setBlankAfterOdd] = useState(false);
  const blankId = useId();
  const [fileNames, setFileNames] = useState(false);
  const fileNamesId = useId();
  // One page size for the whole file, off until ticked. The size starts on
  // the browser region's paper until one is pressed.
  const [sameSize, setSameSize] = useState(false);
  const [sameSizeLib, setSameSizeLib] = useState<SameSizeLib | null>(null);
  const [pageSize, setPageSize] = useState<MergePageSizeId | null>(null);
  const regionalPaper = useRegionalPaper();
  const sameSizeId = useId();
  // How the pages are ordered: one file after another (the merge it always
  // was), or one page from each file in turn.
  const [mode, setMode] = useState<MergeMode>("append");
  const alternate = mode === "alternate";
  // Arrange pages: the one page list while the mode is on, and the list
  // kept aside while a file-level mode is, so coming back restores it.
  const [arrange, setArrange] = useState<ArrangeLib | null>(null);
  const [pages, setPages] = useState<MergePage[] | null>(null);
  const [stash, setStash] = useState<MergePage[] | null>(null);
  // The grid as freshly seeded on entry (null when a stash was resumed):
  // leaving untouched keeps nothing aside.
  const [seed, setSeed] = useState<MergePage[] | null>(null);
  // Pages boxes typed in page mode, by file id, until they are left.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // What one Sort or Reset in page mode threw away, while it is undoable.
  const [undo, setUndo] = useState<PagesUndo | null>(null);
  const mixedNoteId = useId();
  const rangeIdBase = useId();
  // Files handed off from the workspace (merge collects many into one).
  const handoff = useToolHandoff("merge-pdf");

  useEffect(() => {
    mounted.current = true;
    const urls = coverUrls.current;
    return () => {
      mounted.current = false;
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const attachCover = useCallback((id: string, bytes: Uint8Array) => {
    // The renderer loads with the first file, not with the page.
    import("@/lib/pdf/render")
      .then(({ renderFirstPage }) =>
        renderFirstPage(bytes, { targetWidth: 96 }),
      )
      .then((cover) => {
        if (!cover) return;
        if (!mounted.current) {
          URL.revokeObjectURL(cover.url);
          return;
        }
        coverUrls.current.add(cover.url);
        setItems((prev) =>
          prev.map((item) => (item.id === id ? { ...item, cover } : item)),
        );
      })
      .catch(() => {});
  }, []);

  const addFiles = useCallback(
    async (files: File[]) => {
      const partition = partitionMergeFiles(files);
      const { rejected } = partition;
      const accepted = partition.accepted.map((input) => input.file);
      const kindOf = new Map(
        partition.accepted.map((input) => [input.file, input.kind]),
      );
      // Type/size rejections are known synchronously.
      if (rejected.length > 0) {
        setRejections((prev) => [
          ...prev,
          ...rejected.map((r) => ({ name: r.file.name, reason: r.reason })),
        ]);
      }
      // The first files in are put in the order of the numbers in their
      // names when they are one numbered sequence (smart default, E.9) —
      // decided BEFORE reading, so each row lands in its place and none
      // moves after it is drawn.
      const natural =
        itemsRef.current.length === 0
          ? naturalOrder(accepted.map((file) => file.name))
          : null;
      const seqOf = new Map(accepted.map((f, i) => [f, seqRef.current + i]));
      seqRef.current += accepted.length;
      const queue = natural ? natural.order.map((i) => accepted[i]!) : accepted;
      if (itemsRef.current.length === 0)
        setOrdered(natural ? orderNote(natural.numbers) : null);
      setLoading((n) => n + accepted.length);
      for (const file of queue) {
        try {
          const read = await readFileBytes(file);
          // A photo is made a one-page PDF first, then read like any PDF.
          const bytes =
            kindOf.get(file) === "image"
              ? await (
                  await loadMergeImages()
                ).imageToMergePdf({
                  name: file.name,
                  type: file.type,
                  bytes: read,
                })
              : read;
          // Parsing here validates the PDF *before* merge: an encrypted or
          // corrupt file throws a typed, user-facing reason we can attribute
          // to this specific file rather than failing the whole merge later.
          // The page count, and each page's rotation for Arrange pages, from
          // the same one parse.
          const rotations = await getPageRotations(bytes);
          const pageCount = rotations.length;
          const id = `f${idRef.current++}`;
          setItems((prev) => [
            ...prev,
            {
              id,
              name: file.name,
              size: file.size,
              bytes,
              pageCount,
              rotations,
              cover: null,
              seq: seqOf.get(file) ?? 0,
              modified: file.lastModified,
              range: "",
              reverse: false,
              ...(kindOf.get(file) === "image" ? { photo: true } : {}),
            },
          ]);
          attachCover(id, bytes);
        } catch (err) {
          const cause = causeOf(err);
          setRejections((prev) => [
            ...prev,
            {
              name: file.name,
              reason: errorMessage(err),
              cause,
              ...(cause.kind === "encrypted" ? { file } : {}),
            },
          ]);
        } finally {
          setLoading((n) => n - 1);
        }
      }
    },
    [attachCover],
  );

  // The owner password opened a refused file: its decrypted copy joins the
  // list at the bottom, and its refusal goes.
  const adoptOwned = useCallback(
    async (rejected: Rejection, { file, plain, protection }: OwnerOpened) => {
      // The same one parse as a plain file's add path: the page count, and
      // each page's rotation for Arrange pages (merged with #357, 11-17).
      const rotations = await getPageRotations(plain);
      // Taken off the page while its password was being checked.
      if (!refused.current.includes(rejected)) return;
      const pageCount = rotations.length;
      const id = `f${idRef.current++}`;
      setRejections((prev) => prev.filter((r) => r !== rejected));
      setItems((prev) => [
        ...prev,
        {
          id,
          name: file.name,
          size: file.size,
          bytes: plain,
          pageCount,
          rotations,
          cover: null,
          seq: seqRef.current++,
          modified: file.lastModified,
          range: "",
          reverse: false,
        },
      ]);
      setOpened((prev) => ({
        n: (prev?.n ?? 0) + 1,
        owner: protection.unlocked,
      }));
      attachCover(id, plain);
      announce(`Added ${file.name}.`);
    },
    [attachCover, announce],
  );

  // Pre-load PDFs handed off from the workspace exactly once.
  const preloadedRef = useRef(false);
  useEffect(() => {
    if (preloadedRef.current) return;
    if (handoff.status === "ready" && handoff.files.length > 0) {
      preloadedRef.current = true;
      void addFiles(handoff.files);
    }
  }, [handoff.status, handoff.files, addFiles]);

  const revokeCover = (item: MergeItem | undefined) => {
    if (item?.cover) {
      URL.revokeObjectURL(item.cover.url);
      coverUrls.current.delete(item.cover.url);
    }
  };

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length || to === from) return;
    const name = items[from]?.name ?? "file";
    setItems((prev) => reorder(prev, from, to));
    setOrdered(null);
    announce(`Moved ${name} to position ${to + 1} of ${items.length}.`);
  };
  const removeId = (id: string) =>
    setItems((prev) => {
      const removed = prev.find((item) => item.id === id);
      revokeCover(removed);
      if (removed) announce(`Removed ${removed.name}.`);
      return prev.filter((item) => item.id !== id);
    });

  const startOver = () => {
    for (const url of coverUrls.current) URL.revokeObjectURL(url);
    coverUrls.current.clear();
    reset();
    setItems([]);
    setRejections([]);
    setOpened(null);
    setDragIndex(null);
    setOverIndex(null);
    setOrdered(null);
    setFileBookmarks(false);
    setContentsPage(false);
    setBlankAfterOdd(false);
    setFileNames(false);
    setMode("append");
    setPages(null);
    setStash(null);
    setSeed(null);
    setDrafts({});
    setUndo(null);
  };

  /** Page mode's list replaced in one step; returns what to announce. */
  const applyStep = (step: PagesStep) => {
    setUndo(step.undo);
    setPages(step.pages);
    return step.say;
  };
  /** In page mode, a new file order regroups each file's pages together. */
  const regroupTo = (sorted: MergeItem[]) =>
    mode === "pages" && arrange && pages
      ? applyStep(
          arrange.regroupStep(
            pages,
            sorted.map((item) => item.id),
          ),
        )
      : "";

  const keepDropOrder = () => {
    const sorted = [...items].sort((a, b) => a.seq - b.seq);
    setItems(sorted);
    const regrouped = regroupTo(sorted);
    setOrdered(null);
    announce(`Kept the order the files were dropped in.${regrouped}`);
  };

  const sortBy = (sort: MergeSort) => {
    const sorted = sortMergeItems(items, sort);
    setItems(sorted);
    const regrouped = regroupTo(sorted);
    setOrdered(null);
    announce(`Sorted ${MERGE_SORT_LABEL[sort]}.${regrouped}`);
  };

  const setRange = (id: string, range: string) =>
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, range } : item)),
    );
  const setReverse = (id: string, reverse: boolean) =>
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, reverse } : item)),
    );

  const selections = useMemo(() => items.map(selectionOf), [items]);
  const fileSelectionError = selections.some((s) => s.error !== null);

  // Page mode: a file added joins the end of the list, kept; a file removed
  // takes its pages (and its thumbnails) with it.
  useEffect(() => {
    if (mode !== "pages" || !arrange) return;
    setPages((prev) => {
      if (!prev) return prev;
      const ids = new Set(items.map((item) => item.id));
      const listed = new Set(prev.map((p) => p.fileId));
      if (ids.size === listed.size && [...ids].every((id) => listed.has(id)))
        return prev;
      return arrange.syncFiles(prev, items);
    });
  }, [items, mode, arrange]);

  // What page mode derives from the one list: the file order (by first kept
  // page), each file's Pages box, the page total and whether files mix.
  const view =
    mode === "pages" && pages && arrange ? { pages, lib: arrange } : null;
  const byId = new Map(items.map((item) => [item.id, item]));
  const listItems: MergeItem[] = view
    ? [
        ...view.lib
          .fileOrderOf(view.pages)
          .flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])),
        ...items.filter(
          (item) => !view.pages.some((p) => p.fileId === item.id),
        ),
      ]
    : items;
  const interleaved = view ? view.lib.filesInterleave(view.pages) : false;
  const draftErrors = new Map<string, string | null>(
    items.map((item) => {
      const draft = drafts[item.id];
      return [
        item.id,
        draft === undefined
          ? null
          : selectionOf({ ...item, range: draft }).error,
      ];
    }),
  );
  const selectionError = view
    ? [...draftErrors.values()].some((e) => e !== null)
    : fileSelectionError;
  const rangeOf = (item: MergeItem) =>
    view
      ? (drafts[item.id] ?? view.lib.rangeTextOf(view.pages, item.id))
      : item.range;
  const errorOf = (item: MergeItem) =>
    view
      ? (draftErrors.get(item.id) ?? null)
      : (selections[items.indexOf(item)]?.error ?? null);

  /** Typing in a Pages box: in page mode, flip which pages go in, in place. */
  const onRangeChange = (item: MergeItem, text: string) => {
    if (!view) {
      setRange(item.id, text);
      return;
    }
    setDrafts((prev) => ({ ...prev, [item.id]: text }));
    const read = selectionOf({ ...item, range: text });
    if (read.error === null)
      setPages((prev) =>
        prev ? view.lib.setFileKept(prev, item.id, read.pages) : prev,
      );
  };
  /** Leaving a valid box shows the list's own text again (`3,1` is `1, 3`). */
  const onRangeBlur = (item: MergeItem) => {
    if (!view || (draftErrors.get(item.id) ?? null) !== null) return;
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
  };

  const chooseMode = async (option: MergeMode) => {
    if (option === mode) return;
    if (option === "pages") {
      if (fileSelectionError) return;
      const lib = arrange ?? (await import("./merge-pages-state"));
      const next = lib.enterPages(
        stash,
        items,
        mode === "alternate" ? "alternate" : "append",
        selections.map((s) => s.pages ?? undefined),
        items.map((item) => item.reverse),
      );
      setArrange(() => lib);
      setPages(next.pages);
      setSeed(next.seed);
      setStash(null);
      setDrafts({});
      setMode("pages");
      return;
    }
    if (view) {
      setItems((prev) => view.lib.fileModeItems(view.pages, prev, drafts));
      setStash(view.lib.stashOnLeave(view.pages, seed));
      setSeed(null);
      setPages(null);
      setDrafts({});
      setUndo(null);
    }
    setMode(option);
  };

  const updatePages = useCallback(
    (change: (list: readonly MergePage[]) => MergePage[]) =>
      setPages((prev) => (prev ? change(prev) : prev)),
    [],
  );
  // "Reset to file order", built once per change of the list, not per render.
  const fileSeed = useMemo(
    () =>
      mode === "pages" && pages && arrange
        ? arrange.fileSeedOf(pages, items)
        : null,
    [mode, pages, arrange, items],
  );
  const gridFiles = useMemo(
    () =>
      items.map(({ id, name, bytes, pageCount }) => ({
        id,
        name,
        bytes,
        pageCount,
      })),
    [items],
  );
  // The options that need one first page per file are not offered while a
  // file's pages are spread through the result.
  const groupedOnly = alternate || interleaved;
  // In a file-level mode: an arrangement waits that file mode cannot show.
  const beyond =
    mode !== "pages" && arrange !== null && arrange.resumesStash(stash);
  // ...and its pages mix files, so the file order chosen here cannot apply.
  const stashMixed = beyond && arrange.filesInterleave(stash);
  const firstError = items.find((item) => errorOf(item) !== null);

  const chosenPageSize = (lib: SameSizeLib): MergePageSizeId =>
    pageSize ?? regionalChoice(lib.MERGE_PAGE_SIZES, regionalPaper);

  const onMerge = () =>
    run(async () => {
      const merged = await mergeFiles();
      if (!sameSize) return merged;
      const lib = sameSizeLib ?? (await loadSameSize());
      return {
        ...merged,
        bytes: await lib.makePagesSameSize(merged.bytes, chosenPageSize(lib)),
      };
    });

  const mergeFiles = async () => {
    if (alternate) {
      // Loaded with the mode, not with the page: the default merge never
      // pays for it.
      const { mergeAlternating } = await import("@/lib/pdf/merge-alternate");
      const bytes = await mergeAlternating(
        items.map((i) => i.bytes),
        {
          ...(selections.some((s) => s.pages)
            ? { pages: selections.map((s) => s.pages ?? undefined) }
            : {}),
          reverse: items.map((i) => i.reverse),
        },
      );
      return { bytes, contentsPages: 0, blankPages: 0 };
    }
    let contentsPages = 0;
    let blankPages = 0;
    let nameNote: string | undefined;
    // Arrange pages: the files in the order their first pages appear (the
    // engine requires it) and the page order, turns included.
    const payload = view ? view.lib.mergePayload(view.pages) : null;
    const list = payload
      ? payload.fileIds.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []))
      : items;
    const bytes = await mergePdfs(
      list.map((i) => i.bytes),
      {
        onNameNote: (note) => {
          nameNote = note;
        },
        // The defaults are passed as nothing at all, so a merge with no
        // option changed is the merge it always was.
        ...(payload
          ? { order: payload.order }
          : selections.some((s) => s.pages)
            ? { pages: selections.map((s) => s.pages ?? undefined) }
            : {}),
        // An option greyed out while files mix is never sent.
        ...(fileBookmarks && !groupedOnly
          ? { fileBookmarks: list.map((i) => baseName(i.name)) }
          : {}),
        ...(contentsPage && !groupedOnly
          ? {
              contentsPage: list.map((i) => baseName(i.name)),
              onContentsPages: (n: number) => {
                contentsPages = n;
              },
            }
          : {}),
        ...(fileNames ? { fileNames: list.map((i) => baseName(i.name)) } : {}),
        ...(blankAfterOdd && !groupedOnly
          ? {
              blankAfterOdd: true,
              onBlankPages: (n: number) => {
                blankPages = n;
              },
            }
          : {}),
      },
    );
    return { bytes, contentsPages, blankPages, nameNote };
  };

  const totalPages = view
    ? view.lib.keptPages(view.pages).length
    : items.reduce(
        (sum, item, i) =>
          sum + (selections[i]?.pages?.length ?? item.pageCount),
        0,
      );

  // Pages the merge added beyond the files' own: contents and blank pads.
  const contentsCount = merged?.contentsPages ?? 0;
  const blankCount = merged?.blankPages ?? 0;
  const outputPages = totalPages + contentsCount + blankCount;
  const added = [
    ...(contentsCount > 0 ? [`${contentsCount} contents`] : []),
    ...(blankCount > 0 ? [`${blankCount} blank`] : []),
  ];

  if (result) {
    return (
      <ResultPanel
        title="PDFs merged"
        summary={`${items.length} files combined into one PDF · ${outputPages} pages${added.length > 0 ? ` (${added.join(", ")})` : ""} · ${formatBytes(result.byteLength)}`}
        onReset={startOver}
        output={outputFile(
          result,
          mergedOutputName(listItems.map((i) => i.name)),
        )}
        // The list and its order stay: clearing the result shows them again.
        onAdjust={reset}
        // Every page of every file, in one document — a re-count that
        // differs is said on the receipt.
        expectedPages={outputPages}
      >
        {merged?.nameNote && (
          <p role="note" className="w-full max-w-2xl text-sm wrap-anywhere">
            {merged.nameNote}
          </p>
        )}
        <button
          type="button"
          onClick={() =>
            downloadBytes(
              result,
              mergedOutputName(listItems.map((i) => i.name)),
            )
          }
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          Download merged PDF
        </button>
      </ResultPanel>
    );
  }

  const rejectionsPanel = (
    <>
      {opened && (
        <OwnerOpenedNote key={opened.n} tool="merge-pdf" owner={opened.owner} />
      )}
      <RejectionsNote
        rejections={rejections.filter((r) => !r.file)}
        onDismiss={() => setRejections((prev) => prev.filter((r) => r.file))}
      />
      {rejections.map(
        (r, i) =>
          r.file && (
            <OwnerRefusal
              key={`${r.name}-${i}`}
              file={r.file}
              verdict={r.cause?.verdict}
              subject={r.name}
              tool="merge-pdf"
              onOpened={(o) => adoptOwned(r, o)}
              onDismiss={() =>
                setRejections((prev) => prev.filter((x) => x !== r))
              }
            />
          ),
      )}
    </>
  );

  if (items.length === 0 && loading === 0) {
    // While a hand-off is being claimed, show a bringing-over state instead of
    // flashing the empty picker (files are about to appear).
    if (handoff.status === "loading") {
      return (
        <div className="flex flex-col gap-4">
          {announcer}
          <HandoffLoading />
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-4">
        {announcer}
        <HandoffProblem handoff={handoff} toolName="Merge PDF" />
        <Dropzone
          pageTarget
          onFiles={addFiles}
          accept={MERGE_ACCEPT}
          multiple
          hint="Add two or more PDFs, or JPG and PNG photos · they stay on your device"
        />
        {rejectionsPanel}
        {error && <ErrorNote message={error} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {announcer}
      {handoff.status === "ready" && (
        <HandoffLoadedBadge
          origin={handoff.origin}
          count={handoff.files.length}
          skipped={handoff.skipped}
        />
      )}
      <div
        role="group"
        aria-label="Sort files"
        className="flex flex-wrap items-center gap-2 text-xs"
      >
        <span className="text-muted">Sort</span>
        <span className="border-line bg-wash rounded-ctl inline-flex flex-wrap gap-1 border p-1">
          {MERGE_SORTS.map((sort) => (
            <button
              key={sort}
              type="button"
              onClick={() => sortBy(sort)}
              className="text-muted hover:text-fg hover:bg-panel rounded-tag inline-flex h-11 items-center px-3 font-medium transition"
            >
              {MERGE_SORT_LABEL[sort]}
            </button>
          ))}
        </span>
        {view && (
          <span className="text-muted w-full">
            {view.lib.PAGE_MODE_COPY.sortHint}
          </span>
        )}
      </div>
      <div
        role="radiogroup"
        aria-label="Page order"
        className="flex flex-wrap items-center gap-2 text-xs"
      >
        <span className="text-muted">Page order</span>
        <span className="border-line bg-wash rounded-ctl inline-flex flex-wrap gap-1 border p-1">
          {MERGE_MODES.map((option) => {
            // Arrange pages starts from what the boxes say: not while one
            // of them says something that is not a page range.
            const blocked = option === "pages" && !view && fileSelectionError;
            return (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={mode === option}
                aria-disabled={blocked || undefined}
                title={blocked ? "Fix the page range above first." : undefined}
                aria-describedby={
                  blocked && firstError
                    ? `${rangeIdBase}-${firstError.id}-error`
                    : undefined
                }
                onClick={() => {
                  if (!blocked) void chooseMode(option);
                }}
                className={cn(
                  // 44 px tall: the phone pass measures every radio in the
                  // panel, and this one is a thumb's target on a phone.
                  "rounded-tag inline-flex h-11 items-center px-3 font-medium transition",
                  mode === option
                    ? "bg-panel text-fg"
                    : "text-muted hover:text-fg hover:bg-panel",
                )}
              >
                {MERGE_MODE_LABEL[option]}
              </button>
            );
          })}
        </span>
        {alternate && (
          <span className="text-muted w-full">
            One page from each file in turn, top file first; a longer
            file&apos;s extra pages go at the end. For a double-sided scan, tick
            Reverse page order on a backs file scanned last page first.
          </span>
        )}
        {view && (
          <span className="text-muted w-full">
            {view.lib.PAGE_MODE_COPY.intro}
          </span>
        )}
        {beyond && (
          <span className="text-muted w-full">
            {arrange.PAGE_MODE_COPY.kept}
            {stashMixed && arrange.PAGE_MODE_COPY.keptMixed}
          </span>
        )}
      </div>
      <RunnerSection
        title={`${items.length} file${items.length === 1 ? "" : "s"} · ${totalPages} pages`}
        aside={
          ordered ? (
            <OrderNote note={ordered} onKeep={keepDropOrder} />
          ) : view ? (
            <span className="text-muted text-xs">
              {view.lib.PAGE_MODE_COPY.aside}
            </span>
          ) : (
            <span className="text-muted text-xs">
              Drag to reorder · top to bottom
            </span>
          )
        }
      >
        <ul
          role="list"
          aria-label={
            view
              ? view.lib.PAGE_MODE_COPY.listLabel
              : "PDFs to merge, in output order — drag a row or use its move buttons to reorder"
          }
          className="flex flex-col gap-2"
        >
          {listItems.map((item, index) => (
            <li
              key={item.id}
              aria-label={`${item.name}, file ${index + 1} of ${items.length}, ${item.pageCount} page${item.pageCount === 1 ? "" : "s"}`}
              // In page mode the order is the grid's: no row is dragged.
              draggable={!view}
              onDragStart={() => setDragIndex(index)}
              onDragOver={(e) => {
                e.preventDefault();
                setOverIndex(index);
              }}
              onDrop={() => {
                if (dragIndex !== null) move(dragIndex, index);
                setDragIndex(null);
                setOverIndex(null);
              }}
              onDragEnd={() => {
                setDragIndex(null);
                setOverIndex(null);
              }}
              className={cn(
                "bg-panel rounded-panel flex flex-wrap items-center gap-x-3 gap-y-2 border px-3 py-2.5 transition",
                overIndex === index && dragIndex !== null && dragIndex !== index
                  ? "border-accent/40 ring-accent/50 ring-1"
                  : "border-line",
                dragIndex === index && "opacity-50",
              )}
            >
              {!view && (
                <GripVertical
                  className="text-muted size-4 shrink-0 cursor-grab"
                  aria-hidden
                />
              )}
              <span className="bg-wash text-muted rounded-tag tnum grid size-6 shrink-0 place-items-center text-xs font-semibold">
                {index + 1}
              </span>
              <span className="bg-wash ring-line rounded-sheet grid size-9 shrink-0 place-items-center overflow-hidden ring-1">
                {item.cover ? (
                  <img
                    src={item.cover.url}
                    alt={item.cover.note ?? ""}
                    draggable={false}
                    className="max-h-full max-w-full object-contain"
                  />
                ) : (
                  <FileText className="text-accent size-4" aria-hidden />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="text-fg block truncate text-sm">
                  {item.name}
                </span>
                <span className="text-muted block truncate text-xs">
                  {item.pageCount} page{item.pageCount === 1 ? "" : "s"} ·{" "}
                  {formatBytes(item.size)}
                </span>
              </span>
              <span className="tap-line flex shrink-0 items-center gap-1">
                {!view && (
                  <>
                    <button
                      type="button"
                      onClick={() => move(index, index - 1)}
                      aria-disabled={index === 0 || undefined}
                      aria-label={`Move ${item.name} up`}
                      className="text-muted hover:bg-wash hover:text-fg rounded-ctl tap grid size-7 place-items-center transition aria-disabled:cursor-not-allowed aria-disabled:opacity-30"
                    >
                      <ArrowUp className="size-4" aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => move(index, index + 1)}
                      aria-disabled={index === items.length - 1 || undefined}
                      aria-label={`Move ${item.name} down`}
                      className="text-muted hover:bg-wash hover:text-fg rounded-ctl tap grid size-7 place-items-center transition aria-disabled:cursor-not-allowed aria-disabled:opacity-30"
                    >
                      <ArrowDown className="size-4" aria-hidden />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => removeId(item.id)}
                  aria-label={`Remove ${item.name}`}
                  className="text-muted hover:bg-err/10 hover:text-err rounded-ctl tap grid size-7 place-items-center transition"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </span>
              <PageSelection
                id={`${rangeIdBase}-${item.id}`}
                item={item}
                value={rangeOf(item)}
                error={errorOf(item)}
                onChange={(range) => onRangeChange(item, range)}
                onBlur={() => onRangeBlur(item)}
              />
              {alternate && (
                <label className="text-muted flex w-full items-center gap-2 pl-7 text-xs sm:pl-28">
                  <input
                    type="checkbox"
                    checked={item.reverse}
                    onChange={(e) => setReverse(item.id, e.target.checked)}
                    aria-label={`Reverse the page order of ${item.name}`}
                  />
                  Reverse page order
                </label>
              )}
            </li>
          ))}
          {/* The row a file is read into, at a file row's height: a 36 px
              box between the same padding, and the row's two lines held to
              one each (`truncate` above). Shorter, the file row that
              replaces it pushed "Add more PDFs" down — 60 px at 360 wide,
              where the size line wrapped to four — counted after a drop
              (`e2e/editor-arrival.spec.ts`). */}
          {/* It also holds the Pages line every file row ends with (2026-10-25):
              without it the file row arrived 34 px taller and moved both
              option checkboxes below — 0.0115 at 390 x 844, over the 0.01
              bound, once "Add a contents page" doubled the area it moved. */}
          {loading > 0 && (
            <li className="bg-panel border-line text-muted rounded-panel flex flex-wrap items-center gap-x-3 gap-y-2 border px-3 py-2.5 text-sm">
              <span className="grid size-9 shrink-0 place-items-center">
                <Spinner />
              </span>
              Reading {loading} file{loading === 1 ? "" : "s"}…
              {/* On a touch screen the file row's 44 px buttons take a line
                  of their own (`tap-line`): this holds it. Nothing on a
                  mouse, where they sit beside the name. */}
              <span aria-hidden className="tap-line invisible flex">
                <span className="tap block" />
              </span>
              <span
                aria-hidden
                className="invisible flex w-full pl-7 text-xs sm:pl-28"
              >
                <span className="rounded-ctl border px-2.5 py-1">Pages</span>
              </span>
            </li>
          )}
        </ul>
      </RunnerSection>

      {view && fileSeed && (
        <RunnerSection title={MERGE_MODE_LABEL.pages}>
          <LazyMergePageGrid
            pages={view.pages}
            files={gridFiles}
            update={updatePages}
            announce={announce}
            onReset={() => {
              setDrafts({});
              announce(applyStep(view.lib.resetStep(view.pages, fileSeed)));
            }}
            onUndo={
              undo && undo.after === view.pages
                ? () => {
                    setDrafts({});
                    announce(applyStep(view.lib.undoStep(undo)));
                  }
                : undefined
            }
            resetDisabled={view.lib.samePages(view.pages, fileSeed)}
          />
        </RunnerSection>
      )}

      <Dropzone
        pageTarget
        busy={busy}
        onFiles={addFiles}
        accept={MERGE_ACCEPT}
        multiple
        compact
        browse={false}
        title="Add more PDFs or photos"
        hint="Drop files or click to browse"
      />

      {alternate ? (
        <p className="text-muted text-xs">
          With alternating pages a file no longer has one first page, so a
          bookmark for each file, a contents page, blank pages after odd files
          and file names at the foot are not offered. Bookmarks already in your
          files are kept.
        </p>
      ) : (
        <>
          {/* Greyed out, not removed, while files mix: nothing jumps while a
              page is dragged, and a tick comes back once the pages are
              together again. Never sent while greyed out. */}
          {view && interleaved && (
            <p id={mixedNoteId} className="text-muted text-xs">
              {view.lib.MIXED_NOTE}
            </p>
          )}
          <label
            htmlFor={bookmarksId}
            className="text-fg flex items-start gap-2 text-sm"
            style={interleaved ? OFF_STYLE : undefined}
          >
            <input
              id={bookmarksId}
              type="checkbox"
              checked={fileBookmarks && !interleaved}
              aria-disabled={interleaved || undefined}
              aria-describedby={interleaved ? mixedNoteId : undefined}
              style={interleaved ? INPUT_OFF_STYLE : undefined}
              onChange={(e) => {
                if (!interleaved) setFileBookmarks(e.target.checked);
              }}
              className="mt-0.5"
            />
            <span>
              Add a bookmark for each file
              <span className="text-muted block text-xs">
                Named after the file, opening its first page. Bookmarks already
                in your files are kept either way; with this on, they sit under
                their file&apos;s bookmark.
              </span>
            </span>
          </label>

          <label
            htmlFor={contentsId}
            className="text-fg flex items-start gap-2 text-sm"
            style={interleaved ? OFF_STYLE : undefined}
          >
            <input
              id={contentsId}
              type="checkbox"
              checked={contentsPage && !interleaved}
              aria-disabled={interleaved || undefined}
              aria-describedby={interleaved ? mixedNoteId : undefined}
              style={interleaved ? INPUT_OFF_STYLE : undefined}
              onChange={(e) => {
                if (!interleaved) setContentsPage(e.target.checked);
              }}
              className="mt-0.5"
            />
            <span>
              Add a contents page
              <span className="text-muted block text-xs">
                A first page listing each file by name with the page it starts
                on; click a line to go there. It follows the order and pages
                chosen above.
              </span>
            </span>
          </label>

          <label
            htmlFor={blankId}
            className="text-fg flex items-start gap-2 text-sm"
            style={interleaved ? OFF_STYLE : undefined}
          >
            <input
              id={blankId}
              type="checkbox"
              checked={blankAfterOdd && !interleaved}
              aria-disabled={interleaved || undefined}
              aria-describedby={interleaved ? mixedNoteId : undefined}
              style={interleaved ? INPUT_OFF_STYLE : undefined}
              onChange={(e) => {
                if (!interleaved) setBlankAfterOdd(e.target.checked);
              }}
              className="mt-0.5"
            />
            <span>
              Add a blank page after files with an odd page count
              <span className="text-muted block text-xs">
                For double-sided printing: each file then starts on the front of
                a sheet. The last file gets none.
              </span>
            </span>
          </label>

          <label
            htmlFor={fileNamesId}
            className="text-fg flex items-start gap-2 text-sm"
          >
            <input
              id={fileNamesId}
              type="checkbox"
              checked={fileNames}
              onChange={(e) => setFileNames(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              Print each file&apos;s name at the foot of its pages
              <span className="text-muted block text-xs">
                Small text at the bottom left of every page, without the .pdf
                ending, so a printed page shows which file it came from. Blank
                and contents pages get none.
              </span>
            </span>
          </label>
        </>
      )}

      <label
        htmlFor={sameSizeId}
        className="text-fg flex items-start gap-2 text-sm"
      >
        <input
          id={sameSizeId}
          type="checkbox"
          checked={sameSize}
          onChange={(e) => {
            const on = e.target.checked;
            setSameSize(on);
            if (on && !sameSizeLib)
              loadSameSize()
                .then((lib) => setSameSizeLib(() => lib))
                .catch(() => {});
          }}
          className="mt-0.5"
        />
        <span>
          Make every page the same size
          <span className="text-muted block text-xs">
            Every page of the merged PDF becomes the size you pick, upright,
            with its content scaled to fit and centred. A page of another shape
            gets white space around it.
          </span>
        </span>
      </label>
      {sameSize && sameSizeLib && (
        <div
          role="group"
          aria-label="Page size for every page"
          className="flex flex-wrap gap-2 pl-6"
        >
          {sameSizeLib.MERGE_PAGE_SIZES.map((size) => (
            <ChipButton
              key={size.id}
              onClick={() => setPageSize(size.id)}
              disabled={busy}
              active={size.id === chosenPageSize(sameSizeLib)}
            >
              {size.label}
            </ChipButton>
          ))}
        </div>
      )}

      {rejectionsPanel}
      {error && <ErrorNote message={error} />}

      <RunBar>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-muted inline-flex items-center gap-1.5 text-xs">
            <Layers className="text-accent size-3.5" aria-hidden />
            {alternate
              ? "Pages alternate between the files shown above."
              : view
                ? view.lib.PAGE_MODE_COPY.runBar
                : "Files are combined in the order shown above."}
          </p>
          <RunReason
            reason={
              items.length < 2 || selectionError
                ? items.length === 0
                  ? "Add at least two PDFs first."
                  : items.length === 1
                    ? "Add one more PDF first."
                    : selectionError
                      ? "Fix the page range above first."
                      : null
                : null
            }
          >
            {(describedBy) => (
              <RunButton
                onClick={onMerge}
                busy={busy}
                describedBy={describedBy}
                disabled={items.length < 2 || selectionError}
                busyLabel="Merging…"
              >
                <Plus className="size-4" aria-hidden />
                {/* "files" once a photo is in the list: a photo is not a PDF
                    (review of lane w1, finding 5). Two literal labels, so
                    the label audit of the guides reads each. */}
                {items.some((item) => item.photo) ? (
                  <>
                    Merge {items.length} file{items.length === 1 ? "" : "s"}
                  </>
                ) : (
                  <>
                    Merge {items.length} PDF{items.length === 1 ? "" : "s"}
                  </>
                )}
              </RunButton>
            )}
          </RunReason>
        </div>
      </RunBar>
    </div>
  );
}

/**
 * One file's page selection, under its row: empty takes every page. The row
 * wraps it onto its own line, so a 375 px screen keeps the name readable.
 */
function PageSelection({
  id,
  item,
  value,
  error,
  onChange,
  onBlur,
}: {
  id: string;
  item: MergeItem;
  /** The box's text: the file's range, or in page mode the list's own. */
  value: string;
  error: string | null;
  onChange: (range: string) => void;
  onBlur: () => void;
}) {
  return (
    <div className="flex w-full flex-col gap-1 pl-7 sm:pl-28">
      <span className="flex items-center gap-2">
        <label htmlFor={id} className="text-muted shrink-0 text-xs">
          Pages
        </label>
        <input
          id={id}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder={`All (1-${item.pageCount})`}
          spellCheck={false}
          aria-label={`Pages of ${item.name} to merge, e.g. 1-3, 5 — empty for all`}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          draggable={false}
          onDragStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          className={cn(
            // 44 px tall on a phone, where it is a touch target.
            "bg-canvas/60 text-fg focus:border-accent/40 focus:ring-accent/50 rounded-ctl min-h-11 min-w-0 flex-1 border px-2.5 py-1 text-xs transition outline-none focus:ring-2 sm:min-h-0 sm:max-w-56",
            error ? "border-err/60" : "border-line",
          )}
        />
      </span>
      {error && (
        <span id={`${id}-error`} className="text-err text-xs">
          {error}
        </span>
      )}
    </div>
  );
}

/** Per-file rejection list: names + specific, honest reasons, dismissible. */
function RejectionsNote({
  rejections,
  onDismiss,
}: {
  rejections: Rejection[];
  onDismiss: () => void;
}) {
  if (rejections.length === 0) return null;
  return (
    <div
      role="alert"
      className="border-warn/40 bg-warn/10 text-warn rounded-panel flex flex-col gap-2 border px-4 py-3 text-sm"
    >
      <div className="flex items-start justify-between gap-3">
        <span className="flex items-center gap-2 font-medium">
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          {rejections.length} file{rejections.length === 1 ? "" : "s"}{" "}
          couldn&apos;t be added
        </span>
        <button
          type="button"
          onClick={onDismiss}
          className="text-warn hover:bg-warn/10 hover:text-warn rounded-ctl shrink-0 px-2 py-0.5 text-xs transition"
        >
          Dismiss
        </button>
      </div>
      <ul className="text-warn flex flex-col gap-1 pl-6 text-xs">
        {rejections.map((r, i) => {
          // The file's fix, when its refusal names one: Unlock PDF for a
          // locked file — the other files stay in the list meanwhile.
          const remedy = r.cause ? remedyFor(r.cause, "merge-pdf") : null;
          return (
            <li key={`${r.name}-${i}`} className={cn("list-disc", NAME_WRAP)}>
              <span className="text-warn font-medium">{r.name}</span> —{" "}
              {r.reason}
              {remedy && (
                <>
                  {" "}
                  <Link
                    href={remedy.href}
                    className="font-semibold underline underline-offset-2"
                  >
                    {remedy.label}
                  </Link>{" "}
                  {remedy.why}.
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default MergeRunner;
