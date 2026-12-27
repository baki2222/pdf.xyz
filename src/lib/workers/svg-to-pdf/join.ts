/**
 * The printed drawings as one PDF, each page cut to its exact size, through
 * the ONE page copier (`@/lib/pdf/page-copy`). It reads the PDFs Chromium
 * made, so the daemon runs it in a process of its own (`../isolate/deps`).
 */
import type { DrawingLayout } from "./layout";

export interface JoinDrawings {
  /** The PDF's title, or null for several drawings. */
  title: string | null;
  /** `zoom`: the printed sheet is this many times larger. */
  pages: (DrawingLayout["page"] & { zoom: number })[];
  /** The drawings, from 0, the browser saw no ink on: looked at again here. */
  doubtful: number[];
}

/** What a page holds, read from its own commands. */
export type PageInk = "colour" | "picture" | "white" | "nothing";

export interface JoinedDrawings {
  bytes: Uint8Array;
  pages: number;
  /** For each of `doubtful`, in order. */
  ink: PageInk[];
}

type PdfLib = typeof import("pdf-lib");
type PdfDocument = import("pdf-lib").PDFDocument;
type PdfPage = import("pdf-lib").PDFPage;

const FILLS = new Set(["f", "F", "f*", "Tj", "TJ", "'", '"']);
const STROKES = new Set(["S", "s"]);
const BOTH = new Set(["B", "B*", "b", "b*"]);
const COLOURS: Readonly<Record<string, readonly ["fill" | "stroke", number]>> =
  {
    g: ["fill", 1],
    rg: ["fill", 3],
    G: ["stroke", 1],
    RG: ["stroke", 3],
  };

/**
 * A line thinner than the browser's finest shade leaves no point on its canvas
 * and is still a line in the PDF, which readers draw at least one dot wide. So
 * a drawing counts as empty only when its page paints nothing either, and as
 * white only when no line, area or letter on it has another colour. What is in
 * a picture is not looked at.
 */
export function pageInk(lib: PdfLib, doc: PdfDocument): PageInk {
  const { PDFName, PDFRawStream, decodePDFRawStream } = lib;
  let painted = false;
  let picture = false;
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) continue;
    const { dict } = object;
    const subtype = dict.get(PDFName.of("Subtype"));
    if (subtype === PDFName.of("Image")) {
      picture = true;
      continue;
    }
    // Commands only: a page's own, or a form's. Not a font, a function or XMP.
    if (
      subtype === PDFName.of("Form")
        ? false
        : dict.has(PDFName.of("Type")) ||
          subtype !== undefined ||
          dict.has(PDFName.of("FunctionType")) ||
          dict.has(PDFName.of("Length1"))
    )
      continue;
    const words = Buffer.from(decodePDFRawStream(object).decode())
      .toString("latin1")
      .split(/\s/)
      .filter(Boolean);
    let now = { fill: true, stroke: true };
    const kept: (typeof now)[] = [];
    for (const [i, word] of words.entries()) {
      const colour = COLOURS[word];
      if (word === "q") kept.push({ ...now });
      else if (word === "Q") now = kept.pop() ?? now;
      else if (colour) {
        const [which, parts] = colour;
        now[which] = words
          .slice(Math.max(0, i - parts), i)
          .some((v) => Number(v) < 0.98);
      } else if (word === "sh") return "colour";
      else if (FILLS.has(word) || BOTH.has(word) || STROKES.has(word)) {
        painted = true;
        if (
          (now.fill && !STROKES.has(word)) ||
          (now.stroke && !FILLS.has(word))
        )
          return "colour";
      }
    }
  }
  return picture ? "picture" : painted ? "white" : "nothing";
}

/**
 * A page printed larger, brought back to its size. Its patterns and gradients
 * are placed from the page and not from the scale of its commands, so each
 * gets a copy with a matrix of its own. One inside a form follows the form.
 */
function bringBack(lib: PdfLib, page: PdfPage, by: number) {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream } = lib;
  page.scale(by, by);
  const patterns = page.node
    .Resources()
    ?.lookupMaybe(PDFName.of("Pattern"), PDFDict);
  if (!patterns) return;
  const { context } = page.doc;
  for (const [name] of patterns.entries()) {
    const pattern = patterns.lookup(name);
    const old = pattern instanceof PDFRawStream ? pattern.dict : pattern;
    if (!(old instanceof PDFDict)) continue;
    const dict = old.clone(context);
    const matrix = old
      .lookupMaybe(PDFName.of("Matrix"), PDFArray)
      ?.asArray()
      .map((n) => context.lookup(n, PDFNumber).asNumber());
    dict.set(
      PDFName.of("Matrix"),
      context.obj((matrix ?? [1, 0, 0, 1, 0, 0]).map((n) => n * by)),
    );
    patterns.set(
      name,
      context.register(
        pattern instanceof PDFRawStream
          ? PDFRawStream.of(dict, pattern.contents)
          : dict,
      ),
    );
  }
}

export async function joinDrawings(
  { title, pages, doubtful }: JoinDrawings,
  parts: Uint8Array[],
): Promise<JoinedDrawings> {
  const lib = await import("pdf-lib");
  const { assemblePages } = await import("@/lib/pdf/page-copy");
  const docs = await Promise.all(
    parts.map((bytes) => lib.PDFDocument.load(bytes)),
  );
  docs.forEach((doc, i) => {
    const size = pages[i];
    if (doc.getPageCount() !== 1 || !size)
      throw new Error(
        `drawing ${i + 1} was printed on ${doc.getPageCount()} pages`,
      );
    const page = doc.getPage(0);
    if (size.zoom !== 1) bringBack(lib, page, 1 / size.zoom);
    const sheet = page.getMediaBox();
    const box = [
      sheet.x,
      sheet.y + sheet.height - size.height,
      size.width,
      size.height,
    ] as const;
    page.setMediaBox(...box);
    page.setCropBox(...box);
    page.setBleedBox(...box);
    page.setTrimBox(...box);
    page.setArtBox(...box);
  });
  const ink = doubtful.map((i) => pageInk(lib, docs[i]!));
  const { out, pages: joined } = await assemblePages(
    lib,
    docs.map((doc) => ({ doc, indices: [0] })),
    { documentState: "merge" },
  );
  if (title) out.setTitle(title);
  out.setProducer("pdf.xyz SVG to PDF (Chromium)");
  return {
    bytes: await out.save({ useObjectStreams: false }),
    pages: joined.length,
    ink,
  };
}
