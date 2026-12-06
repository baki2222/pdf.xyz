import type { PDFDocument, PDFPage } from "pdf-lib";
import { PdfEngineError, loadPdf } from "./engine";
import { outputName } from "./files";
import { IMAGE_PAGE_SIZES } from "./image-page-layout";
import {
  displayedPageSize,
  viewToContent,
  visiblePageFrame,
  type Box,
  type PageRotation,
  type VisiblePageFrame,
} from "./page-frame";
import { loadPdfLib, type PdfLibModule } from "./pdf-lib";
import { stampProducer } from "./stamp";

/**
 * Resize PDF — give pages a new size, two ways:
 *
 *  - "fit": the page becomes the target size and its visible content is
 *    scaled (down or up, proportions kept) to fit it, centred. Done IN PLACE —
 *    the page's own content stream is wrapped in one `cm`, and every
 *    annotation's points (`Rect`, `QuadPoints`, `L`, `Vertices`, `CL`,
 *    `InkList`) go through the same matrix, once per annotation, as does
 *    every explicit destination that opens the page (bookmarks, links,
 *    named destinations) — so links, comments, form fields and the places
 *    bookmarks jump to stay on the page, at the right spot. `/RD` (the inset
 *    of a Square, Circle or FreeText border inside its Rect) is NOT scaled:
 *    a viewer draws the stored appearance stream regardless, and only a
 *    viewer that regenerates the appearance would read an unscaled inset.
 *    Until audit #26
 *    (2026-11-06) only `Rect` and `QuadPoints` moved, and destinations not
 *    at all.
 *    (Embedding the page as a form XObject would scale the drawing and leave
 *    every annotation behind.)
 *  - "canvas": the content keeps its size; only the page box changes, centred
 *    on what the reader saw. A bigger target adds blank margin; a smaller one
 *    hides what falls outside — hidden, not deleted, like a crop.
 *
 * Every size is the size a reader SEES: on a page carrying `/Rotate 90` the
 * box is laid out swapped, so the displayed page is the target. `resize.test.ts`
 * re-opens outputs with pdf.js and checks displayed sizes and where a mark on
 * the page lands.
 */

export type ResizeMode = "fit" | "canvas";

export const RESIZE_MODES: readonly {
  id: ResizeMode;
  label: string;
  hint: string;
}[] = [
  {
    id: "fit",
    label: "Scale content to fit",
    hint: "The page takes the new size and its content is scaled to fit, centred.",
  },
  {
    id: "canvas",
    label: "Change canvas only",
    hint: "The content keeps its size; the page grows or shrinks around it, centred.",
  },
];

export type ResizeSizeId =
  "a4" | "letter" | "legal" | "a3" | "a5" | ResizeOnlySizeId | "custom";

/** Sizes only Resize offers (audit resize-pdf#5, 2026-11-06). */
type ResizeOnlySizeId = "a6" | "a2" | "a1" | "a0" | "tabloid" | "executive";

/** Millimetres to points, rounded as Image to PDF's table rounds them. */
const mm = (value: number) => Math.round(((value * 72) / 25.4) * 100) / 100;

/**
 * Resize's OWN sizes, after the five it shares with Image to PDF. Kept here,
 * not in `IMAGE_PAGE_SIZES`: that table is on OCR's first load and feeds the
 * scan and image tools, which have no use for a poster or an A0 sheet.
 * Tabloid and Ledger are one sheet, 11 × 17 in, upright or turned; turning
 * is the Orientation control's job, so it is one entry.
 */
const RESIZE_ONLY_SIZES: readonly {
  id: ResizeOnlySizeId;
  label: string;
  size: { width: number; height: number };
}[] = [
  { id: "a6", label: "A6", size: { width: mm(105), height: mm(148) } },
  { id: "a2", label: "A2", size: { width: mm(420), height: mm(594) } },
  { id: "a1", label: "A1", size: { width: mm(594), height: mm(841) } },
  { id: "a0", label: "A0", size: { width: mm(841), height: mm(1189) } },
  {
    id: "tabloid",
    label: "Tabloid / Ledger",
    size: { width: 792, height: 1224 },
  },
  { id: "executive", label: "Executive", size: { width: 522, height: 756 } },
];

/**
 * The named targets: the five Image to PDF draws its pages from (the same
 * table, so the two tools agree about A4) and Resize's own, in the order the
 * chips show them: A4 (the default) first, then the US sheets together,
 * then the other A sizes from large to small.
 */
export const RESIZE_SIZES: readonly {
  id: Exclude<ResizeSizeId, "custom">;
  label: string;
  size: { width: number; height: number };
}[] = (
  [
    "a4",
    "letter",
    "legal",
    "tabloid",
    "executive",
    "a0",
    "a1",
    "a2",
    "a3",
    "a5",
    "a6",
  ] as const
).map((id) => {
  const own = RESIZE_ONLY_SIZES.find((s) => s.id === id);
  if (own) return own;
  const found = IMAGE_PAGE_SIZES.find((s) => s.id === id);
  if (!found?.size) throw new Error(`resize: no page size "${id}"`);
  return { id, label: found.label, size: found.size };
});

export type ResizeOrientation = "match" | "portrait" | "landscape";

export const RESIZE_ORIENTATIONS: readonly {
  id: ResizeOrientation;
  label: string;
}[] = [
  { id: "match", label: "Match each page" },
  { id: "portrait", label: "Portrait" },
  { id: "landscape", label: "Landscape" },
];

/** The smallest and largest side accepted, in points (1 in; PDF's 200 in). */
export const MIN_RESIZE_SIDE_PT = 72;
export const MAX_RESIZE_SIDE_PT = 14_400;

export interface ResizeOptions {
  /** Target size in points, portrait or landscape as given. */
  width: number;
  height: number;
  orientation: ResizeOrientation;
  mode: ResizeMode;
  /** 0-based pages to resize; omitted means every page. */
  pages?: number[];
  /**
   * Room kept clear at each edge of the new page, in points, on the page as
   * a reader sees it (audit resize-pdf#4). Fit scales the content into the
   * page minus these; canvas centres the content in that inner area, so a
   * left margin moves it right. Absent means none, as before.
   */
  margins?: ResizeMargins;
}

/** Room at each edge of the new page, in points, as a reader sees it. */
export interface ResizeMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** The smallest room the margins may leave for the content, each way. */
export const MIN_RESIZE_INNER_PT = 36;

/**
 * Why `margins` cannot be used on a `width × height` page (as read), or null:
 * a negative or non-numeric margin, or margins that leave less than
 * {@link MIN_RESIZE_INNER_PT} for the content either way.
 */
export function resizeMarginsProblem(
  margins: ResizeMargins | undefined,
  page: { width: number; height: number },
): string | null {
  if (!margins) return null;
  const all = [margins.top, margins.right, margins.bottom, margins.left];
  if (all.some((m) => !Number.isFinite(m) || m < 0))
    return "Margins must be 0 or more points.";
  if (
    page.width - margins.left - margins.right < MIN_RESIZE_INNER_PT ||
    page.height - margins.top - margins.bottom < MIN_RESIZE_INNER_PT
  )
    return `These margins leave less than ${MIN_RESIZE_INNER_PT} points (half an inch) for the content on a ${Math.round(page.width)} × ${Math.round(page.height)} pt page. Make them smaller.`;
  return null;
}

/**
 * One page's resize, planned once, for the engine and the preview alike
 * (audit resize-pdf#6): `resizePdf` writes exactly this, and the preview
 * draws exactly this.
 */
export interface ResizePagePlan {
  mode: ResizeMode;
  /** The new page as a reader sees it, in points. */
  sheet: { width: number; height: number };
  /**
   * Where the old page, as a reader saw it, lands on the new one: points from
   * the new page's TOP-left as read. Parts outside the sheet are cut off
   * (canvas mode on a smaller page).
   */
  page: Box;
  /** The new MediaBox and CropBox, in the page's content space. */
  box: Box;
  /** Fit only: the `cm` wrapped around the page's content. */
  transform?: FitTransform;
}

/** A content-space point as read on a page whose box is `box`: top-left origin. */
function contentToView(
  x: number,
  y: number,
  box: Box,
  rotation: PageRotation,
): { x: number; y: number } {
  const u = x - box.x;
  const v = y - box.y;
  const { width: w, height: h } = box;
  switch (rotation) {
    case 90:
      return { x: v, y: u };
    case 180:
      return { x: w - u, y: v };
    case 270:
      return { x: h - v, y: w - u };
    default:
      return { x: u, y: h - v };
  }
}

/** A content-space rectangle as read on a page whose box is `box`. */
function rectToView(rect: Box, box: Box, rotation: PageRotation): Box {
  const a = contentToView(rect.x, rect.y, box, rotation);
  const b = contentToView(
    rect.x + rect.width,
    rect.y + rect.height,
    box,
    rotation,
  );
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/**
 * The margins, given on the page as read, in the content space of a
 * `content.width × content.height` box turned by `rotation`.
 */
function contentMargins(
  margins: ResizeMargins | undefined,
  content: { width: number; height: number },
  rotation: PageRotation,
): { left: number; right: number; bottom: number; top: number } {
  if (!margins) return { left: 0, right: 0, bottom: 0, top: 0 };
  const box = { x: 0, y: 0, ...content };
  const shown = displayedPageSize(content.width, content.height, rotation);
  // The inner area as read (y up from the bottom, as viewToContent takes it)
  // mapped to content space corner by corner.
  const a = viewToContent(margins.left, margins.bottom, box, rotation);
  const b = viewToContent(
    shown.width - margins.right,
    shown.height - margins.top,
    box,
    rotation,
  );
  return {
    left: Math.min(a.x, b.x),
    bottom: Math.min(a.y, b.y),
    right: content.width - Math.max(a.x, b.x),
    top: content.height - Math.max(a.y, b.y),
  };
}

/** Plan one page's resize from its visible frame. Pure. */
export function resizePagePlan(
  frame: VisiblePageFrame,
  options: Pick<
    ResizeOptions,
    "width" | "height" | "orientation" | "mode" | "margins"
  >,
): ResizePagePlan {
  const displayed = orientedTarget(
    { width: options.width, height: options.height },
    options.orientation,
    frame,
  );
  const content = contentSize(displayed, frame.rotation);
  const m = contentMargins(options.margins, content, frame.rotation);
  const innerW = content.width - m.left - m.right;
  const innerH = content.height - m.bottom - m.top;
  if (options.mode === "canvas") {
    const inner = canvasBox(frame.box, innerW, innerH);
    const box = {
      x: inner.x - m.left,
      y: inner.y - m.bottom,
      width: content.width,
      height: content.height,
    };
    return {
      mode: "canvas",
      sheet: displayed,
      page: rectToView(frame.box, box, frame.rotation),
      box,
    };
  }
  const inner = fitTransform(frame.box, innerW, innerH);
  const transform = {
    scale: inner.scale,
    tx: inner.tx + m.left,
    ty: inner.ty + m.bottom,
  };
  const box = { x: 0, y: 0, width: content.width, height: content.height };
  const placed = {
    x: frame.box.x * transform.scale + transform.tx,
    y: frame.box.y * transform.scale + transform.ty,
    width: frame.box.width * transform.scale,
    height: frame.box.height * transform.scale,
  };
  return {
    mode: "fit",
    sheet: displayed,
    page: rectToView(placed, box, frame.rotation),
    box,
    transform,
  };
}

/**
 * {@link resizePagePlan} for page `index` of `bytes`: what the preview draws
 * (audit resize-pdf#6). The frame is read the way the engine reads it.
 */
export async function resizePreviewPlan(
  bytes: Uint8Array,
  index: number,
  options: Pick<
    ResizeOptions,
    "width" | "height" | "orientation" | "mode" | "margins"
  >,
): Promise<ResizePagePlan> {
  const doc = await loadPdf(bytes);
  const count = doc.getPageCount();
  const page = doc.getPage(Math.min(Math.max(0, index), count - 1));
  return resizePagePlan(visiblePageFrame(page), options);
}

export interface ResizeResult {
  bytes: Uint8Array;
  pageCount: number;
  resizedPages: number;
}

/** The size, turned to the orientation asked for (or the page's own). */
export function orientedTarget(
  target: { width: number; height: number },
  orientation: ResizeOrientation,
  displayed: { width: number; height: number },
): { width: number; height: number } {
  const short = Math.min(target.width, target.height);
  const long = Math.max(target.width, target.height);
  const landscape =
    orientation === "landscape" ||
    (orientation === "match" && displayed.width > displayed.height);
  return landscape
    ? { width: long, height: short }
    : { width: short, height: long };
}

/** A displayed size in the page's unrotated content space. */
function contentSize(
  displayed: { width: number; height: number },
  rotation: PageRotation,
): { width: number; height: number } {
  return rotation === 90 || rotation === 270
    ? { width: displayed.height, height: displayed.width }
    : displayed;
}

export interface FitTransform {
  /** Uniform scale applied to the content. */
  scale: number;
  /** Translation after scaling, in the new page's content space. */
  tx: number;
  ty: number;
}

/**
 * The `cm` that maps the old visible box onto a `width` × `height` page
 * (content space, origin 0,0): proportions kept, centred.
 */
export function fitTransform(
  box: Box,
  width: number,
  height: number,
): FitTransform {
  const scale = Math.min(width / box.width, height / box.height);
  return {
    scale,
    tx: (width - box.width * scale) / 2 - box.x * scale,
    ty: (height - box.height * scale) / 2 - box.y * scale,
  };
}

/** The new page box for "canvas": the target size, centred on the old box. */
export function canvasBox(box: Box, width: number, height: number): Box {
  return {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height,
  };
}

/**
 * Whether a viewer reading `box` back as corners (`x`, `x + width`) gets its
 * width and height, to {@link BOX_SPAN_TOLERANCE_PT}. False once the corner
 * coordinates are so large that adding the size to them rounds it away.
 */
function holdsSize(box: Box): boolean {
  return (
    Math.abs(box.x + box.width - box.x - box.width) <= BOX_SPAN_TOLERANCE_PT &&
    Math.abs(box.y + box.height - box.y - box.height) <= BOX_SPAN_TOLERANCE_PT
  );
}

/**
 * 0.01 pt (1/7200 in): far below anything a printer or screen resolves, and
 * far above the rounding a real page sees (a 14,400 pt corner is off by about
 * 2e-12). Doubles keep a 0.01 pt step up to corners near 7e13 pt, so only a
 * page box billions of times the spec's 14,400 pt limit is refused.
 */
const BOX_SPAN_TOLERANCE_PT = 0.01;

function sanitizeIndices(indices: number[], count: number): number[] {
  const set = new Set<number>();
  for (const i of indices) {
    if (Number.isInteger(i) && i >= 0 && i < count) set.add(i);
  }
  return [...set].sort((a, b) => a - b);
}

/** Print-production boxes; none is inheritable, so deleting them is enough. */
const PRINT_BOXES = ["BleedBox", "TrimBox", "ArtBox"] as const;

/**
 * Make `box` the page: MediaBox and CropBox both (a CropBox can be inherited
 * from the page tree, so it is SET, not deleted), print boxes dropped.
 */
function setPageBox(lib: PdfLibModule, page: PDFPage, box: Box): void {
  page.setMediaBox(box.x, box.y, box.width, box.height);
  page.setCropBox(box.x, box.y, box.width, box.height);
  for (const name of PRINT_BOXES) page.node.delete(lib.PDFName.of(name));
}

/** Wrap the page's content in `q <cm> … Q`, as streams of their own. */
function wrapContent(
  lib: PdfLibModule,
  doc: PDFDocument,
  page: PDFPage,
  t: FitTransform,
): void {
  const { PDFArray, PDFName } = lib;
  const n = (v: number) => Number(v.toFixed(6)).toString();
  // Strings, which pdf-lib turns into bytes itself: a TextEncoder's array
  // comes from the page's realm, and pdf-lib's `instanceof Uint8Array`
  // missed it under jsdom, where the batch is proved (audit platform#1).
  const head = doc.context.register(
    doc.context.stream(
      `q ${n(t.scale)} 0 0 ${n(t.scale)} ${n(t.tx)} ${n(t.ty)} cm\n`,
    ),
  );
  const tail = doc.context.register(doc.context.stream("\nQ\n"));
  const key = PDFName.of("Contents");
  const existing = page.node.get(key);
  const resolved = existing ? doc.context.lookup(existing) : undefined;
  const items =
    resolved instanceof PDFArray
      ? resolved.asArray()
      : existing
        ? [existing]
        : [];
  page.node.set(key, doc.context.obj([head, ...items, tail]));
}

/** Put a flat x,y,x,y… number array through the fit transform. */
function transformPoints(values: number[], t: FitTransform): number[] {
  return values.map((v, i) =>
    i % 2 === 0 ? v * t.scale + t.tx : v * t.scale + t.ty,
  );
}

/**
 * The annotation keys that hold points in the page's user space, flat
 * x,y,x,y…: the box, text-markup quads, a line's ends, a polygon's or
 * polyline's vertices, a free-text callout. `InkList` holds arrays of them.
 */
const POINT_KEYS = ["Rect", "QuadPoints", "L", "Vertices", "CL"] as const;

function transformAnnotations(
  lib: PdfLibModule,
  doc: PDFDocument,
  page: PDFPage,
  t: FitTransform,
  done: Set<unknown>,
): void {
  const { PDFArray, PDFDict, PDFName, PDFNumber } = lib;
  const annots = page.node.Annots();
  if (!annots) return;
  /** The numbers of `raw`, or undefined when it is not all numbers. */
  const numbersOf = (raw: unknown): number[] | undefined => {
    const arr = raw ? doc.context.lookup(raw as never) : undefined;
    if (!(arr instanceof PDFArray)) return undefined;
    const nums = arr
      .asArray()
      .map((v) => doc.context.lookup(v))
      .map((v) => (v instanceof PDFNumber ? v.asNumber() : NaN));
    return nums.some((v) => !Number.isFinite(v)) ? undefined : nums;
  };
  for (let i = 0; i < annots.size(); i += 1) {
    const annot = doc.context.lookup(annots.get(i));
    if (!(annot instanceof PDFDict)) continue;
    // Two pages may list one annotation object: it is moved once.
    if (done.has(annot)) continue;
    done.add(annot);
    for (const name of POINT_KEYS) {
      const key = PDFName.of(name);
      const nums = numbersOf(annot.get(key));
      if (nums) annot.set(key, doc.context.obj(transformPoints(nums, t)));
    }
    const ink = annot.lookupMaybe(PDFName.of("InkList"), PDFArray);
    if (ink) {
      const paths = ink.asArray().map((path) => numbersOf(path));
      if (paths.every((p) => p !== undefined)) {
        annot.set(
          PDFName.of("InkList"),
          doc.context.obj(paths.map((p) => transformPoints(p, t))),
        );
      }
    }
  }
}

/**
 * The coordinates an explicit destination holds, by position after the page
 * and the fit type (ISO 32000-2 table 151): "x" or "y" in the page's user
 * space. `/Fit` and `/FitB` hold none; `/XYZ`'s third number is a zoom.
 */
const DESTINATION_COORDINATES: Record<string, ("x" | "y")[]> = {
  XYZ: ["x", "y"],
  FitH: ["y"],
  FitBH: ["y"],
  FitV: ["x"],
  FitBV: ["x"],
  FitR: ["x", "y", "x", "y"],
};

/**
 * Put every explicit destination that opens a resized page through that
 * page's fit transform: bookmarks, links, GoTo actions, named destinations,
 * the open action — wherever one sits. They are found by SHAPE (an array
 * whose first item is a resized page and whose second is a fit type), over
 * every object in the file, rather than by walking a list of the places a
 * destination may hang, so one in a place nobody listed still moves. A `null`
 * coordinate ("keep the current one") stays null.
 */
function transformDestinations(
  lib: PdfLibModule,
  doc: PDFDocument,
  byPage: Map<unknown, FitTransform>,
): void {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRef, PDFStream } = lib;
  const context = doc.context;
  const seen = new Set<unknown>();
  const visit = (obj: unknown, depth: number): void => {
    if (depth > 64 || seen.has(obj)) return;
    if (obj instanceof PDFArray) {
      seen.add(obj);
      const page = obj.get(0);
      const kind = obj.size() > 1 ? obj.get(1) : undefined;
      const t = page instanceof PDFRef ? byPage.get(page) : undefined;
      const slots =
        kind instanceof PDFName
          ? DESTINATION_COORDINATES[kind.decodeText()]
          : undefined;
      if (t && slots) {
        slots.forEach((axis, k) => {
          const value = context.lookup(obj.get(k + 2));
          if (!(value instanceof PDFNumber)) return;
          const v = value.asNumber();
          obj.set(
            k + 2,
            PDFNumber.of(
              axis === "x" ? v * t.scale + t.tx : v * t.scale + t.ty,
            ),
          );
        });
        return;
      }
      obj.asArray().forEach((item) => visit(item, depth + 1));
    } else if (obj instanceof PDFDict) {
      seen.add(obj);
      for (const [, value] of obj.entries()) visit(value, depth + 1);
    } else if (obj instanceof PDFStream) {
      seen.add(obj);
      visit(obj.dict, depth);
    }
  };
  for (const [, obj] of context.enumerateIndirectObjects()) visit(obj, 0);
}

/** Resize the chosen pages of a PDF. */
export async function resizePdf(
  bytes: Uint8Array,
  options: ResizeOptions,
): Promise<ResizeResult> {
  const { width, height } = options;
  for (const side of [width, height]) {
    if (
      !Number.isFinite(side) ||
      side < MIN_RESIZE_SIDE_PT ||
      side > MAX_RESIZE_SIDE_PT
    ) {
      throw new PdfEngineError(
        `Each side of the new page size must be between ${MIN_RESIZE_SIDE_PT} and ${MAX_RESIZE_SIDE_PT.toLocaleString("en-US")} points (1 to 200 inches).`,
      );
    }
  }
  const lib = await loadPdfLib();
  const doc = await loadPdf(bytes);
  const pages = doc.getPages();
  const scoped =
    options.pages === undefined
      ? pages.map((_, i) => i)
      : sanitizeIndices(options.pages, pages.length);
  if (scoped.length === 0) {
    throw new PdfEngineError("Select at least one page to resize.");
  }

  const moved = new Set<unknown>();
  const fitted = new Map<unknown, FitTransform>();
  for (const index of scoped) {
    const page = pages[index];
    if (!page) continue;
    const frame = visiblePageFrame(page);
    const problem = resizeMarginsProblem(
      options.margins,
      orientedTarget({ width, height }, options.orientation, frame),
    );
    if (problem) throw new PdfEngineError(`Page ${index + 1}: ${problem}`);
    // The one plan the preview draws, so what it shows is what is written.
    const plan = resizePagePlan(frame, options);
    if (plan.mode === "canvas") {
      const box = plan.box;
      // A box centred on a page wider than any double can offset by a few
      // hundred points loses its width: on a 1e20-wide MediaBox
      // (5e19 + 612) - 5e19 is 0, and the page came out 0 wide while the
      // job reported success (hostile matrix EDIT-10). Refuse the page
      // when the box as written would not span the size asked for.
      if (!holdsSize(box)) {
        throw new PdfEngineError(
          `Page ${index + 1} is too large to change its canvas. Choose Scale content to fit instead.`,
        );
      }
      setPageBox(lib, page, box);
      continue;
    }
    const t = plan.transform!;
    wrapContent(lib, doc, page, t);
    transformAnnotations(lib, doc, page, t, moved);
    fitted.set(page.ref, t);
    setPageBox(lib, page, plan.box);
  }

  if (fitted.size > 0) transformDestinations(lib, doc, fitted);

  stampProducer(doc);
  return {
    bytes: await doc.save(),
    pageCount: pages.length,
    resizedPages: scoped.length,
  };
}

/** "report.pdf" → "report-resized.pdf". */
export function resizeOutputName(sourceName: string): string {
  return outputName(sourceName, "resized");
}
