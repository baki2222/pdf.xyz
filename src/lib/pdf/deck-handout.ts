import {
  HANDOUT_LINED_COUNT,
  type DeckHandout,
  type HandoutCount,
} from "./deck-handout-options";
import { MAX_PDF_BYTES, outputName } from "./files";
import {
  N_UP_BORDER_PT,
  N_UP_SHEETS,
  layPagesOut,
  nUpCells,
  nUpGrid,
  orientedSheet,
  representativePageSize,
  type SheetPlan,
} from "./n-up";
import { HANDOUT_FAILED } from "@/lib/workers/office-conversion/slide-export";

/**
 * PowerPoint to PDF's handout (audit powerpoint-to-pdf#3): the converted
 * PDF, one slide per page, laid out several slides to a sheet of paper by the
 * sheet maker's own engine (`layPagesOut`). It runs in the browser, on the
 * bytes the job already brought back, so the worker's job is what it always
 * was and a handout that fails costs the visitor nothing.
 *
 * The slides fill the sheet across, then down. The sheet is turned to
 * whichever way draws them larger, except the 3 to a sheet, which is always
 * upright: slides down one side, ruled lines beside each one.
 */

type Size = { width: number; height: number };

/** Clear paper at the sheet's edge, in points: half an inch. */
const EDGE_PT = 36;
/** Between two slides, and between a slide and its lines. */
const GAP_PT = 18;
/** Between the three slides that have lines, so each keeps its own. */
const LINED_ROW_GAP_PT = 36;
/** The least room between two ruled lines, 8 mm: room for handwriting. */
const LINE_STEP_PT = (8 * 72) / 25.4;

/** The largest PDF laid out, as Multiple Pages per Sheet takes. */
export const HANDOUT_FILE_MAX_BYTES = MAX_PDF_BYTES;

const TOO_LARGE = `This PDF is over ${HANDOUT_FILE_MAX_BYTES / 1024 / 1024} MB, too large to lay out in the browser, so this is the PDF with one slide per page.`;
const NOT_ONLY_SLIDES =
  "No handout was made: the pages of this PDF are not all one size, so some may be notes pages. This is the PDF as it was converted.";

/** One ruled line, in PDF space (from the bottom of the sheet). */
export interface HandoutLine {
  x1: number;
  x2: number;
  y: number;
}

export interface HandoutPlan extends SheetPlan {
  /** The lines beside each place, from the top; empty when there are none. */
  lines: HandoutLine[][];
}

/** `count` places on `size`, across then down, inside the clear edge. */
function places(size: Size, count: HandoutCount, rtl: boolean) {
  const grid =
    count === 1
      ? { cols: 1, rows: 1 }
      : nUpGrid(count, size.width > size.height);
  // `nUpCells` keeps one margin at the edges and between the cells: lay out
  // the sheet less the difference, then move the cells back in.
  const inset = EDGE_PT - GAP_PT;
  return nUpCells(
    { width: size.width - 2 * inset, height: size.height - 2 * inset },
    grid,
    "across",
    GAP_PT,
    rtl,
  ).map((cell) => ({ ...cell, x: cell.x + inset, y: cell.y + inset }));
}

function linedPlan(size: Size, rtl: boolean): HandoutPlan {
  const count = HANDOUT_LINED_COUNT;
  const width = (size.width - 2 * EDGE_PT - GAP_PT) / 2;
  const height =
    (size.height - 2 * EDGE_PT - (count - 1) * LINED_ROW_GAP_PT) / count;
  const left = EDGE_PT;
  const right = EDGE_PT + width + GAP_PT;
  const cells = Array.from({ length: count }, (_, row) => ({
    x: rtl ? right : left,
    y: size.height - EDGE_PT - height - row * (height + LINED_ROW_GAP_PT),
    width,
    height,
  }));
  const rules = Math.floor(height / LINE_STEP_PT);
  const step = height / rules;
  const x1 = rtl ? left : right;
  const lines = cells.map((cell) =>
    Array.from({ length: rules }, (_, k) => ({
      x1,
      x2: x1 + width,
      y: cell.y + height - (k + 0.5) * step,
    })),
  );
  return { size, cells, lines };
}

/** Where every slide and every ruled line of a full sheet goes. */
export function handoutLayout(slide: Size, options: DeckHandout): HandoutPlan {
  const paper = N_UP_SHEETS.find((s) => s.id === options.paper)!.size!;
  const { perSheet, rtl } = options;
  if (perSheet === HANDOUT_LINED_COUNT)
    return linedPlan(orientedSheet(paper, false), rtl);
  const [upright, across] = [false, true].map((landscape) => {
    const size = orientedSheet(paper, landscape);
    const cells = places(size, perSheet, rtl);
    const scale = Math.min(
      cells[0]!.width / slide.width,
      cells[0]!.height / slide.height,
    );
    return { size, cells, scale };
  });
  const { size, cells } =
    across!.scale > upright!.scale + 1e-9 ? across! : upright!;
  return { size, cells, lines: [] };
}

export type HandoutOutcome =
  | {
      ok: true;
      output: Uint8Array;
      artifact: { filename: string; contentType: string };
      slides: number;
      sheets: number;
    }
  /** No handout, and the sentence shown beside the PDF as converted. */
  | { ok: false; note: string };

/**
 * The handout of a converted deck. Never throws: whatever goes wrong, the
 * caller still holds the converted PDF and gets a sentence to show with it.
 *
 * LibreOffice prints every slide of a deck at one size and puts notes pages,
 * on paper, after them. The panel does not offer a handout beside notes
 * pages, but a job picked up again after a reload does not say what was
 * ticked; pages of two sizes are left alone here rather than drawn as slides.
 */
export async function makeDeckHandout(
  pdf: Uint8Array,
  filename: string,
  options: DeckHandout,
): Promise<HandoutOutcome> {
  if (pdf.byteLength > HANDOUT_FILE_MAX_BYTES)
    return { ok: false, note: TOO_LARGE };
  let mixed = false;
  try {
    const made = await layPagesOut(
      pdf,
      (frames) => {
        const slide = representativePageSize(frames);
        mixed = frames.some(
          (f) =>
            Math.abs(f.width - slide.width) > 1 ||
            Math.abs(f.height - slide.height) > 1,
        );
        if (mixed) throw new Error(NOT_ONLY_SLIDES);
        return handoutLayout(slide, options);
      },
      true,
      (lib, sheet, filled, plan) => {
        for (const line of plan.lines.slice(0, filled).flat())
          sheet.drawLine({
            start: { x: line.x1, y: line.y },
            end: { x: line.x2, y: line.y },
            thickness: N_UP_BORDER_PT,
            color: lib.rgb(0.55, 0.55, 0.55),
          });
      },
    );
    return {
      ok: true,
      output: made.bytes,
      artifact: {
        filename: outputName(filename, "handout"),
        contentType: "application/pdf",
      },
      slides: made.sourcePages,
      sheets: made.sheets,
    };
  } catch {
    return { ok: false, note: mixed ? NOT_ONLY_SLIDES : HANDOUT_FAILED };
  }
}
