import type { PDFDocument, PDFFont } from "pdf-lib";
import type { StandardFace } from "./font-packs";
import type { StampFontFamily } from "./stamp";
import { embedDrawingFont } from "./unicode-font";

/**
 * The italic faces of the stamp families (audit page-numbers#7, 2026-12-23):
 * Helvetica-Oblique, Times-Italic and Courier-Oblique and their bold cuts,
 * all built into the PDF format, so nothing is downloaded and nothing is
 * embedded. No shipped Unicode face has an italic, so a label those three
 * cannot draw comes back upright, and the preview says so.
 *
 * Its own module, fetched by `embedPageNumberFont` when Italic is ticked:
 * `stamp.ts` is in the first load of every stamping tool's page.
 */
const ITALIC_FACES: Record<
  StampFontFamily,
  Record<"regular" | "bold", StandardFace>
> = {
  helvetica: { regular: "sans-oblique", bold: "sans-bold-oblique" },
  times: { regular: "serif-italic", bold: "serif-bold-italic" },
  courier: { regular: "mono-oblique", bold: "mono-bold-oblique" },
};

/** `embedStampFont`, in the family's italic. */
export function embedItalicStampFont(
  doc: PDFDocument,
  texts: readonly string[],
  weight: "regular" | "bold" = "regular",
  family: StampFontFamily = "helvetica",
): Promise<PDFFont> {
  return embedDrawingFont(doc, texts, ITALIC_FACES[family][weight]);
}
