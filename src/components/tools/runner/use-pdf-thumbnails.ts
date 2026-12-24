"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
// Type-only: the pass over the pages (with pdfjs's loader) is imported when a
// document is actually opened, below. Statically it rode every page-grid
// tool's first load for a visitor who had not picked a file yet.
import type { Thumbnail } from "@/lib/pdf/render-utils";

/** Where the hook gets its pass: an object, for the reason `pageImageDeps` is. */
export const thumbnailDeps: {
  renderer: () => Promise<
    Pick<typeof import("@/lib/pdf/render"), "openThumbnails">
  >;
} = {
  renderer: () => import("@/lib/pdf/render"),
};

export type ThumbnailStatus = "idle" | "rendering" | "done" | "error";

/**
 * Default cap on how many pages render *eagerly* on load. Documents at or under
 * this size render fully up front (unchanged behavior); larger ones render the
 * first `EAGER_LIMIT` pages and then fill the rest in as they scroll into view,
 * bounding both up-front work and peak object-URL memory for huge PDFs.
 */
export const EAGER_LIMIT = 60;

export interface UsePdfThumbnailsOptions {
  enabled?: boolean;
  /** Override how many pages render eagerly before lazy loading kicks in. */
  eagerLimit?: number;
  /**
   * Draw the most recently requested page first. For a long board scrolled
   * fast (Merge PDF's page grid): the tiles on screen asked last, and in
   * request order they waited behind every tile already scrolled past.
   * Eager pages, if any, still go first and in order.
   */
  newestFirst?: boolean;
}

export interface PdfThumbnails {
  /** One slot per page; `null` until that page has rendered. */
  thumbs: (Thumbnail | null)[];
  /** How many pages have rendered so far (eager + lazy). */
  rendered: number;
  /** Status of the initial eager pass. */
  status: ThumbnailStatus;
  /** True when not every page renders eagerly — the rest load on scroll. */
  capped: boolean;
  /** How many pages render eagerly for this document. */
  eagerCount: number;
  /** Ask for a specific page's preview (used by lazy, in-view tiles). */
  requestPage: (index: number) => void;
  /** After `status` "error": open the document again and draw its pages. */
  retry: () => void;
}

/**
 * Progressively render real page thumbnails for a loaded PDF, parsing the
 * document once and rasterizing pages on demand.
 *
 * The first `eagerLimit` pages render immediately; any page beyond that is
 * rendered only when `requestPage(index)` is called (the runners wire this to an
 * on-screen check), so a 900-page PDF never rasterizes 900 bitmaps up front.
 *
 * Memory & lifecycle: every object URL we create is tracked and revoked on
 * unmount or when the source changes; the pdfjs document is destroyed and all
 * in-flight renders are aborted on teardown, so switching files or unmounting
 * never leaks work or memory. State is initialized from props and the hook is
 * keyed by file upstream, so a new document mounts it fresh.
 *
 * Failures are non-fatal: on error the slots stay `null` and callers fall back
 * to the placeholder tile, so the tool keeps working even if previews can't render.
 * They may only be a connection that went, so a failed pass can be run again:
 * by `retry` (the "Try again" of `PreviewStatus`), and once by itself when the
 * browser says it is back online, which also serves the boards that show no
 * status line (the viewer's sidebar, Merge PDF's page grid). Pages asked for
 * in the meantime are drawn then.
 */
export function usePdfThumbnails(
  bytes: Uint8Array,
  pageCount: number,
  options: UsePdfThumbnailsOptions = {},
): PdfThumbnails {
  const {
    enabled = true,
    eagerLimit = EAGER_LIMIT,
    newestFirst = false,
  } = options;
  const total = Math.max(0, pageCount);
  const eagerCount = Math.min(total, Math.max(0, eagerLimit));
  const capped = enabled && total > eagerCount;

  const [thumbs, setThumbs] = useState<(Thumbnail | null)[]>(() =>
    new Array(total).fill(null),
  );
  const [status, setStatus] = useState<ThumbnailStatus>(() =>
    enabled && eagerCount > 0 ? "rendering" : "idle",
  );

  const [attempt, nextAttempt] = useReducer((n: number) => n + 1, 0);
  // Set while the document is open: draws again what a pass left undrawn.
  const redraw = useRef<(() => void) | null>(null);
  const retry = useCallback(() => {
    setStatus("rendering");
    if (redraw.current) redraw.current();
    else nextAttempt();
  }, []);
  // Pages asked for and not drawn: a pass that failed leaves them to the next.
  const asked = useRef<number[]>([]);

  // Stable handle to the current effect's request function; reset on teardown so
  // a late call from an unmounted tile is a harmless no-op.
  const requestRef = useRef<(index: number) => void>(() => {});

  useEffect(() => {
    if (!enabled || total <= 0) {
      queueMicrotask(() => {
        setStatus("idle");
      });
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    let draw: (again?: boolean) => Promise<void> = async () => {};
    let failing = false;
    const failed = () => {
      if (signal.aborted) return;
      failing = true;
      setStatus("error");
      window.addEventListener("online", retry, { once: true, signal });
    };
    /** Draw what is asked for; a part that did not arrive fails the pass. */
    const pass = (again?: boolean) =>
      draw(again).then(() => {
        if (failing && !signal.aborted) setStatus("done");
        failing = false;
      }, failed);
    requestRef.current = (index) => {
      asked.current.push(index);
      void pass();
    };

    (async () => {
      try {
        const { openThumbnails } = await thumbnailDeps.renderer();
        draw = await openThumbnails(bytes, {
          asked: asked.current,
          total,
          eagerCount,
          newestFirst,
          signal,
          onThumbnail: (thumb) =>
            setThumbs((prev) => {
              const next = prev.slice();
              next[thumb.index] = thumb;
              return next;
            }),
          onEagerDone: () => setStatus("done"),
          onMissing: failed,
        });
        redraw.current = () => void pass(true);
        await pass();
      } catch {
        failed();
      }
    })();

    return () => {
      controller.abort();
      requestRef.current = () => {};
      redraw.current = null;
    };
  }, [bytes, total, eagerCount, enabled, newestFirst, attempt, retry]);

  const requestPage = useCallback((index: number) => {
    requestRef.current(index);
  }, []);

  const rendered = useMemo(
    () => thumbs.reduce((count, thumb) => (thumb ? count + 1 : count), 0),
    [thumbs],
  );

  return { thumbs, rendered, status, capped, eagerCount, requestPage, retry };
}
