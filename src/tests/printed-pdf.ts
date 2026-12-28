/**
 * PDFs shaped as Chromium writes them, made without a Chromium, and the two
 * ways a packed one is held to the one it came from
 * (`@/lib/workers/html-render/pack`).
 */
import { PDFDocument, PDFRawStream } from "pdf-lib";
import { awaitPdfjsDocument } from "@/lib/pdf/pdfjs";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";
import { renderPdfPages } from "./pdf-render";

export interface PrintedParts {
  head?: string;
  /** Each object, in the order it stands in the file. */
  objects?: string[];
  /** After the last object, before the table. */
  after?: string;
  trailer?: string;
}

const CONTENT = "BT /F1 24 Tf 20 100 Td (Printed words) Tj ET";

/** One page of words, tagged, with `cells` more tags than it needs. */
export const printedObjects = (cells = 60): string[] => [
  "1 0 obj\n<</Title (A \\(b\\) c)\n/Creator (Chromium)\n/Producer (Skia/PDF m149)>>\nendobj\n",
  "3 0 obj\n<</Type /Font\n/Subtype /Type1\n/BaseFont /Helvetica>>\nendobj\n",
  `4 0 obj\n<</Length ${CONTENT.length}>> stream\n${CONTENT}\nendstream\nendobj\n`,
  "2 0 obj\n<</Type /Page\n/Parent 5 0 R\n/MediaBox [0 0 300 200]\n/Resources <</Font <</F1 3 0 R>>>>\n/Contents 4 0 R>>\nendobj\n",
  "5 0 obj\n<</Type /Pages\n/Count 1\n/Kids [2 0 R]>>\nendobj\n",
  "6 0 obj\n<</Type /Catalog\n/Pages 5 0 R\n/MarkInfo <</Marked true>>\n/StructTreeRoot 7 0 R\n/Lang (en)>>\nendobj\n",
  `7 0 obj\n<</Type /StructTreeRoot\n/K [${Array.from({ length: cells }, (_, i) => `${8 + i} 0 R`).join(" ")}]>>\nendobj\n`,
  ...Array.from(
    { length: cells },
    (_, i) =>
      `${8 + i} 0 obj\n<</Type /StructElem\n/S /TD\n/P 7 0 R\n/ID <${(i + 256).toString(16)}0>\n/A [<</O /Table\n/RowSpan -1.5>> null true]>>\nendobj\n`,
  ),
];

/** The parts as one file, its table written from where each object stands. */
export function printedPdf({
  head = "%PDF-1.4\n%\u00d3\u00eb\u00e9\u00e1\n",
  objects = printedObjects(),
  after = "",
  trailer,
}: PrintedParts = {}): Uint8Array {
  const at = new Map<number, number>();
  let body = head;
  for (const object of objects) {
    at.set(Number(/^\d+/.exec(object)![0]), body.length);
    body += object;
  }
  body += after;
  const count = Math.max(...at.keys()) + 1;
  const rows = Array.from({ length: count - 1 }, (_, i) =>
    String(at.get(i + 1) ?? 0)
      .padStart(10, "0")
      .concat(" 00000 n \n"),
  );
  return new Uint8Array(
    Buffer.from(
      `${body}xref\n0 ${count}\n0000000000 65535 f \n${rows.join("")}trailer\n<<${trailer ?? `/Size ${count}\n/Root 6 0 R\n/Info 1 0 R`}>>\nstartxref\n${body.length}\n%%EOF\n`,
      "latin1",
    ),
  );
}

/** Every object under its number, as text, and each stream's own bytes. */
export async function pdfObjects(bytes: Uint8Array) {
  const { context } = await PDFDocument.load(bytes, { updateMetadata: false });
  const out: Record<string, string> = {};
  for (const [ref, object] of context.enumerateIndirectObjects())
    out[ref.toString()] =
      object instanceof PDFRawStream
        ? `${object.dict} ${Buffer.from(object.contents).toString("base64")}`
        : String(object);
  return { objects: out, root: String(context.trailerInfo.Root) };
}

/**
 * What a reader gets of a PDF, from pdf.js: its pages with their sizes,
 * words, places, links, fields and tags, its bookmarks and named places, its
 * language and properties; and the points of the pages `drawn`.
 */
export async function pdfAsRead(bytes: Uint8Array, drawn = 2) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    ...PDFJS_DOCUMENT_DEFAULTS,
    data: new Uint8Array(bytes),
    verbosity: 0,
  });
  const doc = await awaitPdfjsDocument(task);
  const pages = [];
  for (let i = 1; i <= doc.numPages; i += 1) {
    const page = await doc.getPage(i);
    const { items, lang } = await page.getTextContent();
    pages.push({
      box: page.view,
      lang,
      words: items.map((item) =>
        "str" in item ? [item.str, item.transform] : [],
      ),
      annotations: await page.getAnnotations(),
      tags: await page.getStructTree(),
    });
  }
  const { info } = await doc.getMetadata();
  const read = {
    pages,
    outline: await doc.getOutline(),
    places: await doc.getDestinations(),
    marks: await doc.getMarkInfo(),
    info: { ...info, PDFFormatVersion: "" },
  };
  await task.destroy();
  const ink = (await renderPdfPages(bytes, 500, { standardFonts: true })).slice(
    0,
    drawn,
  );
  return { read, ink: ink.map(({ data }) => Buffer.from(data)) };
}
