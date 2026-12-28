import { labelsNear, type LabelBox, type PrintedText } from "./field-labels";
import { loadPdf } from "./engine";
import { readExistingFields, type ExistingField } from "./existing-fields";
import { repairFieldTree } from "./form-tree";
import { displayedSize, pageFrame } from "./page-frame";
import { loadPdfLib } from "./pdf-lib";
import { awaitPdfjsDocument, loadPdfjs } from "./pdfjs";
import { NO_PICTURES, PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/**
 * Where each field of a form is drawn, and the words printed beside it, for
 * Fill Forms' page view and its row labels (finding forms-3, 2026-12-28).
 * Everything is in points from the bottom-left corner of the page as a
 * reader sees it (`readExistingFields`).
 *
 * Fetched when a form is open, never before. The row names come with it: asked for
 * apart, they were a second file in every page's list.
 */
export { rowLabels } from "./field-labels";

export interface FieldPlaces {
  /** Each page's size as it is shown. */
  sizes: { width: number; height: number }[];
  fields: ExistingField[];
  /** The words printed beside the boxes, by field name. Reads the pages. */
  printed: (signal?: AbortSignal) => Promise<Record<string, string>>;
}

export interface FieldPlacesOptions {
  /** Fields that need no printed label (the form names them itself). */
  named?: ReadonlySet<string>;
  /** pdf.js loader; tests pass the legacy build. */
  loadReader?: () => Promise<Pick<typeof import("pdfjs-dist"), "getDocument">>;
}

export async function readFieldPlaces(
  bytes: Uint8Array,
  { named, loadReader = loadPdfjs }: FieldPlacesOptions = {},
): Promise<FieldPlaces> {
  const lib = await loadPdfLib();
  const doc = await loadPdf(bytes);
  repairFieldTree(lib, doc);
  const frames = doc.getPages().map(pageFrame);
  const fields = readExistingFields(doc, lib, frames);
  return {
    sizes: frames.map(displayedSize),
    fields,
    printed: (signal) =>
      printedLabels(bytes, boxesByPage(fields), named, loadReader, signal),
  };
}

/** Every box of every page. A radio group is one box, round all its buttons. */
function boxesByPage(fields: readonly ExistingField[]) {
  const pages = new Map<number, LabelBox[]>();
  for (const { name, kind, places } of fields) {
    const onPage = new Map<number, typeof places>();
    for (const p of places)
      onPage.set(p.page, [...(onPage.get(p.page) ?? []), p]);
    for (const [page, list] of onPage) {
      const boxes = pages.get(page) ?? [];
      pages.set(page, boxes);
      if (kind !== "radio") {
        for (const p of list) boxes.push({ name, kind, ...p });
        continue;
      }
      const x = Math.min(...list.map((p) => p.x));
      const y = Math.min(...list.map((p) => p.y));
      boxes.push({
        name,
        kind,
        x,
        y,
        width: Math.max(...list.map((p) => p.x + p.width)) - x,
        height: Math.max(...list.map((p) => p.y + p.height)) - y,
      });
    }
  }
  return pages;
}

async function printedLabels(
  bytes: Uint8Array,
  pages: ReadonlyMap<number, LabelBox[]>,
  named: ReadonlySet<string> | undefined,
  loadReader: NonNullable<FieldPlacesOptions["loadReader"]>,
  signal: AbortSignal | undefined,
): Promise<Record<string, string>> {
  const wanted = [...pages].filter(([, boxes]) =>
    boxes.some((b) => !named?.has(b.name)),
  );
  if (wanted.length === 0) return {};
  // The refusal every pdf.js open makes first.
  const guard = await import("./pdfjs-guard");
  await guard.preflightPdfjsOpen(bytes);
  const pdfjs = await loadReader();
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
    ...NO_PICTURES,
  });
  try {
    const doc = await awaitPdfjsDocument(task);
    const out: Record<string, string> = {};
    for (const [number, boxes] of wanted.sort(([a], [b]) => a - b)) {
      if (signal?.aborted || number > doc.numPages) break;
      const page = await doc.getPage(number);
      const view = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      const texts: PrintedText[] = [];
      for (const item of items) {
        if (!("str" in item) || item.dir === "rtl") continue;
        const [a, b, c, d, e, f] = item.transform as number[];
        const at = view.convertToViewportPoint(e!, f!);
        const along = view.convertToViewportPoint(e! + a!, f! + b!);
        const run = Math.hypot(a!, b!);
        // Upright and left to right, as the reader sees it.
        if (
          run === 0 ||
          along[0]! - at[0]! < 0.99 * run ||
          Math.abs(along[1]! - at[1]!) > 0.02 * run
        )
          continue;
        texts.push({
          str: item.str,
          x: at[0]!,
          y: view.height - at[1]!,
          width: item.width,
          size: Math.hypot(c!, d!),
        });
      }
      page.cleanup();
      for (const [name, label] of Object.entries(labelsNear(boxes, texts)))
        if (!named?.has(name)) out[name] ??= label;
    }
    return out;
  } finally {
    await task.destroy();
  }
}
