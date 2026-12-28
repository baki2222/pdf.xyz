/**
 * Where each picture of a page goes among the page's paragraphs, for PDF to
 * Word: the reading-order paragraphs poppler gives (`../pdf-text/flow`) and
 * the pictures the page reader finds (`./page-scan`, pictures only), merged
 * into one sequence per page.
 *
 * ── THE RULE, and why it does not move the text ─────────────────────────────
 *
 * The text keeps poppler's reading order exactly; pictures are inserted into
 * it, never the other way round. A picture taking part in the column cut
 * would change the TEXT's order: a figure across both columns of a page
 * removes the gutter that lets the page be read a column at a time, and the
 * left column's sentence would then continue in the right column. So for
 * each picture, by the paragraphs' bounds:
 *
 *  1. before the first paragraph, in reading order, that starts at or below
 *     the picture's top and overlaps it across the page — the text under it,
 *     in its own column (a label printed ON a screenshot counts: it follows
 *     the screenshot);
 *  2. else after the last such paragraph above it — a picture at the foot of
 *     its column;
 *  3. else (no paragraph shares its column — a picture in a margin, beside a
 *     title) before the first paragraph that starts at or below its top;
 *  4. else at the end of the page.
 *
 * Each paragraph's words carry their own formatting (since 2026-11-15):
 * `./docx-run-style` labels poppler's words with the page reader's runs, and
 * adjacent words of one style are written as one run. The TEXT of every run
 * is poppler's, and a cell whose runs would not concatenate to its text is
 * written as one plain run instead.
 *
 * Pictures that land at the same place keep the page's order: top to
 * bottom, then left to right. A page with no paragraphs (a scan) holds its
 * pictures in that order. Where the paragraphs carry no bounds (a reading
 * built by hand, not from a layout), every picture goes after the page's
 * text: a stated fallback, not a guess.
 *
 * ── THE FRAME ───────────────────────────────────────────────────────────────
 *
 * The page reader's boxes are pdf.js's: the crop box, as displayed. poppler's
 * are the media box's. Each picture's box is mapped through the page's
 * `mediaFrame` (`./page-inventory`, `mediaFrames`) before it is compared, so
 * a page whose crop box is inset from its media box (a scanned book page, a
 * trimmed print file) does not put its pictures a margin too high.
 *
 * ── SIZE ────────────────────────────────────────────────────────────────────
 *
 * Each picture keeps the size the page shows it at, unless that is wider or
 * taller than the Word page's text area ({@link docxPageOf}), in which case
 * it is scaled down — both sides by one factor — until it fits. The page is
 * the PDF's first page when that page is portrait, with an inch of margin
 * (a tenth of the shorter side on a page under five inches), or since
 * 2026-12-26 the margins the PDF's own words have; a LANDSCAPE
 * first page — a slide, a printout — gets A4 portrait instead. A Word
 * document flows down its page, and on a landscape one each slide's picture
 * and the text under it break across pages: measured 2026-10-17 in Word 16
 * on the owner's 33-page 4:3 tutorial, 84 Word pages on its own 720 × 540
 * page (60 with half-inch margins), 33 on a portrait page.
 */
import type { FlowBox, PdfFlowText } from "../pdf-text/flow";
import { mirrorBox } from "../pdf-text/reading-flow";
import {
  arabicLanguage,
  numberRuns,
  startsAtRight,
  type PageReading,
} from "./docx-direction";
import { runKey, runStylesOf, type DocxRunStyle } from "./docx-run-style";
import {
  CELL_MARGIN_PT,
  cellLines,
  isSideways,
  scaledStyle,
  tableLayout,
  type CellGeometry,
  type TableLayout,
} from "./docx-table-columns";
import {
  documentFrame,
  isPlaceable,
  measurePage,
  pageExtent,
  placePage,
  marginToTable,
  MIN_MARGIN,
  tableRoom,
  type DocxMargins,
  type DocxPlacement,
  type PageExtent,
  type PageItem,
  type PlacementPage,
} from "./docx-placement";
import { drawnTableLayout, type DrawnTable } from "./docx-drawn-table";
import { cellRuns, shadedRow, shadedText } from "./docx-shades";
import type { RuledGrid } from "../pdf-text/ruled";
import { mapBox } from "./media-frame";
import type {
  PdfPageScan,
  ScannedMedia,
  ScannedPage,
  ScannedPicture,
  ScannedTextLine,
} from "./page-scan";

export interface DocxTextBlock {
  kind: "text";
  /**
   * One cell is a paragraph; two or more a tab-separated row — since #28
   * slice 2 only a lone wide-gapped line or a table kept as tabs: a
   * recognised table is a {@link DocxTableBlock}.
   */
  cells: readonly string[];
  /**
   * Each cell as runs of one formatting (`./docx-run-style`), adjacent words
   * of one style coalesced: `runs[c]`'s texts concatenate to `cells[c]`,
   * EXACTLY — a cell where they would not is written as one plain run, and
   * counted ({@link DocxFormatting.runsDropped}). Absent for a page built by
   * hand (no poppler words), which falls back to {@link paragraphStyle}.
   */
  runs?: readonly (readonly DocxStyledRun[])[];
  /** Every line of it is drawn in a bold face ({@link paragraphStyle}). */
  bold?: true;
  /** Every line of it is drawn in an italic face. */
  italic?: true;
  /** Where it stands (`./docx-placement`); absent is Word's plain paragraph. */
  placement?: DocxPlacement;
  /** Its page was put in reading order (`./docx-direction`). */
  reading?: PageReading;
  /** The page has it from the right, by its place where not by its words. */
  fromRight?: true;
  /** RRGGBB: the band all its words stand on (`./docx-shades`). */
  shade?: string;
}

/** A run of text in one formatting; null is Word's default style. */
export interface DocxStyledRun {
  text: string;
  style: DocxRunStyle | null;
  /** A part of a number, and which way it goes on a line from the right. */
  way?: "left" | "right";
  /** It runs from the right (`./docx-direction`), and in which language. */
  fromRight?: true;
  language?: string;
}

/** How each page's words were formatted, for the result's note. */
export interface DocxFormatting {
  pages: {
    pageNumber: number;
    matched: number;
    total: number;
    capped: boolean;
    textUnread: boolean;
  }[];
  /** Cells whose runs did not concatenate to their text (never expected). */
  runsDropped: number;
}

export interface DocxPictureBlock {
  kind: "picture";
  media: ScannedMedia;
  /** Its extent in the document, points: the shown size, fitted. */
  width: number;
  height: number;
  /** Fractions of the media cut from each side (`a:srcRect`). */
  crop?: { left: number; top: number; right: number; bottom: number };
  /** Clockwise degrees about its centre; 0 upright. */
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  /** Where its line stands (`./docx-placement`). */
  placement?: DocxPlacement;
}

/** White at the top of a page, in twips, where Word drops a space above. */
export interface DocxSpaceBlock {
  kind: "space";
  height: number;
}

/**
 * A Word table (#28 slice 2): one recognised table (a grid segment of
 * `../pdf-text/flow`), on its grid. `columns` are each grid column's width
 * in twips; each row has one slot per column — null for an empty one (the
 * row has no value there), else the slot's source cells (one, or more when
 * cells chain into one column), each as runs, in xMin order. Since
 * 2026-12-23 the widths, the cell margin and which slots are written
 * right-aligned are `./docx-table-columns`'s.
 */
export interface DocxTableBlock {
  kind: "table";
  columns: readonly number[];
  /** White on each side of a cell's text, twips; Word's usual 108 if absent. */
  cellMargin?: number;
  /** How far in from the page margin its first text starts, twips. */
  indent?: number;
  rows: readonly {
    slots: readonly (readonly (readonly DocxStyledRun[])[] | null)[];
    /** One per slot: written right-aligned. Absent when none is. */
    right?: readonly boolean[];
    /** One per slot: RRGGBB, what its words stand on (`./docx-shades`). */
    fills?: readonly (string | undefined)[];
  }[];
  /**
   * The grid the PDF draws, when the table was read from its lines
   * (`./docx-drawn-table`, 2026-12-27). A slot then holds the cell that
   * STARTS there, and in its text a line feed ends a paragraph.
   */
  drawn?: DrawnTable;
  /**
   * Its page was put in reading order. Where that reads from the right, the
   * first column here is the rightmost.
   */
  reading?: PageReading;
}

export type DocxBlock =
  DocxTextBlock | DocxPictureBlock | DocxTableBlock | DocxSpaceBlock;

/** The Word page: its size and its text area, points. */
export interface DocxPage {
  width: number;
  height: number;
  margin: number;
  /** The PDF's own margins, where its words say them; else `margin` all round. */
  margins?: DocxMargins;
}

/** The page's margins, side by side. */
export function marginsOf(page: DocxPage): DocxMargins {
  const m = page.margin;
  return page.margins ?? { left: m, right: m, top: m, bottom: m };
}

export interface DocxDocument {
  page: DocxPage;
  /** One entry per PDF page, in order; an empty one adds nothing. */
  pages: DocxBlock[][];
  /** Present when any page carried poppler's words (`pieces`). */
  formatting?: DocxFormatting;
  /**
   * #28 slice 2: Word tables written, and recognised tables kept as tabbed
   * rows — the flow's `tablesAsTabs` plus any this layout or the engine's
   * size fallback converted back. Present when either is above 0. For
   * tests and logs; no result note reads it yet.
   */
  tables?: { written: number; asTabs: number };
  /** Pages whose paragraphs carry their place (`./docx-placement`). */
  placedPages?: number;
}

/** Word's own page-size limits: 0.1 to 22 inches a side. */
const PAGE_MIN_PT = 7.2;
const PAGE_MAX_PT = 1584;
/** An inch of margin, or a tenth of the shorter side on a small page. */
const MARGIN_PT = 72;
const SMALL_PAGE_PT = 360;

/** A4 portrait, points (11,906 × 16,838 twips, Word's own A4). */
export const A4_PORTRAIT = { width: 595.3, height: 841.9 } as const;

/**
 * The Word page for a PDF whose first page is `width` × `height` points:
 * that page, or A4 upright when it is landscape — scaled, its shape kept,
 * into Word's limits when it is larger (or smaller) than Word allows. Until
 * the review of 2026-10-17 each side was clamped on its own, and an A0
 * poster's page came out a 22-inch square.
 */
export function docxPageOf(width: number, height: number): DocxPage {
  const finite = (v: number) => (Number.isFinite(v) && v > 0 ? v : 612);
  const clamp = (v: number) => Math.min(PAGE_MAX_PT, Math.max(PAGE_MIN_PT, v));
  const landscape = finite(width) > finite(height);
  let w = landscape ? A4_PORTRAIT.width : finite(width);
  let h = landscape ? A4_PORTRAIT.height : finite(height);
  const down = Math.min(1, PAGE_MAX_PT / Math.max(w, h));
  w *= down;
  h *= down;
  const up = Math.max(1, PAGE_MIN_PT / Math.min(w, h));
  // A shape too extreme for both limits keeps the long side's.
  w = clamp(w * up);
  h = clamp(h * up);
  const shorter = Math.min(w, h);
  return {
    width: w,
    height: h,
    margin: shorter >= SMALL_PAGE_PT ? MARGIN_PT : shorter / 10,
  };
}

/**
 * What a picture's page holds beside it, points: the point the page starts
 * with, and what Word leaves under a picture that stands on a line. A picture
 * as tall as the text area would go to the next page and leave its own blank.
 */
const PICTURE_LINE_PT = 5;

/** The factor that fits `width` × `height` inside the text area, at most 1. */
export function fitToText(
  page: DocxPage,
  width: number,
  height: number,
): number {
  const m = marginsOf(page);
  const textW = page.width - m.left - m.right;
  const textH = Math.max(1, page.height - m.top - m.bottom - PICTURE_LINE_PT);
  return Math.min(
    1,
    textW / Math.max(width, 1e-9),
    textH / Math.max(height, 1e-9),
  );
}

type Box = readonly [number, number, number, number];

/**
 * Where each picture box goes: the index of the paragraph it is placed
 * BEFORE (`paragraphs.length` for the end), by the rule in the docblock.
 */
export function insertionPoints(
  paragraphs: readonly (FlowBox | undefined)[],
  pictures: readonly Box[],
): number[] {
  const overlaps = (q: FlowBox, p: Box) =>
    Math.min(q[2], p[2]) - Math.max(q[0], p[0]) > 1;
  return pictures.map((p) => {
    const boxes = paragraphs.map((q, i) => ({ q, i }));
    if (boxes.some(({ q }) => !q)) return paragraphs.length;
    const below = boxes.find(({ q }) => overlaps(q!, p) && q![1] >= p[1] - 0.5);
    if (below) return below.i;
    const above = boxes.filter(({ q }) => overlaps(q!, p) && q![1] < p[1]);
    if (above.length) return above[above.length - 1]!.i + 1;
    const lower = boxes.find(({ q }) => q![1] >= p[1] - 0.5);
    return lower ? lower.i : paragraphs.length;
  });
}

function pictureBlock(page: DocxPage, pic: ScannedPicture): DocxPictureBlock {
  // A turned picture's extent is its own, unturned size: Word turns it.
  const s = fitToText(page, pic.width, pic.height);
  return {
    kind: "picture",
    media: pic.media,
    width: pic.width * s,
    height: pic.height * s,
    ...(pic.crop ? { crop: pic.crop } : {}),
    rotation:
      Math.min(pic.rotation, 360 - pic.rotation) < 0.01 ? 0 : pic.rotation,
    flipH: pic.flipH,
    flipV: pic.flipV,
  };
}

/**
 * Bold and italic for one paragraph, from the page reader's fonts: bold when
 * EVERY visible run of every line the reader drew inside the paragraph's
 * box is in a bold face, italic likewise; nothing when the reader drew no
 * visible line there. A whole paragraph or none: a bold word inside a
 * sentence is not carried, since poppler's words and pdf.js's runs are not
 * matched one to one. A title, a heading, a caption set in bold — what a
 * slide-like PDF is mostly made of — is. Lines are matched by their centre,
 * mapped into poppler's frame (`mediaFrame`).
 *
 * Since 2026-11-15 the FALLBACK only: a page that carries poppler's words
 * (`pieces`, every page read from a layout) gets each word's own style from
 * `./docx-run-style` instead; this serves a page built by hand.
 */
export function paragraphStyle(
  box: FlowBox | undefined,
  page: ScannedPage | undefined,
): { bold?: true; italic?: true } {
  if (!box || !page) return {};
  const lines = page.items.filter(
    (i): i is ScannedTextLine => i.kind === "text",
  );
  const runs = lines
    .filter((l) => {
      const [x0, y0, x1, y1] = mapBox(page.mediaFrame, [
        l.x,
        l.y,
        l.x + l.width,
        l.y + l.height,
      ]);
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      return (
        cx >= box[0] - 1 &&
        cx <= box[2] + 1 &&
        cy >= box[1] - 1 &&
        cy <= box[3] + 1
      );
    })
    .flatMap((l) => l.runs)
    .filter((r) => !r.invisible && r.text.trim());
  if (runs.length === 0) return {};
  return {
    ...(runs.every((r) => r.bold) ? { bold: true as const } : {}),
    ...(runs.every((r) => r.italic) ? { italic: true as const } : {}),
  };
}

/** The pictures a page reader found on `page`, in the order placed. */
export function scannedPictures(
  page: ScannedPage | undefined,
): ScannedPicture[] {
  return (page?.items ?? []).filter(
    (i): i is ScannedPicture => i.kind === "picture" && i.role === "image",
  );
}

/** Each of them with its box in poppler's frame. */
const placedPictures = (page: ScannedPage | undefined) =>
  scannedPictures(page).map((pic) => ({
    pic,
    box: mapBox(page?.mediaFrame, [
      pic.x,
      pic.y,
      pic.x + pic.width,
      pic.y + pic.height,
    ]),
  }));

/** `page` in a mirror: what stood at its right edge stands at its left one. */
function mirroredPage(page: PlacementPage): PlacementPage {
  const mirror = page.box[0] + page.box[2];
  return {
    ...page,
    pieces: page.pieces.map((cells) =>
      cells.map((cell) =>
        cell.map((p) => ({ ...p, box: mirrorBox(p.box, mirror) })),
      ),
    ),
  };
}

/**
 * The document: every PDF page's paragraphs in poppler's order, with the
 * page's pictures placed among them by {@link insertionPoints}.
 *
 * TABLES (since #28 slice 2, 2026-11-15). Consecutive paragraphs the flow
 * marks as rows of one table (`PdfFlowTextPage.tables`) are gathered into
 * one {@link DocxTableBlock}: cell c of a row goes into the slot of its
 * column, `col[c]`, appended in order, so a row missing a value leaves that
 * slot empty and the values after it stay in their columns. Every cell's
 * runs are made exactly as a paragraph's are (coalesced, the cell's text
 * checked, a plain run where they would not match). A picture whose place
 * falls between two rows of one table goes after the table's last row: a
 * paragraph cannot stand inside a row. With `tables: false` (the engine's
 * size fallback) every table is written as its tabbed rows and counted.
 * Since 2026-12-23 a table's columns, margins and right-aligned cells come
 * from where its cells sit and how wide Word sets them
 * (`./docx-table-columns`); until then a column was as wide as from its
 * start to the next one's, the last as wide as its own text.
 * With `typefaces: false` (the size fallback's second step, since #28 slice
 * 4) no word names a font (`./docx-run-style`, `runStylesOf`).
 *
 * Since 2026-12-26 the page has the PDF's margins, and each paragraph,
 * picture and table its place in it (`./docx-placement`), on every page that
 * says enough of it; `placement: false` (the size fallback's FIRST step)
 * writes the document without any of it, as before that day.
 */
export function docxDocumentOf(
  flow: PdfFlowText,
  scan: PdfPageScan,
  options: {
    tables?: boolean;
    /** False: every line of a drawn table is the same thin one. */
    borders?: boolean;
    typefaces?: boolean;
    placement?: boolean;
  } = {},
): DocxDocument {
  const first = scan.pages[0];
  const page = docxPageOf(first?.width ?? 612, first?.height ?? 792);
  const count = Math.max(flow.pageCount, scan.pageCount);
  const pages: DocxBlock[][] = [];
  // One lookup each, not a search per page: a 2,000-page document searched
  // its pages 2,000 times over.
  const flowPages = new Map(flow.pages.map((p) => [p.pageNumber, p]));
  const scanPages = new Map(scan.pages.map((p) => [p.pageNumber, p]));
  const formatting: DocxFormatting = { pages: [], runsDropped: 0 };
  let worded = false;
  const tables = { written: 0, asTabs: 0 };
  // The page's margins come from every page's words, so those are read first.
  const styledPages = new Map<number, ReturnType<typeof runStylesOf>>();
  const placeable = new Map<
    number,
    { at: PlacementPage; extent: PageExtent }
  >();
  const extents: PageExtent[] = [];
  /** How far a drawn table goes from the side the text starts at, points. */
  let drawnTo = 0;
  // Text that reads from the right starts there: its page is measured in a
  // mirror, and the two margins change places at the end.
  const mirrored = flow.pages.filter((p) => p.readFrom?.mirror != null).length;
  const fromRight = mirrored * 2 > flow.pages.length;
  // A page A4 stands in for, or one made smaller, has no place to keep.
  const ownSize =
    options.placement !== false &&
    first !== undefined &&
    page.width === first.width &&
    page.height === first.height;
  for (let n = 1; n <= count; n++) {
    const text = flowPages.get(n);
    const scanned = scanPages.get(n);
    if (!text?.pieces) continue;
    const styled = runStylesOf(
      text,
      scanned,
      options.typefaces === false ? { typefaces: false } : {},
    );
    styledPages.set(n, styled);
    if (
      !ownSize ||
      !scanned ||
      Math.abs(scanned.width - page.width) > 1 ||
      Math.abs(scanned.height - page.height) > 1
    )
      continue;
    const at: PlacementPage = {
      box: mapBox(scanned.mediaFrame, [0, 0, scanned.width, scanned.height]),
      pieces: text.pieces,
      pictures: placedPictures(scanned).map((p) => p.box),
    };
    // A table with lines stands where it is drawn, and says nothing of the
    // edges of the running text beside it.
    const seen = fromRight ? mirroredPage(at) : at;
    const prose = text.tables?.some((row) => row?.ruled)
      ? pageExtent({
          ...seen,
          pieces: seen.pieces.filter((_, i) => !text.tables?.[i]?.ruled),
        })
      : null;
    const extent = !isPlaceable(at, styled.matched, styled.total)
      ? null
      : prose?.prose
        ? prose
        : pageExtent(seen);
    if (!extent) continue;
    placeable.set(n, { at, extent });
    // Down the page a drawn table goes as far as its lines, not its words.
    for (const row of text.tables ?? []) {
      if (row?.ruled?.row !== 0) continue;
      const { xs, ys } = row.ruled.grid;
      const mirror = text.readFrom?.mirror ?? null;
      const [x0, x1] =
        mirror === null
          ? [xs[0]!, xs.at(-1)!]
          : [mirror - xs.at(-1)!, mirror - xs[0]!];
      drawnTo = Math.max(drawnTo, fromRight ? at.box[2] - x0 : x1 - at.box[0]);
      extent.top = Math.min(extent.top, ys[0]! - at.box[1]);
      extent.bottom = Math.max(extent.bottom, ys.at(-1)! - at.box[1] + 6);
    }
    extents.push(extent);
  }
  let margins = documentFrame(extents, page.width, page.height);
  if (margins)
    margins.right = marginToTable(margins.right, page.width - drawnTo);
  if (margins && fromRight) {
    const { left: right, right: left, top, bottom } = margins;
    margins = { left, right, top, bottom };
  }
  if (margins) page.margins = margins;
  const area = marginsOf(page);
  const textWidth = page.width - area.left - area.right;
  /** How wide a table may be: on the PDF's own margins its borders stand out. */
  const roomFor = (cell: number) =>
    margins ? tableRoom(margins, page.width, cell) : textWidth;
  let placedPages = 0;
  for (let n = 1; n <= count; n++) {
    const text = flowPages.get(n);
    const scanned = scanPages.get(n);
    const paragraphs = text?.paragraphs ?? [];
    const styled = styledPages.get(n) ?? null;
    if (styled) {
      worded = true;
      formatting.pages.push({
        pageNumber: n,
        matched: styled.matched,
        total: styled.total,
        capped: styled.capped,
        textUnread: scanned?.textUnread === true,
      });
    }
    const boxes = paragraphs.map((_, i) => text?.boxes?.[i]);
    const mirror = text?.readFrom?.mirror ?? null;
    const arabic =
      text?.readFrom && arabicLanguage(paragraphs.flat().join(" "));
    const reading: PageReading | undefined = text?.readFrom && {
      fromRight: mirror !== null,
      ...(arabic ? { arabic } : {}),
    };
    /** Row i's words where its table's columns are, which a mirror turns. */
    const rowPieces = (i: number) => {
      const pieces = text?.pieces?.[i];
      if (mirror === null) return pieces;
      return pieces?.map((cell) =>
        cell.map((piece) => ({ ...piece, box: mirrorBox(piece.box, mirror) })),
      );
    };
    const pictures = placedPictures(scanned).sort(
      (a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0],
    );
    // The table rows this page writes as Word tables: by id, only where its
    // rows are consecutive (true by construction; otherwise tabbed rows,
    // counted, never a throw).
    tables.asTabs += text?.tablesAsTabs ?? 0;
    const rowOf = (i: number) =>
      options.tables === false ? undefined : text?.tables?.[i];
    const runIds = new Set<number>();
    const broken = new Set<number>();
    for (let i = 0; i < paragraphs.length; i++) {
      const row = rowOf(i);
      if (!row) continue;
      if (rowOf(i - 1)?.table === row.table) continue;
      if (runIds.has(row.table)) broken.add(row.table);
      runIds.add(row.table);
    }
    if (options.tables === false) {
      const ids = new Set(
        (text?.tables ?? []).flatMap((r) => (r ? [r.table] : [])),
      );
      tables.asTabs += ids.size;
    }
    tables.asTabs += broken.size;
    const tableAt = (i: number) => {
      const row = rowOf(i);
      return row && !broken.has(row.table) ? row : undefined;
    };
    const sameTable = (i: number) =>
      i > 0 &&
      i < paragraphs.length &&
      tableAt(i) !== undefined &&
      tableAt(i - 1)?.table === tableAt(i)!.table;
    const at = insertionPoints(
      boxes,
      pictures.map((p) => p.box),
    ).map((i) => {
      // Never between two rows of one table: after its last row.
      let j = i;
      while (sameTable(j)) j += 1;
      return j;
    });
    const runsOf = (i: number): (readonly DocxStyledRun[])[] | null => {
      const cells = paragraphs[i]!;
      const pieces = text?.pieces?.[i];
      if (!(styled && pieces)) return null;
      return cells.map((cell, c) => {
        const out = coalesce(
          (pieces[c] ?? []).flatMap((piece, k, own) =>
            numberRuns(piece, styled.styles[i]?.[c]?.[k] ?? null, own[k - 1]),
          ),
        );
        if (out.map((r) => r.text).join("") === cell) return out;
        // Never write different text: the cell goes out as one plain
        // run, and the engine's conservation check reads it back.
        formatting.runsDropped += 1;
        return [{ text: cell, style: null }];
      });
    };
    /** Does paragraph i start at the right: by its words, or as it is drawn? */
    const isFromRight = (i: number): boolean => {
      if (!reading) return false;
      const pieces = text?.pieces?.[i]?.flat() ?? [];
      return (
        startsAtRight(paragraphs[i]!.join(" "), reading) ||
        (pieces.length > 0 && pieces.every((p) => p.drawn?.fromRight))
      );
    };
    /** Row i's cells as the PDF draws them, for its table's column widths. */
    const cellsOf = (i: number, sideways: boolean): CellGeometry[] => {
      const row = tableAt(i)!;
      const own = rowPieces(i);
      return paragraphs[i]!.map((cell, c) => {
        const column = row.col[c]!;
        const pieces = own?.[c];
        const [x0, x1] = row.spans[column]!;
        return {
          column,
          text: cell,
          lines: pieces?.length
            ? cellLines(pieces, styled?.styles[i]?.[c], sideways)
            : // Built by hand, without words: as wide as its column.
              [{ x0, x1, height: 10, width: x1 - x0, word: x1 - x0 }],
        };
      });
    };
    /** The layout of the drawn table whose first row is paragraph i. */
    const drawnFrom = (i: number, grid: RuledGrid) =>
      drawnTableLayout(
        grid,
        grid.ys.slice(1).map((_, r) => ({
          col: tableAt(i + r)!.col,
          pieces: rowPieces(i + r)!,
          ...(styled ? { styles: styled.styles[i + r]! } : {}),
        })),
        // Placed, it stands out into the margins as far as it is drawn.
        measured
          ? () => Math.floor(20 * (page.width - 2 * MIN_MARGIN)) / 20
          : roomFor,
        {
          sides: options.borders !== false,
          // A larger page than Word has is made smaller, its rows too.
          down: Math.min(1, page.height / (scanned?.height ?? page.height)),
        },
      );
    /** The layout of the table whose first row is paragraph i. */
    const layoutFrom = (i: number) => {
      const at = [i];
      for (let j = i + 1; sameTable(j); j++) at.push(j);
      const sideways = isSideways(
        at.flatMap((j) => text?.pieces?.[j]?.flat() ?? []),
      );
      const rows = at.map((j) => cellsOf(j, sideways));
      const { spans } = tableAt(i)!;
      const layout = tableLayout(spans, rows, roomFor(CELL_MARGIN_PT));
      // Squeezed until its cells' white gave way, it stands out by less.
      return layout.cellMargin === twipsOf(CELL_MARGIN_PT)
        ? layout
        : tableLayout(spans, rows, textWidth);
    };
    const { at: at0, extent } = placeable.get(n) ?? {};
    const measured =
      at0 && styled && margins
        ? measurePage(
            at0,
            paragraphs.map((cells, i) => ({
              cells,
              pieces: at0.pieces[i]!,
              styles: styled.styles[i],
              inTable: tableAt(i) !== undefined,
              fromRight: isFromRight(i),
            })),
            margins,
            page.width,
            extent,
          )
        : null;
    /** What each block is, for its space above; parallel to `blocks`. */
    const items: PageItem[] = [];
    const blocks: DocxBlock[] = [];
    /** The pictures in the order they are written. */
    const shownPictures: typeof pictures = [];
    let table = null as {
      id: number;
      block: DocxTableBlock;
      layout: Pick<TableLayout, "columns" | "cellMargin" | "scale"> &
        Partial<Pick<TableLayout, "right">>;
      /**
       * What the drawn cells are filled in, by row and column: null for no
       * one colour. One that is not here is white.
       */
      fills?: ReadonlyMap<string, string | null>;
    } | null;
    for (let i = 0; i <= paragraphs.length; i++) {
      pictures.forEach((p, k) => {
        if (at[k] !== i) return;
        const block = pictureBlock(page, p.pic);
        blocks.push(block);
        shownPictures.push(p);
        const [, top, , bottom] = p.box;
        items.push({ kind: "picture", top, bottom, height: block.height });
      });
      if (i < paragraphs.length) {
        const cells = paragraphs[i]!;
        const runs = runsOf(i);
        const row = tableAt(i);
        if (row) {
          if (table?.id !== row.table) {
            const grid = row.ruled?.grid;
            const drawn = grid && drawnFrom(i, grid);
            const layout = drawn ?? layoutFrom(i);
            table = {
              id: row.table,
              block: {
                kind: "table",
                columns: layout.columns,
                cellMargin: layout.cellMargin,
                rows: [],
                ...(drawn ? { drawn: drawn.drawn } : {}),
                ...(reading ? { reading } : {}),
              },
              layout,
              ...(grid
                ? {
                    fills: new Map(
                      grid.cells.flatMap((c) =>
                        c.fill === undefined
                          ? []
                          : [[`${c.row} ${c.col}`, c.fill] as const],
                      ),
                    ),
                  }
                : {}),
            };
            if (measured)
              table.block.indent = grid
                ? measured.drawnAt(
                    grid.xs[0]!,
                    grid.xs.at(-1)!,
                    layout.columns,
                    layout.cellMargin,
                    mirror,
                  )
                : measured.tableAt(
                    row.spans[0]![0],
                    layout.columns,
                    roomFor(layout.cellMargin / 20),
                    mirror,
                  );
            blocks.push(table.block);
            items.push({
              kind: "table",
              rows: [],
              ...(drawn
                ? { drawn: { ys: grid!.ys, height: drawn.height } }
                : {}),
            });
            tables.written += 1;
          }
          const item = items[items.length - 1]!;
          if (item.kind === "table") {
            (item.rows as number[]).push(i);
          }
          const { scale } = table.layout;
          const slots: (DocxStyledRun[][] | null)[] = row.spans.map(() => null);
          const { ruled } = row;
          cells.forEach((cell, c) => {
            const k = row.col[c]!;
            const own = (runs?.[c] ?? [{ text: cell, style: null }]).map(
              (run) => ({ ...run, style: scaledStyle(run.style, scale) }),
            );
            (slots[k] ??= []).push(
              ruled
                ? cellRuns(own, table!.fills?.get(`${ruled.row} ${k}`))
                : own,
            );
          });
          const shaded = ruled ? { slots } : shadedRow(slots);
          const right = table.layout.right?.[table.block.rows.length];
          (table.block.rows as DocxTableBlock["rows"][number][]).push({
            ...shaded,
            ...(right?.some(Boolean) ? { right } : {}),
          });
          continue;
        }
        table = null;
        items.push({ kind: "text", index: i });
        const side = {
          ...(reading ? { reading } : {}),
          ...(isFromRight(i) ? { fromRight: true as const } : {}),
        };
        if (runs)
          blocks.push({ kind: "text", cells, ...shadedText(runs), ...side });
        else
          blocks.push({
            kind: "text",
            cells,
            ...side,
            ...paragraphStyle(boxes[i], scanned),
          });
      }
    }
    if (measured && blocks.length > 0) {
      const place = placePage(measured, items, {
        top: at0!.box[1] + area.top,
        room: page.height - area.top - area.bottom,
        area: textWidth,
      });
      placedPages += 1;
      let shown = 0;
      blocks.forEach((block, k) => {
        const where = place.items[k];
        if (!where || block.kind === "table" || block.kind === "space") return;
        block.placement = where;
        if (block.kind !== "picture") return;
        const p = shownPictures[shown++]!;
        block.placement = {
          ...where,
          ...measured.boxAt(p.box[0], p.box[2], block.width),
        };
      });
      const lead = blocks[0]!;
      if (!pages.some((p) => p.length > 0) && lead.kind !== "table") {
        if (lead.kind !== "space" && lead.placement)
          lead.placement = { ...lead.placement, before: place.start };
      } else if (place.start >= LEAST_START)
        blocks.unshift({ kind: "space", height: place.start });
    }
    pages.push(blocks);
  }
  return {
    page,
    pages,
    ...(placedPages > 0 ? { placedPages } : {}),
    ...(worded ? { formatting } : {}),
    ...(tables.written > 0 || tables.asTabs > 0 ? { tables } : {}),
  };
}

const twipsOf = (pt: number) => Math.round(pt * 20);
/** The least white at the top of a page worth a line of its own, twips. */
const LEAST_START = 120;

/** Adjacent runs of one style, as one run. */
export function coalesce(runs: readonly DocxStyledRun[]): DocxStyledRun[] {
  const out: DocxStyledRun[] = [];
  for (const run of runs) {
    const last = out[out.length - 1];
    if (
      last &&
      last.way === run.way &&
      runKey(last.style) === runKey(run.style)
    )
      out[out.length - 1] = { ...last, text: last.text + run.text };
    else out.push({ ...run });
  }
  return out;
}
