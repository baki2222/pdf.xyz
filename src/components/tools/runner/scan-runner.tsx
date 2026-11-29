"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { regionalChoice, useRegionalPaper } from "../use-regional-paper";
import {
  ArrowDown,
  ArrowUp,
  Camera,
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
  SCAN_PAGE_SIZES,
  scanOutputName,
  scansToPdf,
  type ScanPageSizeId,
  type ScanResult,
} from "@/lib/pdf/scan-to-pdf";
import {
  pagePreview,
  photoThumbnail,
  preparePhotoPage,
  type QuarterTurns,
} from "@/lib/pdf/scan-browser";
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
  CAMERA_FALLBACK_LABEL,
  ScanCamera,
  cameraProblem,
  wantsLiveCamera,
} from "./scan-camera";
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
  // unfinished by a reload or a closed tab is offered back; until the reader
  // answers, nothing is written, so the old photos are not overwritten.
  const [offer, setOffer] = useState<ScanSessionPhoto[] | null>(null);
  const [persist, setPersist] = useState(false);
  const savedRef = useRef(new Set<string>());
  const writesRef = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    let live = true;
    void readScanSession().then((photos) => {
      if (!live) return;
      if (photos.length > 0) setOffer(photos);
      else setPersist(true);
    });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!persist) return;
    const snapshot = items.map(({ id, file, turns }) => ({ id, file, turns }));
    writesRef.current = writesRef.current
      .then(() => syncScanSession(snapshot, savedRef.current))
      .catch(() => {});
  }, [items, persist]);
  /** Delete the kept photos (after a download, a Clear, or Discard). */
  const forgetSession = () => {
    writesRef.current = writesRef.current
      .then(() => clearScanSession())
      .then(() => savedRef.current.clear())
      .catch(() => {});
  };

  const addFiles = useCallback(async (files: File[]) => {
    const accepted: File[] = [];
    const rejected: Rejection[] = [];
    // The ceiling (MAX_SCAN_PAGES): photos past it are turned away, by name.
    let room = MAX_SCAN_PAGES - itemsRef.current.length;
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
    forgetSession();
  };

  const restore = async () => {
    const photos = offer ?? [];
    setOffer(null);
    const restored: ScanItem[] = [];
    for (const photo of photos.slice(0, MAX_SCAN_PAGES)) {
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
      });
    }
    setItems((prev) => [...restored, ...prev].slice(0, MAX_SCAN_PAGES));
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
          prepare: (item) =>
            preparePhotoPage(item.file, item.turns, enhancement),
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
        summary={`${result.pages.length} page${result.pages.length === 1 ? "" : "s"} · ${SCAN_ENHANCEMENTS.find((e) => e.id === enhancement)!.label} · ${formatBytes(result.bytes.byteLength)}`}
        onReset={clearItems}
        output={outputFile(result.bytes, name)}
        onAdjust={reset}
        expectedPages={result.pages.length}
      >
        <button
          type="button"
          onClick={() => {
            downloadBytes(result.bytes, name);
            // Downloaded: the photos kept for a reload are deleted.
            forgetSession();
          }}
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
                enhancement={enhancement}
                busy={busy}
                onTurn={() => turn(item.id)}
                onUp={() => move(index, index - 1)}
                onDown={() => move(index, index + 1)}
                onRemove={() => remove(item.id)}
              />
            ))}
          </ol>
        </RunnerSection>
      )}

      {items.length > 0 && (
        <div className="grid gap-5 sm:grid-cols-2">
          <RunnerSection title="Clean-up">
            <div className="flex flex-wrap gap-2">
              {SCAN_ENHANCEMENTS.map((e) => (
                <ChipButton
                  key={e.id}
                  onClick={() => setEnhancement(e.id)}
                  disabled={busy}
                  active={e.id === enhancement}
                  title={e.hint}
                >
                  {e.label}
                </ChipButton>
              ))}
            </div>
            <p className="text-muted text-xs">
              {SCAN_ENHANCEMENTS.find((e) => e.id === enhancement)!.hint}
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
              Each photo fills its page; pages turn landscape for a wide photo.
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
      setProblem(cameraProblem(err));
    } finally {
      setOpening(false);
    }
  };
  if (stream)
    return (
      <ScanCamera
        stream={stream}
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
        one. Lay the page flat in good light and fill the frame with it — the
        photo is used as framed.
      </p>
    </div>
  );
}

function ScanTile({
  item,
  index,
  count,
  enhancement,
  busy,
  onTurn,
  onUp,
  onDown,
  onRemove,
}: {
  item: ScanItem;
  index: number;
  count: number;
  enhancement: ScanEnhancement;
  busy: boolean;
  onTurn: () => void;
  onUp: () => void;
  onDown: () => void;
  onRemove: () => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!item.thumbnail) return;
    // A frame later, so a pick of many photos draws its list first.
    const handle = requestAnimationFrame(() => {
      try {
        setPreview(pagePreview(item.thumbnail!, item.turns, enhancement));
      } catch {
        setPreview(null);
      }
    });
    return () => cancelAnimationFrame(handle);
  }, [item.thumbnail, item.turns, enhancement]);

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
          </span>
        </p>
        <p className="text-muted truncate text-xs" title={item.name}>
          {item.name}
        </p>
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
