import type { PDFDocument, PDFPage } from "pdf-lib";
import type { PdfLibModule } from "./pdf-lib";
import {
  drawRuns,
  fitRuns,
  nameNote,
  nameRuns,
  runsWidth,
  type NameRun,
} from "./name-runs";
import { INK, placeStamp, toRgb, viewerSize, visibleBox } from "./stamp";

/**
 * Merge PDF's "file name at the foot of its pages" (audit merge-pdf#6,
 * 2026-11-07): each source file's name, small, at the bottom left of every
 * page it contributed, as a reader sees the page (its crop box, turned by its
 * `/Rotate`). Loaded with the option only, so a plain merge never pays for it.
 */

/** The name's size in points; shrunk to {@link MIN_SIZE} before shortening. */
export const MERGE_FILENAME_SIZE = 8;
const MIN_SIZE = 6;
/** Distance from the page's left and bottom edges, in points. */
export const MERGE_FILENAME_MARGIN = 18;

export interface FileNameGroup {
  name: string;
  pages: readonly PDFPage[];
}

/**
 * Draw each group's name on each of its pages. Returns what to say of names
 * not drawn as they are.
 */
export async function stampFileNames(
  lib: PdfLibModule,
  groups: readonly FileNameGroup[],
): Promise<string | null> {
  const doc = groups.find((g) => g.pages.length > 0)?.pages[0]?.doc;
  if (!doc) return null;
  const color = toRgb(lib.rgb, INK);
  for (const group of groups) {
    if (group.name.trim() === "") continue;
    const name = await nameRuns(doc, group.name);
    for (const page of group.pages) {
      const box = visibleBox(page);
      const rotation = page.getRotation().angle;
      const room = Math.max(
        0,
        viewerSize(box, rotation).width - 2 * MERGE_FILENAME_MARGIN,
      );
      const { runs, size } = await fitName(doc, name, room);
      if (runs.length === 0) continue;
      const place = placeStamp({
        box,
        pageRotation: rotation,
        textWidth: runsWidth(runs, size),
        textHeight: Math.max(...runs.map((r) => r.font.heightAtSize(size))),
        h: "left",
        v: "bottom",
        margin: MERGE_FILENAME_MARGIN,
      });
      drawRuns(
        page,
        runs,
        size,
        { x: place.x, y: place.y, angle: place.rotate },
        { color, rotate: lib.degrees(place.rotate) },
      );
    }
  }
  return nameNote(doc);
}

/**
 * The name at the largest size from {@link MERGE_FILENAME_SIZE} down to
 * {@link MIN_SIZE} that fits `room`; still too wide at the smallest, the
 * longest opening that fits with "…" after it.
 */
async function fitName(
  doc: PDFDocument,
  runs: readonly NameRun[],
  room: number,
): Promise<{ runs: readonly NameRun[]; size: number }> {
  let size = MERGE_FILENAME_SIZE;
  while (size > MIN_SIZE && runsWidth(runs, size) > room) size -= 1;
  return { runs: await fitRuns(doc, runs, size, room), size };
}
