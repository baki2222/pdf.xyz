import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import {
  degrees,
  PDFDocument,
  StandardFonts,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import { loadPdf } from "@/lib/pdf/engine";
import {
  findParagraphs,
  readPage,
  type FoundParagraphs,
  type NamedRun,
} from "@/lib/pdf/editor/paragraphs";
import { loadPdfLib } from "@/lib/pdf/pdf-lib";
import { awaitPdfjsDocument } from "@/lib/pdf/pdfjs";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";

/** Pages read as Edit PDF reads them, and small pages to read. */

/** The runs of every page as pdf.js names them, blanks left out. */
export async function runsOf(bytes: Uint8Array): Promise<NamedRun[][]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const require = createRequire(join(process.cwd(), "package.json"));
  const dir = dirname(require.resolve("pdfjs-dist/package.json"))
    .split("\\")
    .join("/");
  const task = pdfjs.getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    wasmUrl: `${dir}/wasm/`,
    cMapUrl: `${dir}/cmaps/`,
    data: bytes.slice(),
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  });
  try {
    const pdf = await awaitPdfjsDocument(task);
    const pages: NamedRun[][] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const { items } = await (await pdf.getPage(n)).getTextContent();
      pages.push(
        items.flatMap((item) => {
          if (!("str" in item) || !item.str.trim() || item.width <= 0)
            return [];
          const [a, b, c, d, e, f] = item.transform as number[];
          return [
            {
              str: item.str,
              width: item.width,
              transform: [a!, b!, c!, d!, e!, f!] as NamedRun["transform"],
            },
          ];
        }),
      );
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

export async function paragraphsOf(
  bytes: Uint8Array,
): Promise<FoundParagraphs<NamedRun>[]> {
  const lib = await loadPdfLib();
  const doc = await loadPdf(bytes.slice());
  const runs = await runsOf(bytes);
  return doc
    .getPages()
    .map((page, i) => findParagraphs(readPage(lib, page), runs[i]!));
}

export interface PlainLine {
  text: string;
  x?: number;
  y?: number;
  size?: number;
  font?: PDFFont;
  /** Clockwise, as seen. */
  turn?: number;
}

/**
 * A page of Helvetica with one `drawText` for each line, 14 points apart from
 * the top unless `y` says otherwise.
 */
export async function plainPage(
  lines: readonly (string | PlainLine)[],
  more?: (page: PDFPage, doc: PDFDocument) => Promise<void> | void,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([500, 700]);
  lines.forEach((entry, i) => {
    const line = typeof entry === "string" ? { text: entry } : entry;
    page.drawText(line.text, {
      x: line.x ?? 60,
      y: line.y ?? 620 - 14 * i,
      size: line.size ?? 11,
      font: line.font ?? font,
      rotate: degrees(-(line.turn ?? 0)),
    });
  });
  await more?.(page, doc);
  return doc.save();
}
