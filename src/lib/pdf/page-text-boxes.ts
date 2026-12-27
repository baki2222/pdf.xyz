import { awaitPdfjsDocument, loadPdfjs } from "./pdfjs";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/**
 * Where the text already on one page sits, as a reader sees the page: one box
 * per pdf.js text item that carries visible characters, in points from the
 * page's TOP-left after its /Rotate and CropBox (pdf.js's own viewport).
 * Header & Footer's preview reads it to warn when a band would print over
 * existing text (audit header-footer#6). Its own module, fetched with the
 * preview, so no first load carries pdf.js.
 */
/**
 * This module's marker in the build: `src/deploy/lazy-chunks.test.ts` holds
 * the chunk that carries it (with pdf.js's reading of a page's text) off
 * every first load (review of lane w2, 2026-11-29).
 */
export const PAGE_TEXT_BOXES_CHUNK = "pdfxyz:lazy:page-text-boxes";

export interface PageTextBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What pdf.js counts no width for: its item is shorter than its letters. */
const SIGN = /\p{Mn}/u;

/**
 * The corners of every letter that the page's content draws, in user space.
 * On the first line of a page from Word in Telugu pdf.js's item is a fifth of
 * the line. A page that cannot be read this way has pdf.js's items only.
 */
async function letterCorners(
  bytes: Uint8Array,
  index: number,
): Promise<[number, number][][]> {
  try {
    const [{ loadPdf }, { loadPdfLib }, content] = await Promise.all([
      import("./engine"),
      import("./pdf-lib"),
      import("./editor/page-content"),
    ]);
    const lib = await loadPdfLib();
    const page = (await loadPdf(bytes)).getPages()[index];
    if (!page) return [];
    return [...content.allGlyphs(content.analyzePage(lib, page))]
      .filter(
        ({ show, index: i }) =>
          content.isVisibleShow(show) && !/^\s/u.test(show.glyphs[i]!.unicode),
      )
      .map(({ show, index: i }) => {
        const { x0, y0, x1, y1 } = show.glyphs[i]!.box;
        return [
          [x0, y0],
          [x1, y0],
          [x0, y1],
          [x1, y1],
        ];
      });
  } catch {
    return [];
  }
}

export async function pageTextBoxes(
  bytes: Uint8Array,
  index: number,
  loadReader: () => Promise<
    Pick<typeof import("pdfjs-dist"), "getDocument">
  > = loadPdfjs,
): Promise<PageTextBox[]> {
  // The same refusal every pdf.js open makes first: a file whose streams
  // would decode past the budget is not handed to pdf.js at all.
  const guard = await import("./pdfjs-guard");
  await guard.preflightPdfjsOpen(bytes);
  const pdfjs = await loadReader();
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  const doc = await awaitPdfjsDocument(task);
  try {
    // The caller reads a failure as "no text found". The message carries
    // this module's marker, which lazy-chunks.test.ts finds in the build.
    if (doc.numPages < 1) throw new Error(`${PAGE_TEXT_BOXES_CHUNK}: no pages`);
    const at = Math.min(Math.max(index, 0), doc.numPages - 1);
    const page = await doc.getPage(at + 1);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const boxes: PageTextBox[] = [];
    const add = (corners: readonly (readonly number[])[]) => {
      const seen = corners.map(
        ([x, y]) => viewport.convertToViewportPoint(x!, y!) as [number, number],
      );
      const xs = seen.map((p) => p[0]);
      const ys = seen.map((p) => p[1]);
      boxes.push({
        x: Math.min(...xs),
        y: Math.min(...ys),
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
      });
    };
    let signs = false;
    for (const item of content.items) {
      if (!("str" in item) || item.str.trim().length === 0) continue;
      const [a, b, c, d, e, f] = item.transform as number[];
      // The item's own height, or its font size when pdf.js reports none.
      const size = Math.hypot(c!, d!);
      const height = item.height > 0 ? item.height : size;
      // The line runs along its own direction and rises along its own "up"
      // (the transform's columns): text drawn turned on a /Rotate page runs
      // up the page in user space and reads level as viewed. WAS the box
      // laid out along user x and y whatever the text's direction, which on
      // such a page stood the box on its end and missed text under the
      // header (review of lane w2, 2026-11-29).
      const run = Math.hypot(a!, b!) || 1;
      const rise = size || 1;
      const dir = [a! / run, b! / run] as const;
      const up = [c! / rise, d! / rise] as const;
      // From a little below the baseline (descenders) to the top of the line.
      add(
        [
          [0, -height * 0.25],
          [item.width, -height * 0.25],
          [0, height],
          [item.width, height],
        ].map(([along, above]) => [
          e! + dir[0] * along! + up[0] * above!,
          f! + dir[1] * along! + up[1] * above!,
        ]),
      );
      signs ||= SIGN.test(item.str);
    }
    if (signs)
      for (const corners of await letterCorners(bytes, at)) add(corners);
    return boxes;
  } finally {
    await task.destroy();
  }
}
