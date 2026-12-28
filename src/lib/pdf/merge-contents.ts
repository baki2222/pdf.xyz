import type { PDFDocument, PDFPage, PDFRef } from "pdf-lib";
import type { PdfLibModule } from "./pdf-lib";
import {
  drawnWidth,
  drawRuns,
  fitRuns,
  nameNote,
  nameRuns,
  runsWidth,
} from "./name-runs";
import { embedDrawingFont } from "./unicode-font";

/**
 * Merge PDF's "Add a contents page": pages put IN FRONT of the merged pages,
 * listing each file by name with the page it starts on, every line a link
 * (an explicit `/Dest` to that page object, so it survives any later page
 * renumbering in a viewer). The numbers are the merged file's own page
 * numbers, contents pages included, so "7" is the seventh page a viewer
 * shows. Bookmarks point at page OBJECTS, not indexes, so they keep opening
 * the right page when the contents pages are inserted before them.
 */

export interface ContentsEntry {
  title: string;
  /** The entry's first page in the merged document, before contents pages. */
  page: PDFPage;
}

const MARGIN = 56;
const TITLE_SIZE = 20;
const ENTRY_SIZE = 11;
const LINE = 20;
const TITLE_GAP = 40;

/** Heading on every contents page. */
export const CONTENTS_TITLE = "Contents";

/** How many entries fit a contents page of `height` points. */
export function entriesPerPage(height: number): number {
  return Math.max(
    1,
    Math.floor((height - 2 * MARGIN - TITLE_SIZE - TITLE_GAP) / LINE) + 1,
  );
}

/**
 * Insert the contents pages at the front of `out`. With `padToEven`, an odd
 * number of them is followed by one blank page, so a merged file that
 * starts on the front of a sheet still does when printed double-sided; the
 * entries' numbers count it. Returns how many contents and blank pages were
 * inserted, and what to say of names not drawn as they are.
 */
export async function addContentsPages(
  lib: PdfLibModule,
  out: PDFDocument,
  entries: readonly ContentsEntry[],
  { padToEven = false }: { padToEven?: boolean } = {},
): Promise<{ contents: number; blank: number; note: string | null }> {
  const { PDFName, rgb } = lib;
  if (entries.length === 0) return { contents: 0, blank: 0, note: null };
  const first = out.getPage(0);
  const { width: w0, height: h0 } = first.getSize();
  const turned = first.getRotation().angle % 180 !== 0;
  // The first merged page's displayed size, so the contents read as part of
  // the same document; never smaller than a postcard.
  const width = Math.max(300, turned ? h0 : w0);
  const height = Math.max(400, turned ? w0 : h0);

  const bold = await embedDrawingFont(out, [CONTENTS_TITLE], "sans-bold");
  const numbers = await embedDrawingFont(out, ["0123456789. "], "sans");

  const per = entriesPerPage(height);
  const pageCount = Math.ceil(entries.length / per);
  const inner = width - 2 * MARGIN;

  // Insert them all first: an entry's number counts every contents page.
  const pages: PDFPage[] = [];
  for (let p = 0; p < pageCount; p++) {
    pages.push(out.insertPage(p, [width, height]));
  }
  const blank = padToEven && pageCount % 2 === 1 ? 1 : 0;
  if (blank) out.insertPage(pageCount, [width, height]);
  const order = out.getPages();
  for (let p = 0; p < pageCount; p++) {
    const page = pages[p]!;
    page.drawText(CONTENTS_TITLE, {
      x: MARGIN,
      y: height - MARGIN - TITLE_SIZE,
      size: TITLE_SIZE,
      font: bold,
      color: rgb(0.1, 0.1, 0.1),
    });
    const slice = entries.slice(p * per, (p + 1) * per);
    for (const [k, entry] of slice.entries()) {
      const target = order.findIndex((pg) => pg.ref === entry.page.ref);
      if (target < 0)
        throw new Error("a contents entry's page is not in the file");
      const label = String(target + 1);
      const labelWidth = drawnWidth(numbers, label, ENTRY_SIZE);
      const name = await fitRuns(
        out,
        await nameRuns(out, entry.title),
        ENTRY_SIZE,
        inner - labelWidth - 24,
      );
      const nameWidth = runsWidth(name, ENTRY_SIZE);
      const y = height - MARGIN - TITLE_SIZE - TITLE_GAP - k * LINE;
      drawRuns(
        page,
        name,
        ENTRY_SIZE,
        { x: MARGIN, y },
        { color: rgb(0.1, 0.1, 0.1) },
      );
      // Dot leaders between the name and its page number.
      const dotsFrom = MARGIN + nameWidth + 6;
      const dotsTo = MARGIN + inner - labelWidth - 6;
      const space = drawnWidth(numbers, " ", ENTRY_SIZE);
      const unit = drawnWidth(numbers, ".", ENTRY_SIZE) + space;
      // The last dot has no space after it.
      const n = Math.max(0, Math.floor((dotsTo - dotsFrom + space) / unit));
      if (n > 0) {
        const dots = ". ".repeat(n).trimEnd();
        page.drawText(dots, {
          x: dotsTo - (n * unit - space),
          y,
          size: ENTRY_SIZE,
          font: numbers,
          color: rgb(0.55, 0.55, 0.55),
        });
      }
      page.drawText(label, {
        x: MARGIN + inner - labelWidth,
        y,
        size: ENTRY_SIZE,
        font: numbers,
        color: rgb(0.1, 0.1, 0.1),
      });
      const link = out.context.register(
        out.context.obj({
          Type: "Annot",
          Subtype: "Link",
          Rect: [MARGIN, y - 5, MARGIN + inner, y + ENTRY_SIZE + 3],
          Border: [0, 0, 0],
          Dest: [entry.page.ref as PDFRef, PDFName.of("Fit")],
        }),
      );
      page.node.addAnnot(link);
    }
  }
  return { contents: pageCount, blank, note: nameNote(out) };
}
