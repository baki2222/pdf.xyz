import type { isolatePageContent as IsolatePageContent } from "./content-isolation";
import type { PDFDict, PDFDocument, PDFEmbeddedPage, PDFPage } from "pdf-lib";
import type { drawFieldIn } from "./auto-text";
import type { repairFieldTree } from "./form-tree";
import { PdfDecodeBudgetError, asDecodeBudgetRefusal } from "./decode-budget";
import { PdfEncryptedError, PdfEngineError } from "./engine";
import { outputName } from "./files";
import { loadPdfLib, type PdfLibModule } from "./pdf-lib";
import { viewerRotation } from "./rotation";
import { loadPdf, stampProducer } from "./stamp";
import {
  assertFormFieldTextDrawable,
  formTextsDrawnOnRegeneration,
} from "./unicode-font";
import {
  OVERLAY_PAGINGS,
  type OverlayFit,
  type OverlayPaging,
} from "./offered-kinds";

/**
 * Content isolation (`./content-isolation`) runs only when a page is written,
 * so it is imported at call time: a static import put it in the first load of
 * every page whose runner imports this engine (hostile lane l06, 2026-11-08).
 */
const isolatePageContent = async (
  page: Parameters<typeof IsolatePageContent>[0],
): ReturnType<typeof IsolatePageContent> =>
  (await import("./content-isolation")).isolatePageContent(
    page,
    await loadPdfLib(),
  );

/**
 * Overlay one PDF onto another, entirely in-browser with pdf-lib. The
 * overlay/stamp document's page(s) are embedded as Form XObjects into the base
 * document and drawn on each base page — on top, behind the page's own content,
 * or on top with a Multiply blend — as real vector content, not a raster, so
 * text and graphics in both documents stay crisp and selectable.
 *
 * GEOMETRY CONTRACT — both pages as a VIEWER shows them:
 *  - the base page's frame is its visible box (CropBox ∩ MediaBox, the box
 *    pdf.js and Acrobat display) turned by its `/Rotate`;
 *  - the overlay is what a viewer shows of the overlay page: only its visible
 *    box, turned by ITS `/Rotate`, plus the appearance of any visible
 *    annotation or form field on it (a viewer paints those; a bare page embed
 *    would not).
 * So a letterhead lands upright at the top of a `/Rotate 90` page, inside a
 * page cropped by the Crop tool, and a stamp cropped out of a scan brings only
 * the stamp. `overlay-output.test.ts` holds this against pdf.js renders of the
 * output bytes, for bases and overlays made by our own Crop and Rotate tools.
 *
 * The geometry and page-mapping are pure functions ({@link placeOverlay},
 * {@link fitOverlayRect}, {@link overlayPageIndexFor}) so they can also be
 * unit-tested with plain numbers.
 */

// The offered scale modes live in the offered-kinds leaf, where the tool page's
// answer reads them too; re-exported so existing importers keep working.
export type {
  OverlayFit,
  OverlayFitOption,
  OverlayPageScope,
  OverlayPaging,
  OverlayPagingOption,
} from "./offered-kinds";
export {
  OVERLAY_FITS,
  OVERLAY_PAGE_SCOPES,
  OVERLAY_PAGINGS,
} from "./offered-kinds";

/** Where the overlay goes relative to the base page's own content. */
export type OverlayLayer = "front" | "back" | "multiply";

export interface OverlayLayerOption {
  id: OverlayLayer;
  label: string;
  hint: string;
  /** Opening phrase for the result summary: "<done> all N pages". */
  done: string;
}

/** The layering modes offered in the UI; `front` is the default. */
export const OVERLAY_LAYERS: readonly OverlayLayerOption[] = [
  {
    id: "front",
    label: "On top",
    hint: "Draw the overlay over the page, for stamps and marks. An opaque overlay hides what is under it.",
    done: "Placed on top of",
  },
  {
    id: "back",
    label: "Behind content",
    hint: "Draw the overlay under the page's own content, for letterheads and backgrounds. If your base PDF paints its own opaque background (a scan, for example), that background hides the overlay: use Multiply instead.",
    done: "Placed behind the content of",
  },
  {
    id: "multiply",
    label: "Multiply",
    hint: "Draw on top, but let the overlay's white areas drop out so the page shows through. Works for letterheads over scanned pages.",
    done: "Blended (multiply) onto",
  },
] as const;

/** A download name for an overlaid document, derived from the base file. */
export function overlayOutputName(sourceName: string): string {
  return outputName(sourceName || "document", "overlay");
}

/** Clamp an opacity into pdf-lib's meaningful [0, 1] range; NaN → fully opaque. */
export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0, value));
}

export interface OverlayRectInput {
  /** Overlay width as a viewer shows it, in points. */
  overlayWidth: number;
  /** Overlay height as a viewer shows it, in points. */
  overlayHeight: number;
  /** Base page width as a viewer shows it, in points. */
  pageWidth: number;
  /** Base page height as a viewer shows it, in points. */
  pageHeight: number;
  fit: OverlayFit;
}

export interface OverlayRect {
  /** Bottom-left x in the base page's VIEWER frame (origin at its bottom-left). */
  x: number;
  /** Bottom-left y in the base page's viewer frame. */
  y: number;
  width: number;
  height: number;
}

/**
 * Compute where and how large to draw an overlay page on a base page.
 *  - `fit`     : scale down/up to fit inside the page, preserving aspect ratio,
 *                centered — the safe default (no cropping, no distortion).
 *  - `stretch` : scale each axis independently to exactly cover the page.
 *  - `actual`  : keep the overlay's own size, centered (may overhang the page).
 */
export function fitOverlayRect(input: OverlayRectInput): OverlayRect {
  const {
    overlayWidth: ow,
    overlayHeight: oh,
    pageWidth: pw,
    pageHeight: ph,
    fit,
  } = input;
  // Degenerate sizes can't be scaled sensibly — fall back to covering the page.
  if (ow <= 0 || oh <= 0 || pw <= 0 || ph <= 0) {
    return { x: 0, y: 0, width: Math.max(0, pw), height: Math.max(0, ph) };
  }
  if (fit === "stretch") {
    return { x: 0, y: 0, width: pw, height: ph };
  }
  if (fit === "actual") {
    return { x: (pw - ow) / 2, y: (ph - oh) / 2, width: ow, height: oh };
  }
  const scale = Math.min(pw / ow, ph / oh);
  const width = ow * scale;
  const height = oh * scale;
  return { x: (pw - width) / 2, y: (ph - height) / 2, width, height };
}

/** A rectangle in PDF user space: bottom-left corner plus size. */
export interface PdfBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export { viewerRotation };

export interface PlaceOverlayInput {
  /** The base page's visible box (CropBox ∩ MediaBox), in content space. */
  pageBox: PdfBox;
  /** The base page's `/Rotate`, degrees clockwise. */
  pageRotation: number;
  /** Width of the embedded overlay form (its visible box, unrotated). */
  formWidth: number;
  /** Height of the embedded overlay form (its visible box, unrotated). */
  formHeight: number;
  /** The overlay page's own `/Rotate`, degrees clockwise. */
  overlayRotation: number;
  fit: OverlayFit;
}

/** The arguments for pdf-lib's `drawPage`, in the base page's content space. */
export interface OverlayPlacement {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Counter-clockwise degrees about (x, y). */
  rotate: number;
}

/**
 * Place an embedded overlay page so it looks, in the base page's viewer frame,
 * exactly as the overlay page looks in its own.
 *
 * 1. Fit the overlay's VISUAL size (swapped for a 90/270 overlay) into the
 *    page's VISUAL size (swapped for a 90/270 page) — a rect in the viewer
 *    frame.
 * 2. The unrotated form must be turned clockwise by the overlay's own
 *    rotation to look right; find the corner of that rect its local origin
 *    lands on.
 * 3. Map that corner into content space (the convention `placeStamp` uses)
 *    and turn the form by `pageRotation − overlayRotation` counter-clockwise:
 *    the page rotation cancels the viewer's turn, the overlay rotation
 *    re-applies the overlay's.
 */
export function placeOverlay(input: PlaceOverlayInput): OverlayPlacement {
  const r = viewerRotation(input.pageRotation);
  const o = viewerRotation(input.overlayRotation);
  const { x: cx, y: cy, width: cw, height: ch } = input.pageBox;
  const overlaySwap = o === 90 || o === 270;
  const v = overlayViewerRect(input);
  // The corner of the viewer rect the form's own origin ends up on.
  const ux = v.x + (o === 180 || o === 270 ? v.width : 0);
  const uy = v.y + (o === 90 || o === 180 ? v.height : 0);
  const width = overlaySwap ? v.height : v.width;
  const height = overlaySwap ? v.width : v.height;
  const rotate = (((r - o) % 360) + 360) % 360;
  switch (r) {
    case 90:
      return { x: cx + cw - uy, y: cy + ux, width, height, rotate };
    case 180:
      return { x: cx + cw - ux, y: cy + ch - uy, width, height, rotate };
    case 270:
      return { x: cx + uy, y: cy + ch - ux, width, height, rotate };
    default:
      return { x: cx + ux, y: cy + uy, width, height, rotate };
  }
}

/**
 * Step 1 of {@link placeOverlay} on its own: the overlay's rectangle in the
 * base page's VIEWER frame (points from the bottom-left of the page as read,
 * y up). The preview draws this rectangle (audit overlay-pdf#6); placeOverlay
 * maps the same one into content space, so the two cannot disagree.
 */
export function overlayViewerRect(input: PlaceOverlayInput): OverlayRect {
  const r = viewerRotation(input.pageRotation);
  const o = viewerRotation(input.overlayRotation);
  const { width: cw, height: ch } = input.pageBox;
  const pageSwap = r === 90 || r === 270;
  const overlaySwap = o === 90 || o === 270;
  return fitOverlayRect({
    overlayWidth: overlaySwap ? input.formHeight : input.formWidth,
    overlayHeight: overlaySwap ? input.formWidth : input.formHeight,
    pageWidth: pageSwap ? ch : cw,
    pageHeight: pageSwap ? cw : ch,
    fit: input.fit,
  });
}

/** What the placement preview draws for one base page. */
export interface OverlayPreviewPlan {
  /** The base page as a reader sees it, in points. */
  sheet: { width: number; height: number };
  /**
   * The overlay's rectangle on it, in points from the TOP-left as read; null
   * when this page gets no overlay (left out of the pages, or paging ran out).
   */
  rect: PdfBox | null;
  /** Where the run draws it, in content space ({@link placeOverlay}). */
  placement: OverlayPlacement | null;
  /** 0-based overlay page this base page takes, or -1. */
  overlayIndex: number;
}

const previewDocs = new WeakMap<Uint8Array, Promise<PDFDocument>>();
function previewDoc(
  bytes: Uint8Array,
  load: (b: Uint8Array) => Promise<PDFDocument>,
): Promise<PDFDocument> {
  let found = previewDocs.get(bytes);
  if (!found) {
    found = load(bytes);
    previewDocs.set(bytes, found);
  }
  return found;
}

/**
 * Base page `baseIndex` as {@link overlayPdf} will draw on it: the overlay
 * page its paging gives it, sized and placed by {@link placeOverlay} from the
 * same boxes and rotations the run reads (audit overlay-pdf#6).
 */
export async function overlayPreviewPlan(
  baseBytes: Uint8Array,
  overlayBytes: Uint8Array,
  baseIndex: number,
  options: Pick<OverlayOptions, "fit" | "paging" | "pages"> = {},
): Promise<OverlayPreviewPlan> {
  const base = await previewDoc(baseBytes, loadPdf);
  const overlay = await previewDoc(overlayBytes, loadOverlay);
  const baseCount = base.getPageCount();
  const at = Math.min(Math.max(0, baseIndex), baseCount - 1);
  const page = base.getPage(at);
  const pageBox = visibleBox(page);
  const pageRotation = page.getRotation().angle;
  const r = viewerRotation(pageRotation);
  const sheet =
    r === 90 || r === 270
      ? { width: pageBox.height, height: pageBox.width }
      : { width: pageBox.width, height: pageBox.height };
  // The selected pages take the overlay pages in turn, as overlayPdf maps them.
  const selected =
    options.pages === undefined
      ? null
      : [...new Set(options.pages)]
          .filter((i) => Number.isInteger(i) && i >= 0 && i < baseCount)
          .sort((a, b) => a - b);
  const k = selected ? selected.indexOf(at) : at;
  const overlayIndex =
    k < 0
      ? -1
      : overlayPageIndexFor(
          k,
          overlay.getPageCount(),
          options.paging ?? "repeat",
        );
  if (overlayIndex < 0)
    return { sheet, rect: null, placement: null, overlayIndex: -1 };
  const source = overlay.getPage(overlayIndex);
  const form = visibleBox(source);
  const input = {
    pageBox,
    pageRotation,
    formWidth: form.width,
    formHeight: form.height,
    overlayRotation: viewerRotation(source.getRotation().angle),
    fit: options.fit ?? "fit",
  };
  const v = overlayViewerRect(input);
  return {
    sheet,
    rect: {
      x: v.x,
      y: sheet.height - v.y - v.height,
      width: v.width,
      height: v.height,
    },
    placement: placeOverlay(input),
    overlayIndex,
  };
}

/**
 * The 0-based overlay page to use for a given base page.
 *  - `repeat`: always the first overlay page.
 *  - `cycle` : walk the overlay pages in order, wrapping around.
 *  - `last`  : walk them in order, then keep the last one.
 *  - `once`  : walk them in order, then nothing.
 * Returns -1 when no overlay page applies (none exist, or `once` ran out).
 */
export function overlayPageIndexFor(
  baseIndex: number,
  overlayCount: number,
  paging: OverlayPaging,
): number {
  if (overlayCount <= 0 || baseIndex < 0) return -1;
  switch (paging) {
    case "repeat":
      return 0;
    case "last":
      return Math.min(baseIndex, overlayCount - 1);
    case "once":
      return baseIndex < overlayCount ? baseIndex : -1;
    case "cycle":
      return baseIndex % overlayCount;
  }
}

/**
 * The distinct overlay page indices we must embed to overlay `baseCount` pages.
 *  - `repeat`: just page 0.
 *  - `cycle`, `last`, `once`: the first `min(overlayCount, baseCount)` pages —
 *    every index those in-order mappings can actually reach, and no more.
 */
export function neededOverlayIndices(
  baseCount: number,
  overlayCount: number,
  paging: OverlayPaging,
): number[] {
  if (overlayCount <= 0 || baseCount <= 0) return [];
  if (paging === "repeat") return [0];
  const count = Math.min(overlayCount, baseCount);
  return Array.from({ length: count }, (_, k) => k);
}

export interface OverlayOptions {
  /** Overlay opacity in [0, 1]; defaults to fully opaque. */
  opacity?: number;
  /** How the overlay is sized onto each page; defaults to `fit`. */
  fit?: OverlayFit;
  /** Which overlay page maps to each base page; defaults to `repeat`. */
  paging?: OverlayPaging;
  /** On top, behind the page's content, or multiplied on top; defaults to `front`. */
  layer?: OverlayLayer;
  /**
   * 0-based base pages to overlay, in any order; every page when omitted.
   * The selected pages take the overlay pages in turn, in page order: the
   * lowest gets overlay page 1, the next overlay page 2, whatever the gap
   * between them. Pages not listed are unchanged.
   */
  pages?: readonly number[];
}

export interface OverlayResult {
  bytes: Uint8Array;
  /** Base page count (equal to the output page count). */
  pageCount: number;
  /** Number of pages in the overlay document. */
  overlayPageCount: number;
  fit: OverlayFit;
  paging: OverlayPaging;
  opacity: number;
  layer: OverlayLayer;
  /**
   * 1-based overlay pages the mapping used that show nothing (no content
   * stream and no visible annotation), so the base pages mapped to them were
   * left as they were. The runner names them; a silent skip reads as a bug.
   */
  skippedBlankOverlayPages: number[];
  /** Base pages that actually received an overlay (fewer when some were skipped). */
  overlaidPageCount: number;
  /** The 0-based base pages selected, sorted; `null` when every page was. */
  pages: number[] | null;
}

const GENERIC_APPLY_FAILURE =
  "The overlay PDF couldn't be applied — it may use features we can't process yet.";

/**
 * Overlay `overlayBytes` onto every page of `baseBytes`, or only the pages in
 * `options.pages`. The base document's page count and page sizes are
 * preserved; only overlaid content is added.
 */
export async function overlayPdf(
  baseBytes: Uint8Array,
  overlayBytes: Uint8Array,
  options: OverlayOptions = {},
): Promise<OverlayResult> {
  const opacity = clampOpacity(options.opacity ?? 1);
  const fit = options.fit ?? "fit";
  const paging = options.paging ?? "repeat";
  const layer = options.layer ?? "front";

  const base = await loadPdf(baseBytes);
  const baseCount = base.getPageCount();
  if (baseCount === 0) {
    throw new PdfEngineError("The base PDF has no pages to overlay.");
  }

  // Validate the overlay and read its page count up front, with clear copy.
  const overlayDoc = await loadOverlay(overlayBytes);
  const overlayCount = overlayDoc.getPageCount();
  if (overlayCount === 0) {
    throw new PdfEngineError("The overlay PDF has no pages.");
  }

  const selected =
    options.pages === undefined
      ? null
      : [...new Set(options.pages)]
          .filter((i) => Number.isInteger(i) && i >= 0 && i < baseCount)
          .sort((a, b) => a - b);
  if (selected && selected.length === 0) {
    throw new PdfEngineError(
      `None of the selected pages is in the base PDF, which has ${baseCount} page${baseCount === 1 ? "" : "s"}.`,
    );
  }
  const targets = selected ?? Array.from({ length: baseCount }, (_, i) => i);

  const lib = await loadPdfLib();
  const indices = neededOverlayIndices(targets.length, overlayCount, paging);
  const embedded = await embedOverlayPages(
    lib,
    base,
    overlayDoc,
    indices,
    paging,
  );
  const skippedBlankOverlayPages = indices
    .filter((i) => !embedded.has(i))
    .map((i) => i + 1);
  if (embedded.size === 0) {
    throw new PdfEngineError(
      skippedBlankOverlayPages.length === 1
        ? `Overlay page ${skippedBlankOverlayPages[0]} is blank, so there is nothing to overlay.`
        : `The overlay pages used here (${skippedBlankOverlayPages.join(", ")}) are all blank, so there is nothing to overlay.`,
    );
  }

  // Draw each base page with its mapped overlay. The same embedded page is
  // reused across base pages, so a repeated stamp is stored once.
  try {
    const pages = base.getPages();
    let overlaidPageCount = 0;
    for (let k = 0; k < targets.length; k += 1) {
      const page = pages[targets[k]!];
      if (!page) continue;
      // The selected pages take the overlay pages in turn (k, not the page).
      const entry = embedded.get(overlayPageIndexFor(k, overlayCount, paging));
      // A blank overlay page draws nothing on the base pages mapped to it.
      if (!entry) continue;
      await isolatePageContent(page);
      const place = placeOverlay({
        pageBox: visibleBox(page),
        pageRotation: page.getRotation().angle,
        formWidth: entry.page.width,
        formHeight: entry.page.height,
        overlayRotation: entry.rotation,
        fit,
      });
      page.drawPage(entry.page, {
        x: place.x,
        y: place.y,
        width: place.width,
        height: place.height,
        rotate: lib.degrees(place.rotate),
        opacity,
        ...(layer === "multiply" ? { blendMode: lib.BlendMode.Multiply } : {}),
      });
      if (layer === "back") sendNewestStreamToBack(lib, page);
      overlaidPageCount += 1;
    }

    stampProducer(base);
    const bytes = await base.save();
    return {
      bytes,
      pageCount: baseCount,
      overlayPageCount: overlayCount,
      fit,
      paging,
      opacity,
      layer,
      skippedBlankOverlayPages,
      overlaidPageCount,
      pages: selected,
    };
  } catch (err) {
    if (err instanceof PdfEngineError) throw err;
    throw new PdfEngineError(GENERIC_APPLY_FAILURE);
  }
}

interface EmbeddedOverlay {
  page: PDFEmbeddedPage;
  /** The overlay page's own `/Rotate`, as a viewer applies it. */
  rotation: number;
}

/**
 * Embed the overlay pages the mapping needs, each clipped to its visible box
 * and carrying its visible annotations. Blank pages are left out of the map.
 *
 * Embedding is forced page by page, here, rather than left to `save()`: pdf-lib
 * embeds lazily, so a page it cannot read used to fail at write time inside one
 * catch-all, and the user was told the overlay was unusable without being told
 * which page — or that another paging mode would work.
 */
async function embedOverlayPages(
  lib: PdfLibModule,
  base: PDFDocument,
  overlayDoc: PDFDocument,
  indices: number[],
  paging: OverlayPaging,
): Promise<Map<number, EmbeddedOverlay>> {
  const drawable = indices.filter((i) => {
    const page = overlayDoc.getPage(i);
    bakeAnnotationAppearances(lib, page);
    return page.node.Contents() !== undefined;
  });

  let pages: PDFEmbeddedPage[];
  try {
    // One call, so resources shared between overlay pages are copied once.
    pages = await base.embedPages(
      drawable.map((i) => overlayDoc.getPage(i)),
      drawable.map((i) => {
        const box = visibleBox(overlayDoc.getPage(i));
        return {
          left: box.x,
          bottom: box.y,
          right: box.x + box.width,
          top: box.y + box.height,
        };
      }),
    );
  } catch {
    throw new PdfEngineError(GENERIC_APPLY_FAILURE);
  }

  const out = new Map<number, EmbeddedOverlay>();
  for (let k = 0; k < drawable.length; k += 1) {
    const index = drawable[k]!;
    const page = pages[k]!;
    try {
      await page.embed();
    } catch (err) {
      const tooLarge = asDecodeBudgetRefusal(
        err,
        `Overlay page ${index + 1}`,
        "The overlay pages",
      );
      if (tooLarge) throw tooLarge;
      throw new PdfEngineError(
        `Overlay page ${index + 1} couldn't be applied — it may use features we can't process yet.` +
          (paging !== "repeat" && index > 0
            ? ` Try “${OVERLAY_PAGINGS[0]!.label}” to use only the overlay's first page.`
            : ""),
      );
    }
    out.set(index, {
      page,
      rotation: viewerRotation(overlayDoc.getPage(index).getRotation().angle),
    });
  }
  return out;
}

/**
 * The box a viewer shows: CropBox ∩ MediaBox (PDF 32000 §14.11.2), falling
 * back to the MediaBox when they do not overlap — the rule pdf.js applies.
 * Rectangles are normalized first, since either corner may come first.
 */
function visibleBox(page: PDFPage): PdfBox {
  const media = normalizeBox(page.getMediaBox());
  const crop = normalizeBox(page.getCropBox());
  const x0 = Math.max(media.x, crop.x);
  const y0 = Math.max(media.y, crop.y);
  const x1 = Math.min(media.x + media.width, crop.x + crop.width);
  const y1 = Math.min(media.y + media.height, crop.y + crop.height);
  if (x1 <= x0 || y1 <= y0) return media;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function normalizeBox(box: PdfBox): PdfBox {
  return {
    x: Math.min(box.x, box.x + box.width),
    y: Math.min(box.y, box.y + box.height),
    width: Math.abs(box.width),
    height: Math.abs(box.height),
  };
}

/**
 * Move the content stream `drawPage` just appended to the FRONT of the page's
 * `/Contents`, so it paints before (under) the page's own content.
 *
 * pdf-lib's first draw on a loaded page wraps the existing streams as
 * `[q, …base, Q]` and appends its own self-contained `q … Q` stream, so the
 * result is `[overlay, q, …base, Q]`: the overlay is drawn from the default
 * graphics state and the base content still starts from it too. Each base page
 * is drawn exactly once per run, so the newest stream is always ours.
 */
function sendNewestStreamToBack(lib: PdfLibModule, page: PDFPage): void {
  const contents = page.node.Contents();
  if (!(contents instanceof lib.PDFArray) || contents.size() < 2) return;
  const last = contents.size() - 1;
  const newest = contents.get(last);
  contents.remove(last);
  contents.insert(0, newest);
}

/**
 * Give every form field a viewer would draw from its VALUE an appearance
 * stream to bake, in place, on an in-memory document; return the names of
 * the fields that could not be given one.
 *
 * {@link bakeAnnotationAppearances} paints stored appearances only, and a
 * form filled by pdftk without flatten, by some browser and macOS fills, or
 * by a server carries its value only in `/V`, with `/NeedAppearances true`
 * and often no `/AP` at all: the viewer builds the appearance. Measured at
 * a7aa20cf (audit #24), such a value vanished from Multiple Pages per Sheet
 * with no warning. So, as Flatten PDF does: under `/NeedAppearances true`
 * every text, dropdown and list field is redrawn from its value, and any
 * field with no appearance is drawn. When a redraw fails (typically a value
 * the form's WinAnsi font cannot encode, such as Bengali or CJK), the field's
 * stored appearance, if every widget has one, is still baked; only a field
 * left with a widget that has nothing to bake is named, for the caller to say
 * so.
 *
 * `repair` is the field-tree repair (`./form-tree`), which the caller loads
 * WITH its parse and this runs before `getForm()`: pdf-lib walks the field
 * tree by recursion, so a field whose /Kids named itself threw a bare
 * "Maximum call stack size exceeded" out of n-up, and a diamond hung it
 * (`res2-field-trees.test.ts`). A tree too deep to repair throws the typed
 * unreadable refusal.
 *
 * `draw` is `./auto-text`'s, handed in for the same reason: this module is in
 * a tool page's first load. The caller fetches it for a file with a form.
 */
export function drawFieldValues(
  lib: PdfLibModule,
  doc: PDFDocument,
  repair: typeof repairFieldTree,
  draw: typeof drawFieldIn | undefined,
): string[] {
  const { PDFBool, PDFDict, PDFName, PDFSignature } = lib;
  const { PDFDropdown, PDFOptionList, PDFTextField } = lib;
  if (!doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict)) return [];
  repair(lib, doc);
  const form = doc.getForm();
  const fields = form.getFields();
  const flag = form.acroForm.dict.lookup(PDFName.of("NeedAppearances"));
  if (flag instanceof PDFBool && flag.asBoolean()) {
    for (const field of fields) {
      if (
        field instanceof PDFTextField ||
        field instanceof PDFDropdown ||
        field instanceof PDFOptionList
      ) {
        form.markFieldAsDirty(field.ref);
      }
    }
  }
  const font = form.getDefaultFont();
  const undrawn: string[] = [];
  for (const field of fields) {
    if (field instanceof PDFSignature || !field.needsAppearancesUpdate()) {
      continue;
    }
    // A value the form's WinAnsi font cannot carry (Bengali, CJK) is decided
    // by the same check every AcroForm writer uses, before drawing, rather
    // than by catching pdf-lib's raw "WinAnsi cannot encode" from inside
    // the redraw. Unlike Flatten, this does not refuse the job: the field
    // is left as stored, and named below only if nothing of it is baked.
    let drawable = true;
    try {
      assertFormFieldTextDrawable(formTextsDrawnOnRegeneration([field], lib));
    } catch {
      drawable = false;
    }
    try {
      if (drawable) draw?.(lib, field, font);
    } catch {
      drawable = false;
    }
    // A widget that still holds a stored appearance is baked from it, so the
    // value is on the sheet. Name the field only when some widget has nothing
    // to bake. (Audit review of #24: naming every failed redraw called a
    // drawn Bengali value missing.)
    if (
      !drawable &&
      !field.acroField
        .getWidgets()
        .every((w) => hasNormalAppearance(lib, w.dict))
    ) {
      undrawn.push(field.getName());
    }
  }
  return undrawn;
}

/** Whether a widget dict carries a normal appearance (`/AP /N`) to bake. */
function hasNormalAppearance(lib: PdfLibModule, widget: PDFDict): boolean {
  const { PDFDict, PDFName, PDFStream } = lib;
  const ap = widget.lookup(PDFName.of("AP"));
  if (!(ap instanceof PDFDict)) return false;
  const normal = ap.lookup(PDFName.of("N"));
  return normal instanceof PDFStream || normal instanceof PDFDict;
}

/**
 * Annotation flags (PDF 32000 §12.5.3) that decide where one is painted
 * (Print came with PDF Booklet Maker's print-mode baking).
 *
 * A second definition, on purpose: `./annot-flags` holds the shared one
 * (Flatten, Remove Annotations), but importing it here put that module,
 * XFA reader included, into overlay-pdf's and n-up-pdf's first load
 * (+293 B gzip each, 2026-11-10). `annot-flags.test.ts` pins these to the
 * shared values; exported only for that test, so the production bundle
 * carries no export for them.
 */
export const ANNOT_HIDDEN = 1 << 1;
export const ANNOT_PRINT = 1 << 2;
export const ANNOT_NO_VIEW = 1 << 5;

/**
 * Whether an annotation with flags `flags` is painted: on screen ("view":
 * not Hidden, not NoView) or on paper ("print": Print set, not Hidden — a
 * NoView annotation still prints, and one without Print never does).
 */
function annotationPainted(flags: number, mode: "view" | "print"): boolean {
  if (flags & ANNOT_HIDDEN) return false;
  return mode === "print"
    ? (flags & ANNOT_PRINT) !== 0
    : (flags & ANNOT_NO_VIEW) === 0;
}

/**
 * Paint every visible annotation's normal appearance into the page's own
 * content, the way a viewer composites it (PDF 32000 §12.5.5: the appearance
 * BBox, transformed by its Matrix, is mapped onto the annotation's Rect).
 *
 * An embedded page carries only its content stream, so without this a filled
 * form field or an Acrobat stamp annotation — the very things people keep as
 * stamp PDFs — vanished from the overlay, and a page holding nothing else had
 * no content stream at all and failed the whole job. Runs on the in-memory
 * overlay document only; the user's file is untouched.
 *
 * `mode` picks WHICH annotations count as painted (`annotationPainted`).
 * The overlay bakes what the screen shows ("view"). Multiple Pages per Sheet
 * and Booklet (`./sheet-embed`) make a file to print, so they bake what a
 * printer receives ("print"): until 2026-11-10 they baked by screen flags, so
 * a print-only stamp (F = NoView|Print) never reached the printed booklet and
 * a screen-only one (F = 0) was baked into the content and printed
 * (`sheet-embed-output.test.ts`).
 *
 * Returns the kind (`/Subtype`) of each comment it left out because the file
 * holds no drawing of it: those a reader draws itself. Links and pop-ups show
 * nothing, and a form field's value is `drawFieldValues`' to report.
 */
export function bakeAnnotationAppearances(
  lib: PdfLibModule,
  page: PDFPage,
  mode: "view" | "print" = "view",
): string[] {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFStream } = lib;
  const undrawn: string[] = [];
  const annots = page.node.Annots();
  if (!annots) return undrawn;
  const context = page.doc.context;
  const num = (value: unknown) =>
    value instanceof PDFNumber ? value.asNumber() : undefined;
  const numbers = (arr: unknown, size: number): number[] | undefined => {
    if (!(arr instanceof PDFArray) || arr.size() !== size) return undefined;
    const out: number[] = [];
    for (let i = 0; i < size; i += 1) {
      const n = num(arr.lookup(i));
      if (n === undefined || !Number.isFinite(n)) return undefined;
      out.push(n);
    }
    return out;
  };
  // An appearance may be a ref or a direct stream; drawing it needs a ref.
  const streamRef = (raw: unknown) => {
    if (raw instanceof PDFRef) {
      return context.lookup(raw) instanceof PDFStream ? raw : undefined;
    }
    return raw instanceof PDFStream ? context.register(raw) : undefined;
  };

  for (let i = 0; i < annots.size(); i += 1) {
    const annot = annots.lookup(i);
    if (!(annot instanceof PDFDict)) continue;
    const subtype = annot.lookup(PDFName.of("Subtype"));
    if (subtype === PDFName.of("Popup")) continue;
    const flags = num(annot.lookup(PDFName.of("F"))) ?? 0;
    if (!annotationPainted(flags, mode)) continue;
    const ap = annot.lookup(PDFName.of("AP"));
    let raw: unknown =
      ap instanceof PDFDict ? ap.get(PDFName.of("N")) : undefined;
    const resolved = raw instanceof PDFRef ? context.lookup(raw) : raw;
    if (resolved instanceof PDFDict) {
      // A stateful appearance (check box, radio): pick the current state.
      const state = annot.lookup(PDFName.of("AS"));
      if (!(state instanceof PDFName)) continue;
      raw = resolved.get(state);
    }
    const ref = streamRef(raw);
    if (!ref) {
      if (
        subtype instanceof PDFName &&
        subtype !== PDFName.of("Link") &&
        subtype !== PDFName.of("Widget")
      )
        undrawn.push(subtype.decodeText());
      continue;
    }
    const stream = context.lookup(ref, PDFStream);
    const rect = numbers(annot.lookup(PDFName.of("Rect")), 4);
    const bbox = numbers(stream.dict.lookup(PDFName.of("BBox")), 4);
    if (!rect || !bbox) continue;
    const [a, b, c, d, e, f] = numbers(
      stream.dict.lookup(PDFName.of("Matrix")),
      6,
    ) ?? [1, 0, 0, 1, 0, 0];
    const [bx0, by0, bx1, by1] = bbox as [number, number, number, number];
    const corners: [number, number][] = [
      [bx0, by0],
      [bx1, by0],
      [bx0, by1],
      [bx1, by1],
    ];
    const xs = corners.map(([x, y]) => a! * x + c! * y + e!);
    const ys = corners.map(([x, y]) => b! * x + d! * y + f!);
    const tx = Math.min(...xs);
    const ty = Math.min(...ys);
    const tw = Math.max(...xs) - tx;
    const th = Math.max(...ys) - ty;
    const [r0, r1, r2, r3] = rect as [number, number, number, number];
    const rx = Math.min(r0, r2);
    const ry = Math.min(r1, r3);
    const rw = Math.abs(r2 - r0);
    const rh = Math.abs(r3 - r1);
    if (tw <= 0 || th <= 0 || rw <= 0 || rh <= 0) continue;
    // `Do` needs a Form XObject; some writers leave Subtype off appearances.
    if (!stream.dict.has(PDFName.of("Subtype"))) {
      stream.dict.set(PDFName.of("Subtype"), PDFName.of("Form"));
    }
    const sx = rw / tw;
    const sy = rh / th;
    const name = page.node.newXObject("Annot", ref);
    page.pushOperators(
      lib.pushGraphicsState(),
      lib.concatTransformationMatrix(sx, 0, 0, sy, rx - tx * sx, ry - ty * sy),
      lib.drawObject(name),
      lib.popGraphicsState(),
    );
  }
  return undrawn;
}

/**
 * Load the overlay document. Every refusal is the one the base file would
 * get — the same class, the same `kind` (which telemetry's `failureCode`
 * reads), the same cause — said about the right file. Flattening them all
 * into "couldn't be read as a PDF" called a decode bomb damage and sent a
 * page-tree refusal to telemetry as unprocessable_entity (l03#49).
 */
async function loadOverlay(bytes: Uint8Array) {
  try {
    return await loadPdf(bytes);
  } catch (err) {
    if (err instanceof PdfEncryptedError) {
      throw new PdfEncryptedError(err.verdict, aboutOverlay(err.message));
    }
    if (err instanceof PdfDecodeBudgetError) {
      throw new PdfDecodeBudgetError("The overlay PDF", { cause: err });
    }
    if (err instanceof PdfEngineError) {
      throw new PdfEngineError(aboutOverlay(err.message), {
        kind: err.kind,
        cause: err,
      });
    }
    throw new PdfEngineError(
      "The overlay file couldn't be read as a PDF — it may be corrupted or not a PDF.",
    );
  }
}

/** A loader message about "this PDF" / "this file", said about the overlay. */
function aboutOverlay(message: string): string {
  return message
    .replace(/^This PDF/, "The overlay PDF")
    .replace(/^This file/, "The overlay file")
    .replace(/ of this PDF /, " of the overlay PDF ");
}
