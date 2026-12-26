/**
 * A `writeDocx` seam for PDF to Word tests (2026-12-26): the real writer,
 * handed the document without the place of anything in it
 * (`docx-placement.ts`). Its size is what the first step of the size fallback
 * leaves, and its layout is what PDF to Word delivered until that day.
 */
import type {
  DocxBlock,
  DocxDocument,
} from "@/lib/workers/pdf-office-export/docx-layout";
import { docxPackage } from "@/lib/workers/pdf-office-export/docx-package";
import { writeWithoutTypefaces } from "./docx-without-typefaces";

/** `doc` on ordinary margins, its paragraphs plain; the words as they were. */
export function withoutPlacement(doc: DocxDocument): DocxDocument {
  const { margins, ...page } = doc.page;
  void margins;
  return {
    ...doc,
    page,
    pages: doc.pages.map((blocks) =>
      blocks.flatMap((block): DocxBlock[] => {
        if (block.kind === "space") return [];
        if (block.kind === "table") {
          const { indent, ...table } = block;
          void indent;
          return [table];
        }
        const { placement, ...rest } = block;
        void placement;
        return [rest];
      }),
    ),
  };
}

/** Both of the size fallback's first two steps: no place, and no typeface. */
export const writeWithoutPlacementOrTypefaces = (doc: DocxDocument) =>
  writeWithoutTypefaces(withoutPlacement(doc));

/** The real writer over {@link withoutPlacement}. */
export const writeWithoutPlacement = (doc: DocxDocument) =>
  docxPackage(withoutPlacement(doc));
