/**
 * Wrapping a line of text to a column, measured with the font that draws it:
 * Text to PDF's and Markdown to PDF's one rule. Its own module (2026-11-16)
 * so Markdown to PDF, which needs only this, does not load Text to PDF's
 * page-setup tables with it — that cost markdown-to-pdf's first load about
 * 1 KB gz when the tables arrived (audit backlog #5).
 */
import type { PDFFont, PDFPage, PDFPageDrawTextOptions } from "pdf-lib";
import { breakToFit } from "./break-to-fit";

/** All that laying a line out asks of a font. */
export type MeasuringFont = Pick<PDFFont, "widthOfTextAtSize">;

/** Several faces that measure and draw as one (./run-faces). */
export interface RunFont extends MeasuringFont {
  drawRuns(page: PDFPage, text: string, options: PDFPageDrawTextOptions): void;
}

/** What Text to PDF and Markdown to PDF draw with. */
export type TextFont = PDFFont | RunFont;

/** `page.drawText`, in one face or in several. */
export function drawTextIn(
  page: PDFPage,
  text: string,
  {
    font,
    ...options
  }: Omit<PDFPageDrawTextOptions, "font"> & {
    font: TextFont;
  },
): void {
  if ("drawRuns" in font) font.drawRuns(page, text, options);
  else page.drawText(text, { ...options, font });
}

export function wrapTextLine(
  line: string,
  font: MeasuringFont,
  maxWidth: number,
  fontSize: number,
): string[] {
  if (line.length === 0) return [""];
  const measure = (text: string) => font.widthOfTextAtSize(text, fontSize);
  const words = line.split(/(\s+)/).filter((part) => part.length > 0);
  const wrapped: string[] = [];
  let current = "";

  for (const part of words) {
    const candidates = breakToFit(part, measure, maxWidth);

    for (const piece of candidates) {
      const next = current + piece;
      if (current && measure(next) > maxWidth) {
        wrapped.push(current.trimEnd());
        current = piece.trimStart();
      } else {
        current = next;
      }
    }
  }
  if (current || wrapped.length === 0) wrapped.push(current.trimEnd());
  return wrapped;
}
