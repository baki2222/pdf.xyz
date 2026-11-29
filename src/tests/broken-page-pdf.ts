/**
 * A PDF with ONE page pdf.js cannot open, among pages it can (audit wave 2,
 * pdf-to-text#3). pdf.js forgives almost any damage inside a page — a bad
 * content stream, a missing resource, a garbled filter all read as an empty
 * page — so the break is in the page TREE: the second kid of the first
 * /Pages node is a number, not a page. The tree is split in two /Pages nodes
 * so pdf.js's last-page check (which reads page N) still passes and the
 * document keeps every page count; `getPage(2)` throws "Page dictionary kid
 * reference points to wrong type of object", and pages 1, 3 and 4 read.
 * Saved without object streams, as damaged fixtures here are (see the
 * damaged-pdf-fixtures note).
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";

/** The words drawn on page `n` of {@link brokenPagePdf}. */
export const brokenFixtureWords = (n: number) => `page ${n} words`;

/** Four pages; page 2 cannot be opened. */
export async function brokenPagePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  // Through the chooser, as every module that draws text must
  // (text-drawing-call-sites.test.ts); the words are Western, so Helvetica.
  const font = await embedDrawingFont(
    doc,
    [1, 2, 3, 4].map(brokenFixtureWords),
    "sans",
  );
  for (let i = 1; i <= 4; i += 1) {
    doc
      .addPage([300, 300])
      .drawText(brokenFixtureWords(i), { x: 20, y: 200, size: 12, font });
  }
  const rootRef = doc.catalog.get(PDFName.of("Pages"))!;
  const root = doc.catalog.lookup(PDFName.of("Pages"), PDFDict);
  const refs = root.lookup(PDFName.of("Kids"), PDFArray).asArray();
  const first = doc.context.register(
    doc.context.obj({
      Type: "Pages",
      Parent: rootRef,
      Kids: [refs[0]!, doc.context.register(PDFNumber.of(7))],
      Count: 2,
    }),
  );
  const second = doc.context.register(
    doc.context.obj({
      Type: "Pages",
      Parent: rootRef,
      Kids: [refs[2]!, refs[3]!],
      Count: 2,
    }),
  );
  doc.context.lookup(refs[0]!, PDFDict).set(PDFName.of("Parent"), first);
  doc.context.lookup(refs[2]!, PDFDict).set(PDFName.of("Parent"), second);
  doc.context.lookup(refs[3]!, PDFDict).set(PDFName.of("Parent"), second);
  root.set(PDFName.of("Kids"), doc.context.obj([first, second]));
  return doc.save({ useObjectStreams: false });
}
