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
export interface PageTextBox {
  x: number;
  y: number;
  width: number;
  height: number;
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
    const page = await doc.getPage(
      Math.min(Math.max(index, 0), doc.numPages - 1) + 1,
    );
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const boxes: PageTextBox[] = [];
    for (const item of content.items) {
      if (!("str" in item) || item.str.trim().length === 0) continue;
      const [, , , , e, f] = item.transform as number[];
      // The item's own height, or its font size when pdf.js reports none.
      const size = Math.hypot(item.transform[2]!, item.transform[3]!);
      const height = item.height > 0 ? item.height : size;
      // From a little below the baseline (descenders) to the top of the line.
      const [x0, y0] = viewport.convertToViewportPoint(
        e!,
        f! - height * 0.25,
      ) as [number, number];
      const [x1, y1] = viewport.convertToViewportPoint(
        e! + item.width,
        f! + height,
      ) as [number, number];
      boxes.push({
        x: Math.min(x0, x1),
        y: Math.min(y0, y1),
        width: Math.abs(x1 - x0),
        height: Math.abs(y1 - y0),
      });
    }
    return boxes;
  } finally {
    await task.destroy();
  }
}
