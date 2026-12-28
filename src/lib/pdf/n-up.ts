import type { PDFPage } from "pdf-lib";
import { PdfEngineError, loadPdf } from "./engine";
import { outputName } from "./files";
import { IMAGE_MARGINS, IMAGE_PAGE_SIZES } from "./image-page-layout";
import { placeOverlay } from "./overlay";
import { visiblePageFrame, type Box } from "./page-frame";
import { loadPdfLib, type PdfLibModule } from "./pdf-lib";
import { embedSourcePages } from "./sheet-embed";
import { stampProducer } from "./stamp";

/**
 * Multiple Pages per Sheet ("n-up") — several pages of a PDF drawn, scaled
 * down, onto each sheet of a new PDF, the way a print dialog's "pages per
 * sheet" does, but saved as a file.
 *
 * Each source page is embedded as a Form XObject (pdf-lib `embedPages`) clipped
 * to its VISIBLE box (CropBox ∩ MediaBox), with the appearance of every
 * visible annotation and form field baked in first, as Overlay PDF does — so a
 * filled form or a stamp shows on the sheet. A value stored with no appearance
 * (`/NeedAppearances`) is drawn first (`drawFieldValues`); one that cannot be
 * drawn and has no stored appearance to bake is named in `undrawnFields`. Links and fields stop being
 * interactive: an embedded page carries drawing only. A page's own `/Rotate`
 * is honoured (placed by `placeOverlay`, the geometry Overlay PDF uses), so a
 * landscape scan lands the way a viewer shows it.
 *
 * The layout is pure numbers ({@link nUpGrid}, {@link nUpCells},
 * {@link chooseSheetOrientation}) so `n-up.test.ts` checks the cell boxes
 * directly, and checks where each page lands by reading the output with pdf.js.
 */

/**
 * The pages-per-sheet counts offered. 3, 8, 12 and 16 joined 2, 4, 6 and 9 on
 * 2026-11-07 (audit n-up-pdf#2): 8 and 16 are the usual handout and
 * proof-sheet counts. Each needs a grid in {@link nUpGrid}; the switch there
 * fails to compile when one is missing.
 */
export const N_UP_COUNTS = [2, 3, 4, 6, 8, 9, 12, 16] as const;

export type NUpCount = (typeof N_UP_COUNTS)[number];

/** The paper sizes offered, Image to PDF's table, in its order. */
const PAPER_SHEETS = ["a4", "letter", "legal", "a3", "a5"] as const;

/**
 * A paper size, or `source`: each sheet the size of the source's FIRST page
 * as a viewer shows it (turned by Orientation like any other sheet). A3, A5,
 * US Legal and `source` joined A4 and US Letter on 2026-11-07 (audit
 * n-up-pdf#3): A3 is the proof sheet for 4-up A4.
 */
export type NUpSheetId = (typeof PAPER_SHEETS)[number] | "source";

export interface NUpSheet {
  id: NUpSheetId;
  label: string;
  /** Points; absent for `source`, whose size is the first page's. */
  size?: { width: number; height: number };
}

export const N_UP_SHEETS: readonly NUpSheet[] = [
  ...PAPER_SHEETS.map((id) => {
    const found = IMAGE_PAGE_SIZES.find((s) => s.id === id);
    if (!found?.size) throw new Error(`n-up: no page size "${id}"`);
    return { id, label: found.label, size: found.size };
  }),
  { id: "source", label: "Original page size" },
];

/** The sheet's size before Orientation turns it. */
export function nUpSheetSize(
  id: NUpSheetId,
  firstPage: { width: number; height: number },
): { width: number; height: number } {
  const size = N_UP_SHEETS.find((s) => s.id === id)?.size;
  return size ?? { width: firstPage.width, height: firstPage.height };
}

export type NUpOrientation = "auto" | "portrait" | "landscape";

export const N_UP_ORIENTATIONS: readonly {
  id: NUpOrientation;
  label: string;
}[] = [
  { id: "auto", label: "Auto" },
  { id: "portrait", label: "Portrait" },
  { id: "landscape", label: "Landscape" },
];

export type NUpOrder = "across" | "down";

export const N_UP_ORDERS: readonly { id: NUpOrder; label: string }[] = [
  { id: "across", label: "Across, then down" },
  { id: "down", label: "Down, then across" },
];

/** The margin choices — Image to PDF's table, so the two tools agree. */
export const N_UP_MARGINS = IMAGE_MARGINS;
export type NUpMarginId = (typeof IMAGE_MARGINS)[number]["id"];

/**
 * The right-to-left checkbox's label (audit n-up-pdf#4, 2026-11-07): with it
 * ticked the columns are mirrored, so page 2 sits to the LEFT of page 1.
 */
export const N_UP_RTL_LABEL = "Right to left, for Arabic, Hebrew or manga";

/**
 * What a PDF whose pages pdf-lib cannot draw is told. Passed to
 * `embedSourcePages`, so the sentence stays in this walked module.
 */
export const N_UP_LAYOUT_REFUSAL =
  "The pages of this PDF could not be laid out — it may use features we can't process yet.";

/** A border's line width, in points. */
export const N_UP_BORDER_PT = 0.5;

export interface NUpOptions {
  perSheet: NUpCount;
  sheet: NUpSheetId;
  orientation: NUpOrientation;
  order: NUpOrder;
  margin: NUpMarginId;
  borders: boolean;
  /** Fill each row from the right: mirror the column order. */
  rtl: boolean;
}

export const DEFAULT_N_UP_OPTIONS: Readonly<NUpOptions> = {
  perSheet: 2,
  sheet: "a4",
  orientation: "auto",
  order: "across",
  margin: "small",
  borders: false,
  rtl: false,
};

/** Columns × rows for a count on a sheet of the given orientation. */
export function nUpGrid(
  perSheet: NUpCount,
  landscape: boolean,
): { cols: number; rows: number } {
  switch (perSheet) {
    case 2:
      return landscape ? { cols: 2, rows: 1 } : { cols: 1, rows: 2 };
    case 3:
      return landscape ? { cols: 3, rows: 1 } : { cols: 1, rows: 3 };
    case 4:
      return { cols: 2, rows: 2 };
    case 6:
      return landscape ? { cols: 3, rows: 2 } : { cols: 2, rows: 3 };
    case 8:
      return landscape ? { cols: 4, rows: 2 } : { cols: 2, rows: 4 };
    case 9:
      return { cols: 3, rows: 3 };
    case 12:
      return landscape ? { cols: 4, rows: 3 } : { cols: 3, rows: 4 };
    case 16:
      return { cols: 4, rows: 4 };
  }
}

/**
 * The cell boxes of one sheet, in the order pages fill them: "across" fills a
 * row left to right and then moves down; "down" fills a column top to bottom
 * and then moves right. With `rtl` the columns are mirrored: rows fill right
 * to left and "down" moves left. The margin is kept at the sheet's edge AND
 * between cells. Boxes are in PDF space (origin bottom-left).
 */
export function nUpCells(
  sheet: { width: number; height: number },
  grid: { cols: number; rows: number },
  order: NUpOrder,
  margin: number,
  rtl = false,
): Box[] {
  const { cols, rows } = grid;
  const cellW = (sheet.width - margin * (cols + 1)) / cols;
  const cellH = (sheet.height - margin * (rows + 1)) / rows;
  const cells: Box[] = [];
  for (let i = 0; i < cols * rows; i += 1) {
    const ltrCol = order === "across" ? i % cols : Math.floor(i / rows);
    const col = rtl ? cols - 1 - ltrCol : ltrCol;
    const row = order === "across" ? Math.floor(i / cols) : i % rows;
    cells.push({
      x: margin + col * (cellW + margin),
      y: sheet.height - margin - (row + 1) * cellH - row * margin,
      width: cellW,
      height: cellH,
    });
  }
  return cells;
}

/** How large a `page` (displayed size) is drawn in `cell`. */
function fitScale(
  page: { width: number; height: number },
  cell: { width: number; height: number },
): number {
  return Math.min(cell.width / page.width, cell.height / page.height);
}

/** The sheet, turned to the orientation the options ask for. */
export function orientedSheet(
  size: { width: number; height: number },
  landscape: boolean,
): { width: number; height: number } {
  const short = Math.min(size.width, size.height);
  const long = Math.max(size.width, size.height);
  return landscape
    ? { width: long, height: short }
    : { width: short, height: long };
}

type Size = { width: number; height: number };

/**
 * The page that stands for the document when Auto picks an orientation
 * (audit n-up-pdf#6, 2026-12-06): the most common SHAPE (portrait, landscape
 * or square) wins, a tie going to the first page's; within it, the most
 * common size (to the whole point), a tie going to the earliest. Before, the
 * first page alone decided, so a landscape title page turned every sheet of
 * a portrait document landscape.
 */
export function representativePageSize(sizes: readonly Size[]): Size {
  const first = sizes[0];
  if (!first) throw new Error("n-up: no pages");
  const shape = (s: Size) =>
    Math.sign(Math.round(s.width) - Math.round(s.height));
  const shapes = new Map<number, number>();
  for (const s of sizes) shapes.set(shape(s), (shapes.get(shape(s)) ?? 0) + 1);
  let won = shape(first);
  for (const [k, n] of shapes) if (n > shapes.get(won)!) won = k;
  const counts = new Map<string, { size: Size; n: number }>();
  for (const s of sizes) {
    if (shape(s) !== won) continue;
    const key = `${Math.round(s.width)}x${Math.round(s.height)}`;
    const entry = counts.get(key) ?? { size: s, n: 0 };
    entry.n += 1;
    counts.set(key, entry);
  }
  let best: { size: Size; n: number } | undefined;
  for (const entry of counts.values())
    if (!best || entry.n > best.n) best = entry;
  return { width: best!.size.width, height: best!.size.height };
}

/**
 * Each page's size as a viewer shows it, in order — what the editor's
 * diagram reads to draw the sheet Auto will pick.
 */
export async function readDisplayedPageSizes(
  bytes: Uint8Array,
): Promise<Size[]> {
  const source = await loadPdf(bytes);
  return source.getPages().map((page) => {
    const { width, height } = visiblePageFrame(page);
    return { width, height };
  });
}

/**
 * "Auto": the orientation that draws the representative page
 * ({@link representativePageSize}) largest — portrait pages two to a sheet
 * go side by side on a landscape sheet, four go on a portrait one. A tie
 * keeps portrait. `sheetPage` sizes the "source" sheet: the FIRST page.
 */
export function chooseSheetOrientation(
  options: Pick<NUpOptions, "perSheet" | "sheet" | "orientation" | "margin">,
  page: Size,
  sheetPage: Size = page,
): "portrait" | "landscape" {
  if (options.orientation !== "auto") return options.orientation;
  const size = nUpSheetSize(options.sheet, sheetPage);
  const margin = marginPoints(options.margin);
  const scaleFor = (landscape: boolean) => {
    const sheet = orientedSheet(size, landscape);
    const cell = nUpCells(
      sheet,
      nUpGrid(options.perSheet, landscape),
      "across",
      margin,
    )[0]!;
    return fitScale(page, cell);
  };
  return scaleFor(true) > scaleFor(false) + 1e-9 ? "landscape" : "portrait";
}

function marginPoints(id: NUpMarginId): number {
  return N_UP_MARGINS.find((m) => m.id === id)?.points ?? 0;
}

export interface NUpResult {
  bytes: Uint8Array;
  sourcePages: number;
  sheets: number;
  orientation: "portrait" | "landscape";
  /** Columns × rows actually used. */
  grid: { cols: number; rows: number };
  /**
   * Form fields whose value could not be drawn (`drawFieldValues`) and that
   * have a widget with no stored appearance to bake: left off the sheets.
   */
  undrawnFields: string[];
  /** The kind of each comment left off for having no drawing of its own. */
  undrawnMarks: string[];
}

/** Lay every page of `bytes` out `perSheet` to a sheet. */
export async function nUpPdf(
  bytes: Uint8Array,
  options: NUpOptions,
): Promise<NUpResult> {
  if (!(N_UP_COUNTS as readonly number[]).includes(options.perSheet)) {
    throw new PdfEngineError(
      `Choose ${N_UP_COUNTS.slice(0, -1).join(", ")} or ${N_UP_COUNTS.at(-1)} pages per sheet.`,
    );
  }
  const { orientation, grid, ...laid } = await layPagesOut(
    bytes,
    (frames) => {
      const orientation = chooseSheetOrientation(
        options,
        representativePageSize(frames),
        frames[0]!,
      );
      const landscape = orientation === "landscape";
      const size = orientedSheet(
        nUpSheetSize(options.sheet, frames[0]!),
        landscape,
      );
      const grid = nUpGrid(options.perSheet, landscape);
      const cells = nUpCells(
        size,
        grid,
        options.order,
        marginPoints(options.margin),
        options.rtl,
      );
      return { orientation, grid, size, cells };
    },
    options.borders,
  );
  return {
    bytes: laid.bytes,
    sourcePages: laid.sourcePages,
    sheets: laid.sheets,
    orientation,
    grid,
    undrawnFields: laid.undrawnFields,
    undrawnMarks: laid.undrawnMarks,
  };
}

/** One sheet's paper and the places on it, in the order pages fill them. */
export interface SheetPlan {
  size: Size;
  cells: Box[];
}

/**
 * Every page of `bytes` drawn in the places `plan` gives, as many to a sheet
 * as there are places. `plan` sees each page's displayed size, in order.
 * `onSheet` draws what else belongs on a sheet, told how many of its places
 * are filled: the ruled lines of a slide handout (`./deck-handout`).
 */
export async function layPagesOut<P extends SheetPlan>(
  bytes: Uint8Array,
  plan: (frames: readonly Size[]) => P,
  borders: boolean,
  onSheet?: (
    lib: PdfLibModule,
    sheet: PDFPage,
    filled: number,
    plan: P,
  ) => void,
): Promise<
  P &
    Pick<
      NUpResult,
      "bytes" | "sourcePages" | "sheets" | "undrawnFields" | "undrawnMarks"
    >
> {
  // The field-tree repair `drawFieldValues` runs, requested WITH the parse:
  // a chained await is a round trip of its own. A failed load never awaits
  // it, so its rejection is marked handled here.
  const formTree = import("./form-tree");
  formTree.catch(() => {});
  const structure = import("./n-up-structure");
  structure.catch(() => {});
  const lib = await loadPdfLib();
  const source = await loadPdf(bytes);
  const pages = source.getPages();
  if (pages.length === 0) {
    throw new PdfEngineError("This PDF has no pages to lay out.");
  }

  const planned = plan(pages.map(visiblePageFrame));
  const { size, cells } = planned;
  const perSheet = cells.length;

  const out = await lib.PDFDocument.create();
  const { byIndex, undrawnFields, undrawnMarks } = await embedSourcePages(
    lib,
    source,
    out,
    (await formTree).repairFieldTree,
    N_UP_LAYOUT_REFUSAL,
  );

  const sheets = Math.ceil(pages.length / perSheet);
  const sheetRefs = [];
  for (let s = 0; s < sheets; s += 1) {
    const sheet = out.addPage([size.width, size.height]);
    sheetRefs.push(sheet.ref);
    for (let slot = 0; slot < perSheet; slot += 1) {
      const index = s * perSheet + slot;
      const page = pages[index];
      if (!page) break;
      const cell = cells[slot]!;
      const frame = visiblePageFrame(page);
      const place = placeOverlay({
        pageBox: cell,
        pageRotation: 0,
        formWidth: frame.box.width,
        formHeight: frame.box.height,
        overlayRotation: frame.rotation,
        fit: "fit",
      });
      const form = byIndex.get(index);
      if (form) {
        sheet.drawPage(form, {
          x: place.x,
          y: place.y,
          width: place.width,
          height: place.height,
          rotate: lib.degrees(place.rotate),
        });
      }
      if (borders) {
        const scale = fitScale(frame, cell);
        const w = frame.width * scale;
        const h = frame.height * scale;
        sheet.drawRectangle({
          x: cell.x + (cell.width - w) / 2,
          y: cell.y + (cell.height - h) / 2,
          width: w,
          height: h,
          borderColor: lib.rgb(0.55, 0.55, 0.55),
          borderWidth: N_UP_BORDER_PT,
        });
      }
    }
    onSheet?.(
      lib,
      sheet,
      Math.min(perSheet, pages.length - s * perSheet),
      planned,
    );
  }

  // Title, author, subject, keywords, /Lang and the bookmarks, each opening
  // the sheet its page is on (audit n-up-pdf#5).
  (await structure).carryNUpStructure(
    lib,
    source,
    out,
    sheetRefs,
    cells,
    perSheet,
  );
  stampProducer(out);
  return {
    ...planned,
    bytes: await out.save(),
    sourcePages: pages.length,
    sheets,
    undrawnFields,
    undrawnMarks,
  };
}

/** "notes.pdf" with 4 per sheet → "notes-4-up.pdf". */
export function nUpOutputName(sourceName: string, perSheet: NUpCount): string {
  return outputName(sourceName, `${perSheet}-up`);
}
