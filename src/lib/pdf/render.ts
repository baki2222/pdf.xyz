import {
  clampPixelRatio,
  countUndecodedImages,
  rasterPageScale,
  renderDimensions,
  type Thumbnail,
} from "./render-utils";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";
import { awaitPdfjsDocument, loadPdfjs } from "./pdfjs";
import {
  DEFAULT_JPEG_QUALITY,
  RASTER_MAX_DEVICE_PX,
  RASTER_MIME,
  clampJpegQuality,
  type RasterFormat,
} from "./pdf-to-image";

/**
 * Browser-only PDF rasterizer built on pdfjs-dist. Everything here is loaded
 * lazily via dynamic `import()` and touches the DOM (canvas, object URLs), so
 * this module must only ever be called from client code — never at module load,
 * on the server, or in a plain Node test. The pure math lives in "./render-utils".
 *
 * Design notes:
 *  - The pdfjs worker is bundled locally (privacy-first: no CDN request).
 *  - Pages render at their *base* orientation (rotation 0); the UI applies the
 *    display rotation via CSS, so a page's rotation stays a single source of
 *    truth across the rotate/organize/select tools.
 *  - A document is parsed **once** into a `ThumbnailRenderer`; individual pages
 *    are then rasterized on demand. This lets the UI eagerly render the first N
 *    pages and lazily render the rest as they scroll into view — without
 *    re-parsing a large PDF for every batch.
 *  - pdfjs may transfer (detach) the ArrayBuffer it is handed, so we always give
 *    it a private copy — the caller's bytes must stay intact for the real op.
 *  - Each render can be cancelled promptly via an AbortSignal.
 */

export interface RenderPageOptions {
  /** Target CSS width in px for the thumbnail (device pixels are derived). */
  targetWidth?: number;
  /** Device pixel ratio to render at (clamped internally). */
  pixelRatio?: number;
  /** Canvas background; defaults to white so transparent PDFs read cleanly. */
  background?: string;
  /** Stop rendering promptly when this aborts. */
  signal?: AbortSignal;
  /**
   * `"base"` (default) renders the unrotated page for tiles that apply a
   * rotation in CSS; `"displayed"` applies the page's own `/Rotate`, so the
   * pixels are in the same frame as coordinates a reader would use.
   */
  orientation?: "base" | "displayed";
  /**
   * Draw the page turned this many degrees clockwise from its unrotated
   * shape, in place of `orientation`: the page as a tool will write it out
   * (Rotate's and Organize's pending turns), not as the file holds it now.
   */
  rotation?: number;
}

/**
 * A parsed PDF whose pages can be rasterized one at a time. Hold onto it for the
 * lifetime of a document view and call `destroy()` when done to free pdfjs.
 */
export interface ThumbnailRenderer {
  /** Number of pages in the document. */
  readonly numPages: number;
  /**
   * Rasterize a single 0-based page to a PNG object URL. Returns `null` for an
   * out-of-range index, an aborted signal, or a per-page render failure — never
   * throws — so callers keep their placeholder tile. The owner must revoke the
   * returned URL when finished with it.
   */
  renderPage(
    index: number,
    options?: RenderPageOptions,
  ): Promise<Thumbnail | null>;
  /** Release the pdfjs document and worker resources. Idempotent. */
  destroy(): Promise<void>;
}

/**
 * Parse `bytes` once and return a renderer for on-demand page rasterization.
 * Rejects only if the document can't be loaded at all (so callers can fall back
 * to placeholders); individual page failures are swallowed by `renderPage`.
 */
export async function createThumbnailRenderer(
  bytes: Uint8Array,
  base: RenderPageOptions = {},
): Promise<ThumbnailRenderer> {
  // Bounds pdf.js lacks (hostile matrix CO-03/06/08, STAMP-14): ./pdfjs-guard.
  const guard = await import("./pdfjs-guard");
  // A preview: an image over its raster budget is skipped by pdf.js before
  // it decodes it (CO-08), so its page's tile shows the rest of the page;
  // a page whose images together pass the page budget is drawn as a note.
  const preflight = await guard.preflightPdfjsOpen(bytes);
  const { previewOptions } = preflight;
  const pdfjs = await loadPdfjs();
  // Hand pdfjs a private copy; it may detach the buffer it receives.
  const data = bytes.slice();
  const loadingTask = pdfjs.getDocument({
    data,
    ...PDFJS_DOCUMENT_DEFAULTS,
    ...previewOptions,
  });
  const doc = await awaitPdfjsDocument(loadingTask);
  let numPages: number;
  try {
    numPages = guard.pdfjsPageCount(doc.numPages);
  } catch (err) {
    await loadingTask.destroy().catch(() => {});
    throw err;
  }
  let destroyed = false;

  const renderPage = async (
    index: number,
    options: RenderPageOptions = {},
  ): Promise<Thumbnail | null> => {
    if (destroyed) return null;
    const signal = options.signal ?? base.signal;
    if (signal?.aborted) return null;
    if (!Number.isInteger(index) || index < 0 || index >= numPages) {
      return null;
    }

    let page;
    try {
      page = await doc.getPage(index + 1);
    } catch {
      return null; // Can't even fetch the page — keep the placeholder.
    }
    if (signal?.aborted) return null;

    let task: { promise: Promise<void>; cancel: () => void } | null = null;
    const onAbort = () => task?.cancel();
    if (signal) signal.addEventListener("abort", onAbort, { once: true });

    try {
      // Base orientation by default (the rotate/organize tiles turn it in CSS);
      // "displayed" bakes the page's own /Rotate in, for overlays drawn in the
      // frame a reader sees.
      const orientation = options.orientation ?? base.orientation ?? "base";
      const turned = options.rotation ?? base.rotation;
      const rotation =
        turned !== undefined
          ? turned
          : orientation === "displayed"
            ? page.rotate
            : 0;
      const baseViewport = page.getViewport({ scale: 1, rotation });
      const dims = renderDimensions(
        baseViewport.width,
        baseViewport.height,
        options.targetWidth ?? base.targetWidth,
        options.pixelRatio ?? base.pixelRatio ?? 1,
      );
      const viewport = page.getViewport({ scale: dims.scale, rotation });

      const canvas = document.createElement("canvas");
      const width = Math.max(1, Math.floor(viewport.width));
      const height = Math.max(1, Math.floor(viewport.height));
      canvas.width = width;
      canvas.height = height;

      // A page whose images together pass the page budget is not decoded:
      // its tile says why, in the page's own shape (never a blank tile).
      const note = guard.pageImageVerdict(preflight, page.ref);
      if (note !== null) {
        // A base-orientation tile is turned by the page's /Rotate where it
        // is shown: the note is drawn turned back, to read upright there.
        guard.drawPageNote(
          canvas,
          note,
          turned === undefined && rotation === 0 ? page.rotate : 0,
        );
      } else {
        const background = options.background ?? base.background ?? "#ffffff";
        task = page.render({ canvas, viewport, background });
        await task.promise;
      }

      if (signal?.aborted) {
        canvas.width = 0;
        canvas.height = 0;
        return null;
      }

      const url = await canvasToUrl(canvas);
      // Release the backing bitmap now that the PNG is captured.
      canvas.width = 0;
      canvas.height = 0;
      if (!url) return null;
      if (signal?.aborted) {
        URL.revokeObjectURL(url);
        return null;
      }
      return note === null
        ? { index, url, width, height }
        : { index, url, width, height, note };
    } catch (err) {
      if (signal?.aborted || isRenderingCancelled(pdfjs, err)) return null;
      // Not this page's fault, and worth another try: the caller says so.
      guard.rethrowPartMissing(err);
      return null; // Any other per-page failure: fall back to the placeholder.
    } finally {
      if (signal) signal.removeEventListener("abort", onAbort);
      page.cleanup();
    }
  };

  const destroy = async () => {
    if (destroyed) return;
    destroyed = true;
    try {
      doc.cleanup();
    } catch {
      // best-effort
    }
    await loadingTask.destroy().catch(() => {});
  };

  return { numPages, renderPage, destroy };
}

export interface OpenThumbnailsOptions {
  /** Pages asked for one by one. The caller adds to it; a drawn page leaves. */
  asked: number[];
  total: number;
  /** The first pages, drawn without being asked for, before any other. */
  eagerCount: number;
  /** Take the page asked for last first. */
  newestFirst: boolean;
  /** Stops the pass, closes the document and revokes every URL it made. */
  signal: AbortSignal;
  onThumbnail: (thumb: Thumbnail) => void;
  /** Every eager page was tried: one that failed does not hold this back. */
  onEagerDone: () => void;
  /**
   * A page is left out because a part did not arrive. Said at once: each page
   * after it may wait for the part too, a second at a time.
   */
  onMissing: () => void;
  /** Opens the document in place of `createThumbnailRenderer`, for a test. */
  open?: typeof createThumbnailRenderer;
}

/**
 * The pass behind a page board (`usePdfThumbnails`): open the document once,
 * and get back what draws the eager pages and then the `asked` ones, each page
 * once, one at a time. Call it again after adding to `asked`. It lives here
 * and not in the hook so that no page's first load carries it.
 *
 * Rejects when the document does not open, with `asked` untouched, so another
 * pass can serve what this one was asked for. The drawing itself rejects, after
 * every page it could draw, when a part pdf.js needs did not arrive: those
 * pages are asked for again, so calling it once more is the next try. Called
 * with `again` while it is drawing, it puts them back into that pass, and the
 * page being drawn too if that one fails: it began before the next try.
 */
export async function openThumbnails(
  bytes: Uint8Array,
  {
    asked,
    total,
    eagerCount,
    newestFirst,
    signal,
    onThumbnail,
    onEagerDone,
    onMissing,
    open,
  }: OpenThumbnailsOptions,
): Promise<(again?: boolean) => Promise<void>> {
  const nothing = async () => {};
  if (signal.aborted) return nothing;
  const base = {
    pixelRatio: clampPixelRatio(window.devicePixelRatio || 1),
    signal,
  };
  const renderer = await (open
    ? open(bytes, base)
    : createThumbnailRenderer(bytes, base));
  const close = () => void renderer.destroy().catch(() => {});
  if (signal.aborted) {
    close();
    return nothing;
  }
  const urls: string[] = [];
  signal.addEventListener("abort", () => {
    close();
    for (const url of urls) URL.revokeObjectURL(url);
  });

  const claimed = new Set<number>();
  let eager = 0;
  let missing: { pages: number[]; error: unknown } | null = null;
  let current = -1;
  let stale = -1;
  const askAgain = () => {
    asked.push(...(missing?.pages ?? []));
    missing = null;
  };
  const pass = async () => {
    while (!signal.aborted && (eager < eagerCount || asked.length > 0)) {
      const isEager = eager < eagerCount;
      const index = isEager
        ? eager++
        : (newestFirst ? asked.pop() : asked.shift())!;
      if (!Number.isInteger(index) || index < 0 || index >= total) continue;
      if (claimed.has(index)) continue;
      claimed.add(index);
      current = index;
      const thumb = await renderer.renderPage(index).catch((error: unknown) => {
        claimed.delete(index);
        if (stale === index) asked.push(index);
        else {
          missing = { pages: [...(missing?.pages ?? []), index], error };
          if (!signal.aborted) onMissing();
        }
        return null;
      });
      current = stale = -1;
      if (thumb && signal.aborted) URL.revokeObjectURL(thumb.url);
      else if (thumb) {
        urls.push(thumb.url);
        onThumbnail(thumb);
      }
      if (isEager && eager === eagerCount && !signal.aborted && !missing)
        onEagerDone();
    }
    const failed = missing as { error: unknown } | null;
    if (failed && !signal.aborted) {
      askAgain();
      throw failed.error;
    }
  };
  // One pass at a time: whoever asks during one waits for its outcome.
  let drawing: Promise<void> | null = null;
  return (again) => {
    if (again) {
      stale = current;
      askAgain();
    }
    return (drawing ??= pass().finally(() => (drawing = null)));
  };
}

export interface RenderThumbnailsOptions extends RenderPageOptions {
  /** Only render the first `maxPages` pages (used for cover thumbnails). */
  maxPages?: number;
  /** Explicit 0-based page indices to render, in order (overrides `maxPages`). */
  pages?: number[];
  /** Called once per successfully-rendered page, in the given order. */
  onThumbnail: (thumb: Thumbnail) => void;
}

/**
 * Progressively rasterize a set of pages to PNG object URLs, invoking
 * `onThumbnail` as each finishes. Resolves when all requested pages are done or
 * the signal aborts. A failure to load pdfjs or the document rejects the promise
 * so callers can fall back gracefully; per-page failures are swallowed.
 */
export async function renderThumbnails(
  bytes: Uint8Array,
  {
    targetWidth,
    pixelRatio = 1,
    background = "#ffffff",
    signal,
    maxPages = Number.POSITIVE_INFINITY,
    pages,
    onThumbnail,
  }: RenderThumbnailsOptions,
): Promise<void> {
  if (typeof document === "undefined") return;
  if (signal?.aborted) return;

  const renderer = await createThumbnailRenderer(bytes, {
    targetWidth,
    pixelRatio,
    background,
  });

  try {
    const indices =
      pages ??
      Array.from(
        { length: Math.min(renderer.numPages, Math.max(0, maxPages)) },
        (_, i) => i,
      );

    for (const index of indices) {
      if (signal?.aborted) break;
      const thumb = await renderer.renderPage(index, { signal });
      if (signal?.aborted) {
        if (thumb) URL.revokeObjectURL(thumb.url);
        break;
      }
      if (!thumb) continue;
      onThumbnail(thumb);
      await nextFrame(); // Yield to keep the UI responsive between pages.
    }
  } finally {
    await renderer.destroy();
  }
}

/** Render just the first page of a PDF — a cover thumbnail. Never throws. */
export async function renderFirstPage(
  bytes: Uint8Array,
  options: Omit<
    RenderThumbnailsOptions,
    "onThumbnail" | "maxPages" | "pages"
  > = {},
): Promise<Thumbnail | null> {
  let cover: Thumbnail | null = null;
  try {
    await renderThumbnails(bytes, {
      ...options,
      maxPages: 1,
      onThumbnail: (thumb) => {
        cover = thumb;
      },
    });
  } catch {
    return null;
  }
  return cover;
}

/* ------------------------------------------------------------------ *
 *  Full-page rasterization (PDF → PNG / JPG)
 * ------------------------------------------------------------------ */

/** One rendered page: encoded image bytes plus its bitmap dimensions. */
export interface RasterPage {
  /** 0-based index of the source page. */
  index: number;
  /** Encoded image bytes — PNG or JPEG per the requested format. */
  bytes: Uint8Array;
  /** Rendered bitmap width, in device pixels. */
  width: number;
  /** Rendered bitmap height, in device pixels. */
  height: number;
  /** Source page width, in PDF points. */
  pageWidth: number;
  /** Source page height, in PDF points. */
  pageHeight: number;
  /**
   * Resolution this page was ACTUALLY rendered at, in DPI. Equal to the
   * requested DPI unless {@link RasterPage.dpiCapped}.
   */
  dpi: number;
  /**
   * True when the requested DPI would have exceeded `RASTER_MAX_DEVICE_PX` on
   * a side, so the page was rendered at the lower `dpi`. A tool that names a
   * DPI to the user has to say so when this is set.
   */
  dpiCapped: boolean;
  /**
   * Images on this page that pdfjs could not decode, and which are therefore
   * MISSING from `bytes` — the engine's own verdict, counted so a tool can say
   * so instead of handing back a confidently blank picture. Normally 0.
   */
  undecodedImages: number;
}

/**
 * The rendered-canvas context handed to an {@link RasterizeOptions.onCanvas}
 * hook: the bitmap size (device px) plus the source page size (PDF points), so a
 * caller can map point-space geometry onto the pixels.
 */
export interface RasterCanvasInfo {
  /** 0-based index of the source page. */
  index: number;
  /** Rendered bitmap width, in device pixels. */
  width: number;
  /** Rendered bitmap height, in device pixels. */
  height: number;
  /** Source page width, in PDF points. */
  pageWidth: number;
  /** Source page height, in PDF points. */
  pageHeight: number;
}

export interface RasterizeOptions {
  /** Output image format. */
  format: RasterFormat;
  /** Target resolution in dots-per-inch (PDF user space is 72 dpi). */
  dpi?: number;
  /** JPEG quality in [0, 1]; ignored for PNG. */
  quality?: number;
  /** Canvas background; defaults to white (JPEG has no alpha channel). */
  background?: string;
  /**
   * Leave whatever the page does not paint transparent, instead of painting
   * `background` under it — PDF to PNG's "Transparent background"
   * (2026-11-07). pdf.js creates its context with `alpha: false` whenever it
   * is handed a canvas, so this hands it an alpha context instead. PNG only:
   * {@link rasterizePdf} drops it for a JPEG, which has no alpha channel.
   */
  transparent?: boolean;
  /** Convert rendered pixels to grayscale before encoding. */
  grayscale?: boolean;
  /**
   * The 0-based pages to render, in the order given; omitted means every
   * page. Indices the document does not have are skipped. Progress counts
   * (`onProgress`) are out of this many pages, not the document's.
   */
  pages?: readonly number[];
  /**
   * Mutate each page's canvas in place just before it is encoded — after any
   * grayscale pass. Used to paint solid redaction boxes directly over the
   * pixels so the underlying content is destroyed, not merely covered.
   */
  onCanvas?: (canvas: HTMLCanvasElement, page: RasterCanvasInfo) => void;
  /** Abort promptly between and within pages. */
  signal?: AbortSignal;
  /** Invoked as each page finishes, in page order. */
  onPage?: (page: RasterPage) => void;
  /** Invoked after each page with running progress counts. */
  onProgress?: (done: number, total: number) => void;
  /**
   * Opt in to keeping going past a page that fails to render or encode: the
   * page is reported here, left out of the result, and the next page runs.
   * Without it a failed page rejects the whole call, which is right for a
   * tool whose output must hold every page (Redact, Grayscale) and wrong for
   * one that hands back separate images (PDF to JPG/PNG): there, one bad page
   * near the end of a long run used to cost every page already rendered
   * (audit #37).
   */
  onPageFailed?: (failure: RasterPageFailure) => void;
}

/** A page {@link capturePdfPages} skipped under `onPageFailed`. */
export interface RasterPageFailure {
  /** 0-based index of the source page. */
  index: number;
  /** What went wrong, in the words a rejection would have used. */
  message: string;
}

/**
 * Rasterize every page of a PDF to encoded image bytes, entirely in the browser
 * (privacy-first: nothing is uploaded, and the pdfjs worker is bundled locally).
 * Pages render at their embedded rotation so the image matches how the page is
 * displayed.
 *
 * Rejects if the document can't be parsed, or if a page genuinely fails to
 * render or encode — a converter must never silently drop pages. With
 * `onPageFailed` such a page is instead reported there and skipped, never
 * dropped in silence. An aborted signal resolves early with the pages
 * produced so far.
 */
export async function rasterizePdf(
  bytes: Uint8Array,
  { format, quality, grayscale = false, onPage, ...rest }: RasterizeOptions,
): Promise<RasterPage[]> {
  const toRasterPage = ({ data, ...page }: CapturedPage<Uint8Array>) => ({
    ...page,
    bytes: data,
  });
  const encode = rasterCapture(format, { quality, grayscale });
  // Fetched beside the pages, not before them. Its failure is seen where it
  // is awaited; the empty catch only keeps it from being reported twice.
  const stamp = import("./image-dpi-stamp");
  stamp.catch(() => {});
  const pages = await capturePdfPages(bytes, {
    ...rest,
    // A grayscale JPEG is encoded from the luminance plane by
    // `rasterCapture`, which reads the pixels itself; desaturating the canvas
    // first would be a second full pass over every pixel for nothing.
    grayscale: grayscale && format !== "jpg",
    transparent: rest.transparent === true && format === "png",
    // Stamped here because only here is the DPI the page really got known
    // (after the pixel ceiling); no encoder writes one (image-dpi-stamp.ts).
    capture: async (canvas, { dpi }): Promise<Uint8Array | null> => {
      const image = await encode(canvas);
      return image && (await stamp).stampImageDpi(image, dpi);
    },
    onPage: onPage && ((page) => onPage(toRasterPage(page))),
  });
  return pages.map(toRasterPage);
}

/**
 * PDF to JPG's and PDF to PNG's Black & white pages (`./raster-bilevel`),
 * fetched with the grey JPEG encoder as one chunk (`./gray-output` says why:
 * a chunk of its own was one more entry in the runtime every page loads).
 */
export async function rasterizePdfBilevel(
  bytes: Uint8Array,
  options: Omit<RasterizeOptions, "grayscale" | "transparent" | "background">,
): Promise<RasterPage[]> {
  const { rasterizeBilevel } = await import("./gray-output");
  return rasterizeBilevel(bytes, options);
}

/**
 * The encode step of {@link rasterizePdf}: canvas → image bytes.
 *
 * Grayscale JPEG does NOT go through the browser's encoder. `canvas.toBlob`
 * only writes three-component (YCbCr) JPEGs, so "grayscale" would be neutral
 * pixels in a colour container — the defect grayscale-output.test.ts was
 * written for, one tool over. It is encoded from the luminance plane by
 * `encodeGrayJpeg` instead: a genuine one-component JPEG, which is also
 * smaller. The encoder is loaded only when this path runs.
 *
 * PNG (colour or grayscale) and colour JPEG use the browser's encoder; a
 * grayscale PNG is the canvas after the grayscale pass, so its pixels are
 * grey in an RGB(A) PNG.
 */
export function rasterCapture(
  format: RasterFormat,
  { quality, grayscale = false }: { quality?: number; grayscale?: boolean },
): (canvas: HTMLCanvasElement) => Promise<Uint8Array | null> {
  const mime = RASTER_MIME[format];
  const encodeQuality =
    format === "jpg"
      ? clampJpegQuality(quality ?? DEFAULT_JPEG_QUALITY)
      : undefined;
  if (format === "jpg" && grayscale) {
    return async (canvas) => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const { encodeGrayJpeg } = await import("./gray-output");
      return encodeGrayJpeg(
        luminancePlane(data),
        canvas.width,
        canvas.height,
        encodeQuality,
      );
    };
  }
  return (canvas) => canvasToImageBytes(canvas, mime, encodeQuality);
}

/** One rendered page, captured by {@link CapturePagesOptions.capture}. */
export interface CapturedPage<T> extends RasterCanvasInfo {
  /** Whatever the capture hook made of the rendered canvas. */
  data: T;
  /** See {@link RasterPage.dpi}. */
  dpi: number;
  /** See {@link RasterPage.dpiCapped}. */
  dpiCapped: boolean;
  /** See {@link RasterPage.undecodedImages}. */
  undecodedImages: number;
}

export interface CapturePagesOptions<T> extends Omit<
  RasterizeOptions,
  "format" | "quality" | "onPage"
> {
  /**
   * Turn each rendered canvas into the caller's own page payload — runs after
   * the grayscale pass and `onCanvas`, and in place of the browser's image
   * encoder. The canvas is released as soon as this settles, so a caller that
   * needs the pixels in another form (a luminance plane, say) takes them here
   * and keeps only what it produced: nothing page-sized is retained across the
   * document. Returning `null` fails the page, exactly as a failed encode does.
   * `page.dpi` is the resolution really used ({@link RasterPage.dpi}).
   */
  capture: (
    canvas: HTMLCanvasElement,
    page: RasterCanvasInfo & { dpi: number },
  ) => Promise<T | null> | T | null;
  /** Invoked as each page finishes, in page order. */
  onPage?: (page: CapturedPage<T>) => void;
  /** Invoked once, after the document parses and before any page renders. */
  onDocument?: (info: RasterDocumentInfo) => void;
  /**
   * The longest side, in device pixels, a page may be drawn at; a page too
   * large for `dpi` is drawn lower and its record says so (`dpiCapped`).
   * Defaults to {@link RASTER_MAX_DEVICE_PX}, the figure the PDF to JPG/PNG
   * pages quote. Compare PDF's overlay passes a smaller one (2,000 px), so
   * each page it holds is at most 4 megapixels.
   */
  maxDevicePx?: number;
}

/** Document-level facts a capture caller may want to carry into its output. */
export interface RasterDocumentInfo {
  numPages: number;
  /**
   * The source's title — the Info dictionary's /Title, else XMP `dc:title` —
   * or null when it has none (or its metadata cannot be read).
   */
  title: string | null;
}

/**
 * The page loop behind {@link rasterizePdf}, with the encode step handed to the
 * caller. Same guarantees: rejects on a page that fails to render or capture
 * (or, with `onPageFailed`, reports and skips it), resolves early (with the
 * pages so far) on abort.
 */
export async function capturePdfPages<T>(
  bytes: Uint8Array,
  {
    dpi = 150,
    background = "#ffffff",
    transparent = false,
    grayscale = false,
    pages: only,
    onCanvas,
    capture,
    signal,
    onPage,
    onDocument,
    onProgress,
    onPageFailed,
    maxDevicePx = RASTER_MAX_DEVICE_PX,
  }: CapturePagesOptions<T>,
): Promise<CapturedPage<T>[]> {
  if (typeof document === "undefined") return [];
  const guard = await import("./pdfjs-guard");
  // This path writes pixels: a page without its image would be a wrong
  // document, so an image over its raster budget refuses the file (CO-08),
  // and a page whose images together pass the page budget refuses it by
  // that page's number, before any page is drawn.
  const preflight = await guard.preflightPdfjsOpen(bytes);
  guard.refuseOverBudgetImages(preflight);
  const pdfjs = await loadPdfjs();
  // Hand pdfjs a private copy; it may detach the buffer it receives.
  const data = bytes.slice();
  const loadingTask = pdfjs.getDocument({ data, ...PDFJS_DOCUMENT_DEFAULTS });
  const doc = await awaitPdfjsDocument(loadingTask);

  const pages: CapturedPage<T>[] = [];

  try {
    const numPages = guard.pdfjsPageCount(doc.numPages);
    if (onDocument) {
      onDocument({ numPages, title: await documentTitle(doc) });
    }
    const order = only
      ? only.filter((i) => Number.isInteger(i) && i >= 0 && i < numPages)
      : Array.from({ length: numPages }, (_, i) => i);
    await guard.refuseOverBudgetPages(preflight, order, (i) =>
      doc.getPage(i + 1),
    );
    const total = order.length;
    // Pages finished either way — rendered, or failed and reported — so a
    // skipped page still moves the bar.
    let done = 0;
    onProgress?.(0, total);
    for (const i of order) {
      if (signal?.aborted) break;

      let page: Awaited<ReturnType<typeof doc.getPage>> | null = null;
      let task: { promise: Promise<void>; cancel: () => void } | null = null;
      const onAbort = () => task?.cancel();
      if (signal) signal.addEventListener("abort", onAbort, { once: true });

      try {
        // Inside the try: a page object pdf.js cannot read is a failed PAGE,
        // reported like a failed render, not a failed document.
        page = await doc.getPage(i + 1);
        // Cancelled meanwhile: there was no task yet for `onAbort` to stop,
        // and one that starts now may wait for a part that never comes.
        if (signal?.aborted) break;
        // Render at the page's embedded rotation (the default viewport rotation)
        // so the exported image matches the page as it is displayed.
        const base = page.getViewport({ scale: 1 });
        // The scale AND the verdict on it: a page too large for `dpi` is
        // rendered lower, and the page record below carries that fact out.
        // The cap is passed, not left to the default, so the call names the
        // figure the PDF to JPG/PNG pages quote (`maxDevicePx` defaults to it).
        const fit = rasterPageScale(base.width, base.height, dpi, maxDevicePx);
        const viewport = page.getViewport({ scale: fit.scale });

        const canvas = document.createElement("canvas");
        const width = Math.max(1, Math.floor(viewport.width));
        const height = Math.max(1, Math.floor(viewport.height));
        canvas.width = width;
        canvas.height = height;

        task = transparent
          ? page.render({
              canvas: null,
              canvasContext: canvas.getContext("2d", { alpha: true })!,
              viewport,
              background: "rgba(0,0,0,0)",
            })
          : page.render({ canvas, viewport, background });
        await task.promise;

        // Read pdfjs's decode verdicts BEFORE `page.cleanup()` in the finally
        // block clears the object pools. Safe here by construction: pdfjs
        // blocks the operator list on each image dependency, so every image
        // this page paints has resolved by the time the render promise does.
        const undecodedImages =
          countUndecodedImages(page.objs as never, i) +
          countUndecodedImages(page.commonObjs as never, i);

        if (signal?.aborted) {
          canvas.width = 0;
          canvas.height = 0;
          break;
        }

        if (grayscale) grayscaleCanvas(canvas);
        const info: RasterCanvasInfo = {
          index: i,
          width,
          height,
          pageWidth: base.width,
          pageHeight: base.height,
        };
        // Let the caller paint over the pixels (e.g. redaction boxes) before the
        // image is encoded — this is what makes the covered content unrecoverable.
        onCanvas?.(canvas, info);
        const captured = await capture(canvas, { ...info, dpi: fit.dpi });
        // Release the backing bitmap now that the page is captured.
        canvas.width = 0;
        canvas.height = 0;

        if (signal?.aborted) break;
        if (captured === null) {
          throw new Error(`Page ${i + 1} could not be encoded.`);
        }

        const rendered: CapturedPage<T> = {
          ...info,
          data: captured,
          dpi: fit.dpi,
          dpiCapped: fit.dpiCapped,
          undecodedImages,
        };
        pages.push(rendered);
        onPage?.(rendered);
        onProgress?.(++done, total);
        await nextFrame(); // Yield so the UI stays responsive between pages.
      } catch (err) {
        if (signal?.aborted || isRenderingCancelled(pdfjs, err)) break;
        // Out of memory is not this page's fault: the next page, and the next
        // file, would fail the same way. Rethrown as itself, before the
        // skip-and-note branch and the plain-Error wrapping, so a batch's
        // `batchHalt` can see it and stop.
        if (err instanceof RangeError) throw err;
        // Nor is a map or a decoder that did not arrive: no file is made
        // with the page left out, and the next run asks for the part again.
        guard.rethrowPartMissing(err);
        const message = `Page ${i + 1} could not be rendered.`;
        if (!onPageFailed) throw new Error(message);
        onPageFailed({ index: i, message });
        onProgress?.(++done, total);
      } finally {
        if (signal) signal.removeEventListener("abort", onAbort);
        page?.cleanup();
      }
    }
  } finally {
    try {
      doc.cleanup();
    } catch {
      // best-effort
    }
    await loadingTask.destroy().catch(() => {});
  }

  return pages;
}

/** The document's own title, as a viewer would show it; null when absent. */
async function documentTitle(doc: {
  getMetadata(): Promise<{
    info: object;
    metadata: { get(name: string): unknown } | null;
  }>;
}): Promise<string | null> {
  try {
    const { info, metadata } = await doc.getMetadata();
    const candidates = [
      (info as { Title?: unknown }).Title,
      metadata?.get("dc:title"),
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.trim()) return candidate;
    }
  } catch {
    // Unreadable metadata is not a reason to fail a render.
  }
  return null;
}

/** Rec. 601 luma of one pixel — the single definition both helpers below use. */
function luma(r: number, g: number, b: number): number {
  return Math.round(r * 0.299 + g * 0.587 + b * 0.114);
}

/** Convert RGBA image data to luminance grayscale in-place. */
export function grayscaleImageData(data: Uint8ClampedArray): void {
  for (let i = 0; i + 2 < data.length; i += 4) {
    const gray = luma(data[i]!, data[i + 1]!, data[i + 2]!);
    data[i] = gray;
    data[i + 1] = gray;
    data[i + 2] = gray;
  }
}

/**
 * The luminance plane of RGBA image data: one byte per pixel, row-major, the
 * same value {@link grayscaleImageData} would write into each colour channel.
 * This is what a genuinely single-channel (DeviceGray) image is made from.
 */
export function luminancePlane(data: Uint8ClampedArray): Uint8Array {
  const plane = new Uint8Array(data.length >> 2);
  for (let i = 0, p = 0; p < plane.length; i += 4, p++) {
    plane[p] = luma(data[i]!, data[i + 1]!, data[i + 2]!);
  }
  return plane;
}

function grayscaleCanvas(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  grayscaleImageData(image.data);
  ctx.putImageData(image, 0, 0);
}

/** Encode a canvas to image bytes, falling back to a data URL when needed. */
async function canvasToImageBytes(
  canvas: HTMLCanvasElement,
  mime: string,
  quality: number | undefined,
): Promise<Uint8Array | null> {
  const blob = await new Promise<Blob | null>((resolve) => {
    if (typeof canvas.toBlob === "function") {
      canvas.toBlob((result) => resolve(result), mime, quality);
    } else {
      resolve(null);
    }
  });
  if (blob) return new Uint8Array(await blob.arrayBuffer());
  try {
    return dataUrlToBytes(canvas.toDataURL(mime, quality));
  } catch {
    return null;
  }
}

/** Decode a base64 `data:` URL into raw bytes. */
function dataUrlToBytes(dataUrl: string): Uint8Array | null {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  const binary = atob(dataUrl.slice(comma + 1));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function isRenderingCancelled(
  pdfjs: Awaited<ReturnType<typeof loadPdfjs>>,
  err: unknown,
): boolean {
  return err instanceof pdfjs.RenderingCancelledException;
}

/** Turn a canvas into a PNG object URL, falling back to a data URL. */
function canvasToUrl(canvas: HTMLCanvasElement): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob === "function") {
      canvas.toBlob(
        (blob) => resolve(blob ? URL.createObjectURL(blob) : null),
        "image/png",
      );
      return;
    }
    try {
      resolve(canvas.toDataURL("image/png"));
    } catch {
      resolve(null);
    }
  });
}

/** Resolve on the next animation frame (or a macrotask if rAF is unavailable). */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}
