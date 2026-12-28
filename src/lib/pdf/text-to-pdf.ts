import type { PDFDocument, rgb as RgbFn } from "pdf-lib";
import { loadPdfLib } from "./pdf-lib";
import { outputName } from "./files";
import { PdfEngineError } from "./engine";
import { embedDrawingFont } from "./unicode-font";
import { allWinAnsi } from "./winansi";
import {
  DEFAULT_TEXT_PAGE_OPTIONS,
  TEXT_TAB_STOP,
  textPageGeometry,
  type TextPageGeometry,
  type TextPageOptions,
} from "./text-page-options";
import { stripControls } from "@/lib/text/decode-text-file";
import { MAX_TEXT_PAGES, TOO_MANY_TEXT_PAGES } from "./text-page-ceiling";
import { loadRunFaces } from "./load-run-faces";
import {
  drawTextIn,
  wrapTextLine,
  type MeasuringFont,
  type TextFont,
} from "./text-wrap";

const PRODUCER = "pdf.xyz";
// The page the tool page states, from one table (./text-page-options): the
// engine's default is the US Letter, 11 pt page it drew before it had options.
const DEFAULT_GEOMETRY = textPageGeometry(DEFAULT_TEXT_PAGE_OPTIONS);
// The cap the tool page advertises, so the gate and the promise are one value.
import {
  MAX_SOURCE_BYTES as MAX_TEXT_BYTES,
  MAX_SOURCE_MB,
} from "@/lib/tools/limits";

export interface TextToPdfOptions extends Partial<TextPageOptions> {
  title?: string;
  /**
   * Draw each section's heading at the top of its pages (default true). Off,
   * the heading is not drawn and is left out of the fonts' corpus — a Chinese
   * heading nobody sees must not move an English body off Courier — while
   * the PDF's Title property still carries it (audit text-to-pdf#6).
   */
  showTitle?: boolean;
  /** Told what the PDF could not show as typed, for the result to say. */
  onNote?: (sentence: string) => void;
}

export interface TextLayoutPage {
  lines: string[];
}

export interface TextLayout {
  pages: TextLayoutPage[];
  lineCount: number;
}

/** Keep user text readable and avoid accidentally rendering huge files in-browser. */
export function validatePlainTextInput(text: string): void {
  if (text.trim().length === 0) {
    throw new PdfEngineError("Add some text or choose a non-empty .txt file.");
  }
  const bytes = new TextEncoder().encode(text).byteLength;
  if (bytes > MAX_TEXT_BYTES) {
    throw new PdfEngineError(
      `This text file is too large for in-browser conversion (max ${MAX_SOURCE_MB} MB).`,
    );
  }
}

export { wrapTextLine };

export function textPdfOutputName(sourceName: string): string {
  return outputName(sourceName || "text", "pdf", "pdf");
}

const TAB = String.fromCharCode(9);

/**
 * Each tab moved to the next tab stop, every {@link TEXT_TAB_STOP} characters
 * counted from the start of its line, as a terminal or a text editor draws
 * it, so tab-separated columns line up (audit wave 2, text-to-pdf#7). A tab
 * that sits on a stop moves a whole stop. Until then every tab became four
 * spaces wherever it stood, and a TSV's columns drifted row by row.
 */
export function expandTabs(text: string, stop: number = TEXT_TAB_STOP): string {
  if (!text.includes(TAB)) return text;
  return text
    .split("\n")
    .map((line) => {
      let out = "";
      // Columns are characters (code points), not UTF-16 units: an astral
      // character before a tab is one column (review 2026-11-28).
      let column = 0;
      for (const ch of line) {
        if (ch === TAB) {
          const n = stop - (column % stop);
          out += " ".repeat(n);
          column += n;
        } else {
          out += ch;
          column += 1;
        }
      }
      return out;
    })
    .join("\n");
}

function normalizeInput(text: string): string {
  return expandTabs(text.replace(/\r\n?/g, "\n"));
}

/** U+000C, built from its code: the page break of RFCs and man pages. */
const FORM_FEED = String.fromCharCode(0x0c);

/**
 * Text that can be drawn, and how many control characters were dropped to get
 * it. Form feeds are kept: {@link layoutPlainText} starts a new page at each.
 */
export function printablePlainText(text: string): {
  text: string;
  removed: number;
} {
  return stripControls(text, { keepFormFeeds: true });
}

/**
 * Lines wrapped to the column and cut into pages. A form feed ends the page it
 * is on, as a printer would; one after the last text adds no empty page.
 * Throws {@link TOO_MANY_TEXT_PAGES} at the first page over
 * {@link MAX_TEXT_PAGES}, so the work stops there (hostile matrix CI-11).
 * Measured at `geometry`'s text size, and cut at its lines per page.
 */
export function layoutPlainText(
  text: string,
  font: MeasuringFont,
  geometry: Pick<
    TextPageGeometry,
    "maxWidth" | "linesPerPage" | "fontSize"
  > = DEFAULT_GEOMETRY,
): TextLayout {
  const { maxWidth, linesPerPage, fontSize } = geometry;
  const sections = normalizeInput(text).split(FORM_FEED);
  while (sections.length > 1 && !sections.at(-1)!.trim()) sections.pop();
  const pages: TextLayoutPage[] = [];
  let lineCount = 0;
  for (const section of sections) {
    const lines = section
      .split("\n")
      .flatMap((line) => wrapTextLine(line, font, maxWidth, fontSize));
    lineCount += lines.length;
    for (let i = 0; i < lines.length; i += linesPerPage) {
      if (pages.length === MAX_TEXT_PAGES)
        throw new PdfEngineError(TOO_MANY_TEXT_PAGES);
      pages.push({ lines: lines.slice(i, i + linesPerPage) });
    }
  }
  return {
    pages: pages.length ? pages : [{ lines: [""] }],
    lineCount,
  };
}

/** The page choices in `options`, without the keys left unset. */
function pageOf(options: TextToPdfOptions): Partial<TextPageOptions> {
  const page: Partial<TextPageOptions> = {};
  if (options.pageSize !== undefined) page.pageSize = options.pageSize;
  if (options.orientation !== undefined) page.orientation = options.orientation;
  if (options.fontSize !== undefined) page.fontSize = options.fontSize;
  if (options.margin !== undefined) page.margin = options.margin;
  return page;
}

/** Whether a text has nothing to print once control characters are gone. */
export function isBlankText(text: string): boolean {
  return (
    printablePlainText(text).text.split(FORM_FEED).join("").trim().length === 0
  );
}

/** Convert plain text into a clean, paginated, in-browser PDF. */
export async function textToPdf(
  text: string,
  options: TextToPdfOptions = {},
): Promise<Uint8Array> {
  return textSectionsToPdf([{ text, title: options.title }], options);
}

/** One file of a combined document: its text and its page heading. */
export interface TextSection {
  text: string;
  title: string;
}

/**
 * Several texts into ONE PDF, in the order given, each starting on a new page
 * and laid out exactly as {@link textToPdf} lays it out alone — its own font
 * choice, its own heading — so the page count is the sum of each file's own
 * (audit wave 2, text-to-pdf#4, `text-combine.test.ts`). The footer counts
 * the whole document. An empty section is refused, as one text alone is;
 * the combine panel names the file first (`isBlankText`).
 */
export async function textsToPdf(
  sections: readonly TextSection[],
  options: TextToPdfOptions = {},
): Promise<Uint8Array> {
  return textSectionsToPdf(sections, {
    ...options,
    title: options.title ?? "Combined text",
  });
}

async function textSectionsToPdf(
  sections: readonly { text: string; title?: string }[],
  options: TextToPdfOptions,
): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await loadPdfLib();
  const doc = await PDFDocument.create();
  const g = textPageGeometry({
    ...DEFAULT_TEXT_PAGE_OPTIONS,
    ...pageOf(options),
  });
  const laid: {
    title: string;
    font: TextFont;
    bold: TextFont | null;
    layout: TextLayout;
  }[] = [];
  let pageTotal = 0;
  const showTitle = options.showTitle ?? true;
  // What a box stands for, over every section: it stands there once a page
  // for a heading, and is counted once.
  const undrawn = new Map<string, number>();
  let runFaces: typeof import("./run-faces") | null = null;
  for (const section of sections) {
    // Pasted and typed text is cleaned here, not only a loaded file: an ESC
    // colour code or a bell reached the font check, which refused the
    // document naming an invisible character (audit #34). Text that was
    // nothing but control characters is empty, and refused as empty.
    const text = printablePlainText(section.text).text;
    validatePlainTextInput(text.split(FORM_FEED).join(""));
    const title = (section.title ?? "Text document").trim() || "Text document";
    // The body font also draws the "1 / 3" footer, so its corpus is the document
    // text plus the title; the title font's corpus is the title alone. Western
    // input takes the same Courier/Helvetica-Bold pair this tool has always used
    // and downloads nothing. A Bengali or Chinese .txt gets a real face instead
    // of the refusal it used to get, and the layout below measures with THAT
    // font — wrapping non-Latin text against Courier's metrics would have put
    // every line break in the wrong place.
    //
    // Since 2026-12-28 a character no face has leaves a box instead of
    // stopping the file, and a text no single face draws is drawn in several.
    const body = [text.split(FORM_FEED).join(" ")];
    if (showTitle) body.push(title);
    let font: TextFont;
    // No heading drawn, no heading font: nothing embedded for it.
    let bold: TextFont | null = null;
    if (allWinAnsi(body)) {
      font = await embedDrawingFont(doc, body, "mono");
      if (showTitle) bold = await embedDrawingFont(doc, [title], "sans-bold");
    } else {
      runFaces ??= await loadRunFaces();
      const [mono, heading] = await runFaces.embedRunFonts(
        doc,
        [
          { face: "mono", texts: body },
          // The body's texts hold the heading too, and count it.
          { face: "sans-bold", texts: showTitle ? [title] : [], count: false },
        ],
        undrawn,
      );
      font = mono!;
      if (showTitle) bold = heading!;
    }
    const layout = layoutPlainText(text, font, g);
    pageTotal += layout.pages.length;
    // One document, one ceiling: joined files cannot pass it together.
    if (pageTotal > MAX_TEXT_PAGES)
      throw new PdfEngineError(TOO_MANY_TEXT_PAGES);
    laid.push({ title, font, bold, layout });
  }

  const note = runFaces?.undrawnNote(undrawn);
  if (note) options.onNote?.(note);

  // A single text keeps its own name as the Title, as it always has.
  const docTitle =
    sections.length === 1
      ? laid[0]!.title
      : (options.title ?? "Text document").trim() || "Text document";
  doc.setTitle(docTitle);
  doc.setProducer(PRODUCER);
  doc.setCreator(PRODUCER);

  let pageNumber = 0;
  for (const { title, font, bold, layout } of laid) {
    for (const pageLayout of layout.pages) {
      pageNumber += 1;
      drawTextPage(doc, g, rgb, {
        title,
        font,
        bold,
        lines: pageLayout.lines,
        counter: `${pageNumber} / ${pageTotal}`,
      });
    }
  }

  return doc.save();
}

/** One page: the heading, the page counter and the body lines. */
function drawTextPage(
  doc: PDFDocument,
  g: TextPageGeometry,
  rgb: typeof RgbFn,
  {
    title,
    font,
    bold,
    lines,
    counter,
  }: {
    title: string;
    font: TextFont;
    bold: TextFont | null;
    lines: readonly string[];
    counter: string;
  },
): void {
  {
    const page = doc.addPage([g.width, g.height]);
    if (bold)
      drawTextIn(page, title, {
        x: g.margin,
        // 34 pt from the top on the Normal and Wide margins, as it always was;
        // closer to the edge on Narrow so it stays clear of the first line.
        y: g.height - Math.min(34, g.margin - 16),
        size: 9,
        font: bold,
        color: rgb(0.35, 0.38, 0.45),
        maxWidth: g.maxWidth,
      });
    drawTextIn(page, counter, {
      x: g.width - g.margin - 32,
      y: Math.min(28, g.margin - 14),
      size: 8,
      font,
      color: rgb(0.45, 0.48, 0.55),
    });

    let y = g.height - g.margin;
    for (const line of lines) {
      drawTextIn(page, line || " ", {
        x: g.margin,
        y,
        size: g.fontSize,
        font,
        color: rgb(0.08, 0.1, 0.16),
      });
      y -= g.lineHeight;
    }
  }
}
