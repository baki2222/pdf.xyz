/**
 * The names of a PDF as text, and back. A name may hold any byte as `#xx`,
 * the digits in either case, and `#23` is the # itself.
 */
import type { PDFName } from "pdf-lib";
import type { PdfLibModule } from "./pdf-lib";

/** What a name says, from how it is written after its `/`. */
export const nameText = (written: string): string =>
  written.replace(/#([\dA-Fa-f]{2})/g, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  );

/**
 * The name that says exactly `text`. `PDFName.of` takes a name as it is
 * WRITTEN, so given the text `C#dd` it answers the name of two bytes. Use this
 * one for text that is read already: `decodeText()`, an operand of our content
 * reader, a key somebody typed.
 */
export const nameOf = (
  lib: Pick<PdfLibModule, "PDFName">,
  text: string,
): PDFName => lib.PDFName.of(text.replaceAll("#", "#23"));
