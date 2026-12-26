import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import {
  degrees,
  type PDFContext,
  PDFDocument,
  type PDFFont,
  PDFName,
  type PDFPage,
  type PDFRef,
} from "pdf-lib";
import { loadPdf } from "@/lib/pdf/engine";
import { readExportFrames } from "@/lib/pdf/editor-export";
import type { TextEditObject } from "@/lib/pdf/editor/model";
import {
  setParagraph,
  type SetParagraph,
} from "@/lib/pdf/editor/paragraph-export";
import {
  findParagraphs,
  readPage,
  textEditFromParagraph,
  type FoundParagraphs,
  type NamedRun,
  type Paragraph,
} from "@/lib/pdf/editor/paragraphs";
import { openRunStyles } from "@/lib/pdf/editor/run-styles";
import { placeRuns, textEditFromRun } from "@/lib/pdf/editor/runs";
import { loadPdfLib } from "@/lib/pdf/pdf-lib";
import { awaitPdfjsDocument } from "@/lib/pdf/pdfjs";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";

type LiteralObject = Record<string, unknown>;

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
  const font = await embedDrawingFont(doc, ["Helvetica"], "sans");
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

/** Adds `content` to the page as it is written. `/F` in it is Helvetica. */
export function drawRaw(
  page: PDFPage,
  content: string,
  resources: Record<string, Record<string, PDFRef>> = {},
): void {
  const { context } = page.doc;
  const { Font, ExtGState, XObject } = page.node.normalizedEntries();
  Font.set(PDFName.of("F"), context.register(context.obj(HELVETICA)));
  for (const [kind, names] of Object.entries(resources))
    for (const [name, ref] of Object.entries(names))
      (kind === "XObject" ? XObject : ExtGState).set(PDFName.of(name), ref);
  page.node.addContentStream(context.register(context.stream(content)));
}

const HELVETICA = {
  Type: "Font",
  Subtype: "Type1",
  BaseFont: "Helvetica",
};

/** A form that `content` draws, in the page's space. `/F` is Helvetica. */
export function rawForm(
  { doc: { context } }: PDFPage,
  content: string,
  { XObject = {}, ExtGState = {}, ...entries }: LiteralObject = {},
): PDFRef {
  const helvetica = context.register(context.obj(HELVETICA));
  return context.register(
    context.stream(content, {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 500, 700],
      Resources: { Font: { F: helvetica }, XObject, ExtGState },
      ...entries,
    } as Parameters<PDFContext["stream"]>[1]),
  );
}

/** The operators that show `lines` in Helvetica 11, 14 points apart. */
export const rawLines = (
  lines: readonly string[],
  { x = 60, y = 620, gap = 14, before = "" } = {},
) =>
  `q ${before} BT /F 11 Tf ${lines
    .map((line, i) => {
      const show = line.startsWith("[") ? `${line} TJ` : `(${line}) Tj`;
      return `1 0 0 1 ${x} ${y - gap * i} Tm ${show}`;
    })
    .join(" ")} ET Q\n`;

/**
 * An edit of the paragraph that starts with `start`, as the editor makes it:
 * found on the page, laid out, and turned into an object to export.
 */
export async function retypeEdit(
  bytes: Uint8Array,
  start: string,
  change: (text: string) => string,
  page = 0,
): Promise<{ edit: TextEditObject; p: Paragraph; set: SetParagraph }> {
  const found = (await paragraphsOf(bytes))[page]!;
  const p = found.paragraphs.find((q) => q.text.startsWith(start));
  if (!p) throw new Error(`no paragraph starts with "${start}"`);
  const text = change(p.text);
  const scratch = await PDFDocument.create();
  const set = await setParagraph(scratch, p, text, embedDrawingFont);
  const frame = (await readExportFrames(bytes.slice()))[page]!;
  return {
    edit: textEditFromParagraph("p1", page, p, text, set.layout, frame, {
      kind: set.font === "own" ? "own" : "substituted",
      label: set.font,
    }),
    p,
    set,
  };
}

/** Edits of single lines, each named by how it starts, as the editor makes them. */
export async function lineEdits(
  bytes: Uint8Array,
  changes: readonly (readonly [string, (text: string) => string])[],
): Promise<TextEditObject[]> {
  const [runs, frames, styles] = await Promise.all([
    runsOf(bytes),
    readExportFrames(bytes.slice()),
    openRunStyles(bytes.slice()),
  ]);
  const placed = placeRuns(0, runs[0]!, frames[0]!);
  return changes.map(([start, change], i) => {
    const run = placed.find((r) => r.str.startsWith(start));
    if (!run) throw new Error(`no line starts with "${start}"`);
    const text = change(run.str);
    if (text === run.str) throw new Error(`"${start}" was not changed`);
    return textEditFromRun(`l${i}`, run, styles.style(0, run), text);
  });
}
