import type { PDFDocument, PDFRef } from "pdf-lib";
import {
  carryInfoAndLang,
  carryOutlines,
  namedDestinations,
  type DestinationMapper,
} from "./document-structure";
import type { Box } from "./page-frame";
import type { PdfLibModule } from "./pdf-lib";

/**
 * What Multiple Pages per Sheet carries from the source to the sheets (audit
 * n-up-pdf#5, 2026-12-06): the title, author, subject, keywords and `/Lang`,
 * and the bookmarks, each re-pointed at the SHEET its page landed on. Source
 * page `i` is on sheet `floor(i / perSheet)`, in cell `i % perSheet`; the
 * bookmark opens that cell's top-left corner (`/XYZ`, zoom unchanged), so the
 * chosen Order and right to left are honoured because the cells already are.
 *
 * Loaded at run time by `nUpPdf`, beside the field-tree repair: the
 * bookmark code lives in the page assembler's module, which the editor's
 * own chunk does not otherwise pull in. Nothing is copied from the source:
 * titles and views are rebuilt by `carryOutlines`, as every page tool does.
 */
export function carryNUpStructure(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
  sheetRefs: PDFRef[],
  cells: Box[],
  perSheet: number,
): void {
  const { PDFRef: Ref, PDFNumber, PDFName, PDFNull } = lib;
  carryInfoAndLang(lib, src, out);
  const indexOf = new Map(src.getPages().map((page, i) => [page.ref, i]));
  const map: DestinationMapper = (dest) => {
    if (!dest || dest.size() === 0) return { kind: "unknown" };
    const target = src.context.lookup(dest.get(0));
    // pdfjs, and so many viewers, also take a 0-based page NUMBER here.
    const index =
      target instanceof PDFNumber
        ? target.asNumber()
        : dest.get(0) instanceof Ref
          ? indexOf.get(dest.get(0) as PDFRef)
          : undefined;
    if (
      index === undefined ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= indexOf.size
    ) {
      return { kind: "unknown" };
    }
    const sheet = sheetRefs[Math.floor(index / perSheet)];
    const cell = cells[index % perSheet];
    if (!sheet || !cell) return { kind: "unknown" };
    return {
      kind: "kept",
      array: out.context.obj([
        sheet,
        PDFName.of("XYZ"),
        PDFNumber.of(cell.x),
        PDFNumber.of(cell.y + cell.height),
        PDFNull,
      ]),
    };
  };
  carryOutlines(lib, out, [{ src, resolve: namedDestinations(lib, src), map }]);
}
