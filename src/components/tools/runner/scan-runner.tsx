"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
} from "react";
import { regionalChoice, useRegionalPaper } from "../use-regional-paper";
import {
  ArrowDown,
  ArrowUp,
  Camera,
  Crop,
  Download,
  FileImage,
  RotateCw,
  X,
} from "lucide-react";
import { MAX_IMAGE_BYTES, MAX_IMAGE_MB } from "@/lib/tools/limits";
import {
  SCAN_ACCEPT,
  SCAN_CAMERA_ACCEPT,
  SCAN_FORMAT_LIST,
  SCAN_FORMAT_REFUSAL,
  isScanPhotoFile,
  sniffScanPhoto,
} from "@/lib/pdf/scan-formats";
import {
  SCAN_ENHANCEMENTS,
  type ScanEnhancement,
} from "@/lib/pdf/scan-enhance";
import {
  SCAN_MARGINS,
  SCAN_ORIENTATIONS,
  SCAN_PAGE_SIZES,
  scanOutputName,
  scansToPdf,
  type ScanMarginId,
  type ScanOrientationId,
  type ScanPageSizeId,
  type ScanResult,
} from "@/lib/pdf/scan-to-pdf";
import {
  pagePreview,
  photoThumbnail,
  preparePhotoPage,
  type QuarterTurns,
} from "@/lib/pdf/scan-browser";
import type { ScanCorners as Corners } from "@/lib/pdf/scan-perspective";
import { downloadBytes } from "@/lib/pdf/browser";
import { buttonVariants } from "@/components/ui/button";
import { cn, formatBytes } from "@/lib/utils";
import {
  ChipButton,
  Dropzone,
  ErrorNote,
  ResultPanel,
  RunButton,
  RunnerSection,
  Spinner,
  outputFile,
  reorder,
  useAsyncRun,
} from "./runner-kit";
import { RunBar } from "./run-bar";
import {
  HandoffLoadedBadge,
  HandoffLoading,
  HandoffProblem,
} from "./handoff-notice";
import { PrivacyLine } from "./stamp-controls";
import {
  ScanCamera,
  cameraBlockedByPolicy,
  cameraProblem,
  wantsLiveCamera,
} from "./scan-camera";
import { CAMERA_FALLBACK_LABEL } from "./scan-camera-copy";
import { CORNERS_LABEL, CORNERS_LOAD_FAILED } from "./scan-corners-copy";
import { useToolHandoff } from "./use-tool-handoff";
import {
  clearScanSession,
  readScanSession,
  syncScanSession,
  type ScanSessionPhoto,
} from "@/lib/pdf/scan-session-store";
import {
  MAX_SCAN_PAGES,
  SCAN_DISCARD_LABEL,
  SCAN_FULL_REASON,
  SCAN_PAGES_WARN_AT,
  SCAN_RESTORE_LABEL,
  scanCeilingNote,
  scanRestoreOffer,
} from "./scan-session-copy";

/**
 * The corner editor (audit scan-to-pdf#1), fetched when it is first opened.
 * Not next/dynamic, which throws a failed import to the error boundary: with
 * the chunk refused, the page list and the photos just taken were replaced by
 * "This tool hit an unexpected snag" (review, 2026-12-23; `./lazy-panel` has
 * the same history). A failure is a line on the tile, and a second press asks
 * the network again.
 */
const loadCornerEditor = () =>
  import("./scan-corners").then((m) => m.ScanCorners);
type CornerEditorProps = ComponentProps<
  Awaited<ReturnType<typeof loadCornerEditor>>
>;

/** Labels the page's steps and answers quote — one owner each. */
export const SCAN_CAMERA_LABEL = "Take photo";
export const SCAN_RUN_LABEL = "Create PDF";
export const SCAN_DOWNLOAD_LABEL = "Download PDF";

interface ScanItem {
  id: string;
  file: File;
  name: string;
  size: number;
  /** A small upright copy, previews are drawn from it. */
  thumbnail: ImageBitmap | null;
  turns: QuarterTurns;
  /** The page's corners in the photo; absent, the whole photo is the page. */
  corners?: Corners;
  /** This page's own clean-up; absent, it follows the Clean-up chips. */
  enhancement?: ScanEnhancement;
}

/** The page's select, the same box the other tools' selects use. */
const TILE_SELECT_CLASS =
  "border-line bg-wash text-fg focus:border-accent/40 rounded-ctl border px-3 py-1.5 text-sm outline-none min-h-11";

/** The summary's clean-up: one label, or "mixed" when pages differ. */
function cleanupSummary(used: readonly ScanEnhancement[]): string {
  const ids = [...new Set(used)];
  if (ids.length !== 1) return "Mixed clean-up";
  return SCAN_ENHANCEMENTS.find((e) => e.id === ids[0])!.label;
}

interface Rejection {
  name: string;
  reason: string;
}

export function ScanRunner() {
  const handoff = useToolHandoff("scan-to-pdf");
  const [items, setItems] = useState<ScanItem[]>([]);
  const [rejections, setRejections] = useState<Rejection[]>([]);
  const [loading, setLoading] = useState(0);
  const [enhancement, setEnhancement] = useState<ScanEnhancement>("document");
  // The page starts on the browser region's paper (A4, or Letter in a
  // Letter country) until a size is pressed (audit backlog #5).
  const regional = useRegionalPaper();
  const [chosenSize, setPageSize] = useState<ScanPageSizeId | null>(null);
  const pageSize: ScanPageSizeId =
    chosenSize ?? regionalChoice(SCAN_PAGE_SIZES, regional);
  const [orientation, setOrientation] = useState<ScanOrientationId>("auto");
  const [margin, setMargin] = useState<ScanMarginId>("none");
  const [progress, setProgress] = useState<string | null>(null);
  const idRef = useRef(0);
  const seededRef = useRef(false);
  // `null`: the run was stopped with Cancel, and there is nothing to show.
  const { busy, error, result, run, reset } = useAsyncRun<ScanResult | null>();
  const abortRef = useRef<AbortController | null>(null);
  // The run whose work has ended (its result may not be drawn yet).
  const settledRef = useRef<AbortController | null>(null);
  // Stop a run still going if the runner goes away.
  useEffect(() => () => abortRef.current?.abort(), []);

  // Release every thumbnail when the runner goes away.
  const itemsRef = useRef<ScanItem[]>([]);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  useEffect(
    () => () => itemsRef.current.forEach((item) => item.thumbnail?.close()),
    [],
  );

  // The session kept in this browser (audit scan-to-pdf#4): a scan left
  // unfinished by a reload or a closed tab is offered back. While the offer
  // is unanswered, photos added meanwhile are kept AFTER the old ones, so a
  // second reload loses neither (review of lane w1, findings 4 and 13: the
  // new photos used to be dropped, and nothing tested that the old ones
  // survived). Once a PDF is made the scan is finished and its photos are
  // deleted, whether it is downloaded or carried to another tool (finding
  // 2); Back to adjust keeps them again. All of it is held by
  // `scan-runner.test.tsx`, "kept session and page ceiling".
  const [offer, setOffer] = useState<ScanSessionPhoto[] | null>(null);
  const [persist, setPersist] = useState(false);
  const savedRef = useRef(new Set<string>());
  const writesRef = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    let live = true;
    void readScanSession().then((photos) => {
      if (!live) return;
      if (photos.length > 0) {
        for (const photo of photos) savedRef.current.add(photo.id);
        setOffer(photos);
      } else setPersist(true);
    });
    return () => {
      live = false;
    };
  }, []);
  /** Delete the kept photos (a Clear, Discard, or a made PDF). */
  const forgetSession = useCallback(() => {
    writesRef.current = writesRef.current
      .then(() => clearScanSession())
      .then(() => savedRef.current.clear())
      .catch(() => {});
  }, []);
  useEffect(() => {
    const strip = (list: readonly ScanSessionPhoto[]) =>
      list.map(({ id, file, turns, corners }) => ({
        id,
        file,
        turns,
        ...(corners ? { corners } : {}),
      }));
    // The old scan, while its offer is unanswered.
    const pending = !persist && offer ? strip(offer) : [];
    let snapshot: ScanSessionPhoto[] | null;
    if (result) {
      // Made: this scan is finished. An unanswered old scan stays.
      snapshot = pending.length > 0 ? pending : null;
    } else if (persist) {
      snapshot = strip(items);
    } else if (offer) {
      const old = new Set(offer.map((p) => p.id));
      // Write only when something changed: a mere visit must not refresh
      // the old scan's time and so stretch its lifetime.
      const changed =
        items.length > 0 || [...savedRef.current].some((id) => !old.has(id));
      if (!changed) return;
      snapshot = [...pending, ...strip(items)];
    } else return; // still reading what is kept
    if (snapshot === null) {
      forgetSession();
      return;
    }
    const write = snapshot;
    writesRef.current = writesRef.current
      .then(() => syncScanSession(write, savedRef.current))
      .catch(() => {});
  }, [items, persist, offer, result, forgetSession]);

  // Photos accepted but still being read: they hold their place under the
  // ceiling, so two picks that overlap cannot both see the full room
  // (review of lane w1, finding 10: 60 + 60 made 120 pages).
  const reservedRef = useRef(0);

  const addFiles = useCallback(async (files: File[]) => {
    const accepted: File[] = [];
    const rejected: Rejection[] = [];
    // The ceiling (MAX_SCAN_PAGES): photos past it are turned away, by name.
    let room = MAX_SCAN_PAGES - itemsRef.current.length - reservedRef.current;
    for (const file of files) {
      if (!isScanPhotoFile(file)) {
        rejected.push({ name: file.name, reason: SCAN_FORMAT_REFUSAL });
      } else if (file.size <= 0) {
        rejected.push({ name: file.name, reason: "File is empty." });
      } else if (file.size > MAX_IMAGE_BYTES) {
        rejected.push({
          name: file.name,
          reason: `Max ${MAX_IMAGE_MB} MB per photo.`,
        });
      } else if (room <= 0) {
        rejected.push({ name: file.name, reason: SCAN_FULL_REASON });
      } else {
        room -= 1;
        accepted.push(file);
      }
    }
    setRejections(rejected);
    if (!accepted.length) return;
    reservedRef.current += accepted.length;
    setLoading((n) => n + accepted.length);
    const added: ScanItem[] = [];
    const unreadable: Rejection[] = [];
    try {
      // One at a time: a phone holds one decoded photo, not a pick's worth.
      for (const file of accepted) {
        try {
          const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
          if (!sniffScanPhoto(head)) throw new Error("not an image");
          const thumbnail = await photoThumbnail(file);
          added.push({
            id: `${Date.now()}-${idRef.current++}`,
            file,
            name: file.name || `photo-${idRef.current}.jpg`,
            size: file.size,
            thumbnail,
            turns: 0,
          });
        } catch {
          unreadable.push({
            name: file.name,
            reason: "This photo could not be read — take or pick it again.",
          });
        }
      }
    } finally {
      setLoading((n) => Math.max(0, n - accepted.length));
      // The reservation becomes pages in the same step: a photo is always
      // in exactly one of the two counts the next pick reads.
      itemsRef.current = [...itemsRef.current, ...added];
      reservedRef.current -= accepted.length;
    }
    if (unreadable.length) setRejections([...rejected, ...unreadable]);
    setItems((prev) => [...prev, ...added]);
  }, []);

  useEffect(() => {
    if (seededRef.current) return;
    if (handoff.status === "ready" && handoff.files.length > 0) {
      seededRef.current = true;
      queueMicrotask(() => {
        void addFiles(handoff.files);
      });
    }
  }, [handoff.status, handoff.files, addFiles]);

  const move = (from: number, to: number) =>
    setItems((prev) => reorder(prev, from, to));
  const turn = (id: string) =>
    setItems((prev) =>
      prev.map((item) =>
        item.id === id
          ? { ...item, turns: ((item.turns + 1) % 4) as QuarterTurns }
          : item,
      ),
    );
  // The page whose corners are being set. Its photo is looked up by id, so
  // the editor goes when the page does.
  const [cropping, setCropping] = useState<string | null>(null);
  const cropped = items.findIndex((item) => item.id === cropping);
  const [CornerEditor, setCornerEditor] =
    useState<ComponentType<CornerEditorProps> | null>(null);
  const [cornersFailed, setCornersFailed] = useState(false);
  const openCorners = (id: string) => {
    setCropping(id);
    setCornersFailed(false);
    if (CornerEditor) return;
    loadCornerEditor().then(
      (editor) => setCornerEditor(() => editor),
      () => setCornersFailed(true),
    );
  };
  const setCorners = (id: string, corners: Corners | undefined) =>
    setItems((prev) =>
      prev.map((item) => (item.id === id ? { ...item, corners } : item)),
    );
  const setPageEnhancement = (id: string, value: ScanEnhancement) =>
    setItems((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, enhancement: value } : item,
      ),
    );
  /** The Clean-up chips: one choice for every page, hand-set ones included. */
  const applyToAll = (value: ScanEnhancement) => {
    setEnhancement(value);
    setItems((prev) =>
      prev.map((item) =>
        item.enhancement === undefined
          ? item
          : { ...item, enhancement: undefined },
      ),
    );
  };
  const remove = (id: string) =>
    setItems((prev) => {
      prev.find((item) => item.id === id)?.thumbnail?.close();
      return prev.filter((item) => item.id !== id);
    });
  const clearItems = () => {
    items.forEach((item) => item.thumbnail?.close());
    setItems([]);
    setRejections([]);
    reset();
    // While an old scan's offer is unanswered, the session effect keeps it
    // and drops only these photos.
    if (persist) forgetSession();
  };

  const restore = async () => {
    const photos = offer ?? [];
    setOffer(null);
    const restored: ScanItem[] = [];
    for (const photo of photos) {
      let thumbnail: ImageBitmap | null = null;
      try {
        thumbnail = await photoThumbnail(photo.file);
      } catch {
        thumbnail = null;
      }
      savedRef.current.add(photo.id);
      restored.push({
        id: photo.id,
        file: photo.file,
        name: photo.file.name,
        size: photo.file.size,
        thumbnail,
        turns: photo.turns,
        ...(photo.corners ? { corners: photo.corners } : {}),
      });
    }
    // Photos added since the offer stay; old pages past the ceiling are
    // turned away by name, never dropped unsaid (finding 10).
    const room = Math.max(
      0,
      MAX_SCAN_PAGES - itemsRef.current.length - reservedRef.current,
    );
    const kept = restored.slice(0, room);
    const dropped = restored.slice(room);
    for (const item of dropped) item.thumbnail?.close();
    if (dropped.length)
      setRejections(
        dropped.map((item) => ({ name: item.name, reason: SCAN_FULL_REASON })),
      );
    itemsRef.current = [...kept, ...itemsRef.current];
    setItems((prev) => [...kept, ...prev]);
    setPersist(true);
  };
  const discard = () => {
    setOffer(null);
    forgetSession();
    setPersist(true);
  };

  // Cancel unmounts with the run; the keyboard that pressed it goes back to
  // Create PDF, not to the top of the page.
  const runRowRef = useRef<HTMLDivElement>(null);
  const refocusRef = useRef(false);
  useEffect(() => {
    if (busy || !refocusRef.current) return;
    refocusRef.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body)
      runRowRef.current
        ?.querySelector<HTMLButtonElement>("[data-run-trigger]")
        ?.focus();
  }, [busy]);

  /**
   * One page at a time, start to finish: decode the photo, clean it up,
   * encode it into the PDF, let its pixels go, then the next photo, with a
   * turn of the event loop between steps, so the page repaints, the
   * progress line moves and Cancel is heard (`scansToPdf` with `prepare`,
   * the loop its tests hold). Perf sweep 2026-11-18, P1/P2: all 60 planes
   * were held, ~260 MB, then encoded in ONE ~20 s task, with no way to stop
   * it.
   */
  const onRun = () => {
    // A corner editor still on its way must not open over the page later.
    setCropping(null);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;
    const photos = items;
    const say = (line: string) => {
      if (!signal.aborted) setProgress(line);
    };
    void run(async () => {
      try {
        return await scansToPdf(photos, pageSize, {
          signal,
          layout: { orientation, margin },
          prepare: (item) =>
            preparePhotoPage(
              item.file,
              item.turns,
              item.enhancement ?? enhancement,
              item.corners,
            ),
          onPrepare: (page, total) =>
            say(`Preparing page ${page} of ${total}…`),
          onSave: () => say("Saving the PDF…"),
        });
      } catch (err) {
        if (!signal.aborted) throw err;
        // Stopped with Cancel: whatever the step in hand did, nothing is
        // shown, and the stopped run reports no "done" to the masthead or
        // a hidden tab's title (the reset ends its activity as cancelled).
        if (abortRef.current === controller) reset();
        return null;
      } finally {
        settledRef.current = controller;
        if (abortRef.current === controller) setProgress(null);
      }
    });
  };

  const onCancel = () => {
    const controller = abortRef.current;
    refocusRef.current = true;
    controller?.abort();
    // The work already ended, and its result is on its way to the screen
    // (the run waits for the result's ending, then renders): drop it. While
    // the work is still going, the run stops itself and resets (above), so
    // Create PDF stays busy until it has really stopped.
    if (controller && settledRef.current === controller) reset();
  };

  if (handoff.status === "loading") return <HandoffLoading />;

  if (result) {
    const name = scanOutputName();
    return (
      <ResultPanel
        title="Scan saved as PDF"
        summary={`${result.pages.length} page${result.pages.length === 1 ? "" : "s"} · ${cleanupSummary(result.pages.map((p) => p.enhancement))} · ${formatBytes(result.bytes.byteLength)}`}
        onReset={clearItems}
        output={outputFile(result.bytes, name)}
        onAdjust={reset}
        expectedPages={result.pages.length}
      >
        <button
          type="button"
          onClick={() => downloadBytes(result.bytes, name)}
          className={buttonVariants({ variant: "primary", size: "lg" })}
        >
          <Download className="size-4" aria-hidden />
          {SCAN_DOWNLOAD_LABEL}
        </button>
      </ResultPanel>
    );
  }

  return (
    <div data-scan-runner="" className="flex flex-col gap-4">
      <HandoffProblem handoff={handoff} toolName="Scan to PDF" />
      {handoff.status === "ready" && (
        <HandoffLoadedBadge
          origin={handoff.origin}
          count={handoff.files.length}
          skipped={handoff.skipped}
        />
      )}

      {offer && (
        <div
          role="region"
          aria-label="Unfinished scan"
          data-scan-restore=""
          className="border-line bg-wash rounded-panel flex flex-col gap-3 border p-3"
        >
          <p className="text-fg text-sm">{scanRestoreOffer(offer.length)}</p>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => void restore()}
              className={buttonVariants({ variant: "primary", size: "lg" })}
            >
              {`${SCAN_RESTORE_LABEL} ${offer.length} photo${offer.length === 1 ? "" : "s"}`}
            </button>
            <button
              type="button"
              onClick={discard}
              className={buttonVariants({ variant: "secondary", size: "lg" })}
            >
              {SCAN_DISCARD_LABEL}
            </button>
          </div>
        </div>
      )}

      <Dropzone
        pageTarget
        busy={busy}
        onFiles={(files) => void addFiles(files)}
        accept={SCAN_ACCEPT}
        multiple
        compact={items.length > 0}
        title="Drop photos here, or"
        hint={`${SCAN_FORMAT_LIST} photos · one page each · made into a PDF in your browser`}
      />

      <CameraButton
        disabled={busy}
        onFiles={(files) => void addFiles(files)}
        again={items.length > 0}
      />

      {items.length >= SCAN_PAGES_WARN_AT && (
        <p className="text-warn text-sm" role="status" data-scan-ceiling="">
          {scanCeilingNote(items.length)}
        </p>
      )}

      {loading > 0 && (
        <p className="text-muted text-sm" role="status">
          Reading {loading} photo{loading === 1 ? "" : "s"}…
        </p>
      )}
      {rejections.length > 0 && (
        <ErrorNote
          message={rejections.map((r) => `${r.name}: ${r.reason}`).join(" ")}
        />
      )}

      {items.length > 0 && (
        <RunnerSection
          title="Pages"
          aside={
            <span className="text-muted text-xs">
              {items.length} page{items.length === 1 ? "" : "s"}
            </span>
          }
        >
          <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((item, index) => (
              <ScanTile
                key={item.id}
                item={item}
                index={index}
                count={items.length}
                enhancement={item.enhancement ?? enhancement}
                onEnhancement={(value) => setPageEnhancement(item.id, value)}
                busy={busy}
                onCrop={() => openCorners(item.id)}
                corners={
                  item.id !== cropping || CornerEditor
                    ? undefined
                    : cornersFailed
                      ? "failed"
                      : "loading"
                }
                onTurn={() => turn(item.id)}
                onUp={() => move(index, index - 1)}
                onDown={() => move(index, index + 1)}
                onRemove={() => remove(item.id)}
              />
            ))}
          </ol>
          {CornerEditor && cropped >= 0 && !busy && (
            <CornerEditor
              key={cropping}
              file={items[cropped]!.file}
              page={`page ${cropped + 1}`}
              turns={items[cropped]!.turns}
              corners={items[cropped]!.corners}
              onApply={(corners) => {
                setCorners(items[cropped]!.id, corners);
                setCropping(null);
              }}
              onClose={() => setCropping(null)}
            />
          )}
        </RunnerSection>
      )}

      {items.length > 0 && (
        <div className="grid gap-5 sm:grid-cols-2">
          <RunnerSection title="Clean-up">
            <div className="flex flex-wrap gap-2">
              {SCAN_ENHANCEMENTS.map((e) => (
                <ChipButton
                  key={e.id}
                  onClick={() => applyToAll(e.id)}
                  disabled={busy}
                  active={e.id === enhancement}
                  title={e.hint}
                >
                  {e.label}
                </ChipButton>
              ))}
            </div>
            <p className="text-muted text-xs">
              {SCAN_ENHANCEMENTS.find((e) => e.id === enhancement)!.hint} This
              sets every page; change one page from its own list.
            </p>
          </RunnerSection>
          <RunnerSection title="Page size">
            <div className="flex flex-wrap gap-2">
              {SCAN_PAGE_SIZES.map((size) => (
                <ChipButton
                  key={size.id}
                  onClick={() => setPageSize(size.id)}
                  disabled={busy}
                  active={size.id === pageSize}
                >
                  {size.label}
                </ChipButton>
              ))}
            </div>
            <p className="text-muted text-xs">
              Each photo fills its page inside the margin.
            </p>
          </RunnerSection>
          <RunnerSection title="Orientation">
            <div className="flex flex-wrap gap-2">
              {SCAN_ORIENTATIONS.map((o) => (
                <ChipButton
                  key={o.id}
                  onClick={() => setOrientation(o.id)}
                  disabled={busy || pageSize === "fit"}
                  active={o.id === orientation}
                >
                  {o.label}
                </ChipButton>
              ))}
            </div>
            <p className="text-muted text-xs">
              {pageSize === "fit"
                ? "Fit to photo gives each page its photo's own shape."
                : "Auto turns a page landscape for a wide photo."}
            </p>
          </RunnerSection>
          <RunnerSection title="Margin">
            <div className="flex flex-wrap gap-2">
              {SCAN_MARGINS.map((m) => (
                <ChipButton
                  key={m.id}
                  onClick={() => setMargin(m.id)}
                  disabled={busy}
                  active={m.id === margin}
                >
                  {m.label}
                </ChipButton>
              ))}
            </div>
            <p className="text-muted text-xs">
              White space around each photo; None fills the page edge to edge.
            </p>
          </RunnerSection>
        </div>
      )}

      <PrivacyLine>
        Photos are made into a PDF on your device — nothing is uploaded.
      </PrivacyLine>

      {error && <ErrorNote message={error} />}
      {progress && (
        <p className="text-muted text-sm" role="status">
          {progress}
        </p>
      )}

      <RunBar>
        <div ref={runRowRef} className="flex justify-end gap-3">
          {items.length > 0 && (
            // Held while Create PDF runs, like every other input here: the
            // run has already read the photos (useAsyncRun also drops a
            // result that lands after a reset).
            <button
              type="button"
              onClick={() => {
                if (!busy) clearItems();
              }}
              aria-disabled={busy || undefined}
              className={buttonVariants({ variant: "secondary", size: "lg" })}
            >
              Clear
            </button>
          )}
          {busy && (
            <button
              type="button"
              onClick={onCancel}
              className={buttonVariants({ variant: "secondary", size: "lg" })}
            >
              Cancel
            </button>
          )}
          <RunButton
            onClick={onRun}
            busy={busy}
            disabled={items.length === 0 || loading > 0}
            busyLabel="Creating PDF…"
          >
            <FileImage className="size-4" aria-hidden />
            {SCAN_RUN_LABEL}
          </RunButton>
        </div>
      </RunBar>
    </div>
  );
}

/**
 * The camera. On a phone: a file input with `capture="environment"`, which
 * opens the rear camera straight away (no permission prompt). One photo per
 * opening on most phones, so it stays on screen as "add the next page".
 *
 * On a computer (a mouse pointer, and a browser that can stream a camera):
 * a live view (`./scan-camera`, audit scan-to-pdf#2), opened with
 * `getUserMedia` on the press, capturing as many pages as the reader likes.
 * With no camera or no permission it says so plainly and offers the file
 * picker, the same input, instead.
 */
function CameraButton({
  onFiles,
  disabled,
  again,
}: {
  onFiles: (files: File[]) => void;
  disabled: boolean;
  again: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const open = async () => {
    setProblem(null);
    if (!wantsLiveCamera()) {
      inputRef.current?.click();
      return;
    }
    setOpening(true);
    try {
      setStream(
        await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment", width: { ideal: 1920 } },
          audio: false,
        }),
      );
    } catch (err) {
      setProblem(cameraProblem(err, cameraBlockedByPolicy()));
    } finally {
      setOpening(false);
    }
  };
  if (stream)
    return (
      <ScanCamera
        stream={stream}
        disabled={disabled}
        onFiles={onFiles}
        onClose={() => setStream(null)}
      />
    );
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={() => {
          if (!disabled && !opening) void open();
        }}
        aria-disabled={disabled || undefined}
        className={cn(
          buttonVariants({
            variant: again ? "secondary" : "primary",
            size: "lg",
          }),
          "w-full sm:w-auto sm:self-start",
        )}
      >
        <Camera className="size-4" aria-hidden />
        {again ? `${SCAN_CAMERA_LABEL} of the next page` : SCAN_CAMERA_LABEL}
      </button>
      <input
        ref={inputRef}
        type="file"
        accept={SCAN_CAMERA_ACCEPT}
        capture="environment"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-scan-camera=""
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
      {problem && (
        <div role="alert" className="flex flex-col gap-1.5">
          <p className="text-warn text-sm">{problem}</p>
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className={cn(
              buttonVariants({ variant: "secondary", size: "lg" }),
              "w-full sm:w-auto sm:self-start",
            )}
          >
            <FileImage className="size-4" aria-hidden />
            {CAMERA_FALLBACK_LABEL}
          </button>
        </div>
      )}
      <p className="text-muted text-xs">
        On a phone this opens the camera; on a computer, its webcam, if it has
        one. Lay the page flat in good light. If the desk shows or the page
        leans, press {CORNERS_LABEL} on that page.
      </p>
    </div>
  );
}

function ScanTile({
  item,
  index,
  count,
  enhancement,
  onEnhancement,
  busy,
  corners,
  onCrop,
  onTurn,
  onUp,
  onDown,
  onRemove,
}: {
  item: ScanItem;
  index: number;
  count: number;
  enhancement: ScanEnhancement;
  /** The corner editor asked for from this page is not here yet. */
  corners?: "loading" | "failed";
  onEnhancement: (value: ScanEnhancement) => void;
  busy: boolean;
  onCrop: () => void;
  onTurn: () => void;
  onUp: () => void;
  onDown: () => void;
  onRemove: () => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!item.thumbnail) return;
    // A frame later, so a pick of many photos draws its list first.
    let live = true;
    const handle = requestAnimationFrame(() => {
      pagePreview(item.thumbnail!, item.turns, enhancement, item.corners).then(
        (url) => live && setPreview(url),
        () => live && setPreview(null),
      );
    });
    return () => {
      live = false;
      cancelAnimationFrame(handle);
    };
  }, [item.thumbnail, item.turns, item.corners, enhancement]);

  const label = `Page ${index + 1}`;
  return (
    <li
      data-scan-page={index + 1}
      className="border-line bg-wash rounded-panel flex min-w-0 items-center gap-3 border p-2"
    >
      <div className="bg-canvas rounded-tag grid h-16 w-16 shrink-0 place-items-center overflow-hidden">
        {preview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={preview}
            alt={`${label} preview`}
            className="max-h-full max-w-full object-contain"
          />
        ) : (
          <FileImage className="text-muted size-5" aria-hidden />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="text-fg truncate text-sm font-medium">
          {label}
          <span className="text-muted font-normal">
            {" "}
            · {formatBytes(item.size)}
            {item.corners && " · cropped"}
          </span>
        </p>
        <p className="text-muted truncate text-xs" title={item.name}>
          {item.name}
        </p>
        <select
          aria-label={`Clean-up for ${label.toLowerCase()}`}
          value={enhancement}
          aria-disabled={busy || undefined}
          onChange={(event) => {
            if (!busy) onEnhancement(event.target.value as ScanEnhancement);
          }}
          className={TILE_SELECT_CLASS}
        >
          {SCAN_ENHANCEMENTS.map((e) => (
            <option key={e.id} value={e.id}>
              {e.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => {
            if (!busy) onCrop();
          }}
          aria-disabled={busy || undefined}
          aria-label={`${CORNERS_LABEL} ${label.toLowerCase()}`}
          aria-busy={corners === "loading" || undefined}
          className={buttonVariants({ variant: "secondary", size: "md" })}
        >
          {corners === "loading" ? (
            <Spinner />
          ) : (
            <Crop className="size-4" aria-hidden />
          )}
          {CORNERS_LABEL}
        </button>
        {corners === "failed" && <ErrorNote message={CORNERS_LOAD_FAILED} />}
        <div className="flex flex-wrap gap-1">
          <TileButton
            label={`Rotate ${label.toLowerCase()}`}
            onClick={onTurn}
            disabled={busy}
          >
            <RotateCw className="size-4" aria-hidden />
          </TileButton>
          <TileButton
            label={`Move ${label.toLowerCase()} up`}
            onClick={onUp}
            disabled={busy || index === 0}
          >
            <ArrowUp className="size-4" aria-hidden />
          </TileButton>
          <TileButton
            label={`Move ${label.toLowerCase()} down`}
            onClick={onDown}
            disabled={busy || index === count - 1}
          >
            <ArrowDown className="size-4" aria-hidden />
          </TileButton>
          <TileButton
            label={`Remove ${label.toLowerCase()}`}
            onClick={onRemove}
            disabled={busy}
          >
            <X className="size-4" aria-hidden />
          </TileButton>
        </div>
      </div>
    </li>
  );
}

function TileButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={() => {
        if (!disabled) onClick();
      }}
      aria-disabled={disabled || undefined}
      aria-label={label}
      title={label}
      className="border-line bg-canvas text-muted hover:text-fg rounded-ctl inline-grid h-11 w-11 place-items-center border transition aria-disabled:cursor-not-allowed aria-disabled:opacity-40"
    >
      {children}
    </button>
  );
}

export default ScanRunner;
