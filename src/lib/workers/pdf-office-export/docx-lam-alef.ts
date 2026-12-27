/**
 * Lam and alef in PDF to Word, by the shapes the page draws (2026-12-28).
 *
 * The two letters are drawn as one shape, whose letters poppler gives in the
 * order they are read, inside a word it gives from left to right. From that
 * word alone the reader can only guess whether a pair is such a shape
 * (`../pdf-text/lam-alef`), so "للاتصال" could come as "لالتصال". The page
 * reader has each shape with its letters, and PDF to Word asks it anyway for
 * the page's pictures and typefaces.
 *
 * A word is read again only where the shapes at its place, from left to right,
 * say the letters that poppler has for it.
 */
import type { FlowPiece, PdfFlowText } from "../pdf-text/flow";
import { mapBox } from "./media-frame";
import type { PdfPageScan, ScannedPage } from "./page-scan";

const PAIR = /ل[اأإآ]/;
const ONE_SHAPE = /^ل[اأإآ]$/;

/** One shape of a line: its middle, and the letters it says. */
export type LineShape = [x: number, y: number, text: string];

/** Is `unicode`, all that one shape says, a lam and its alef as they are read? */
export const isLamAlef = (unicode: string): boolean =>
  ONE_SHAPE.test(unicode.normalize("NFKC"));

/** The letters of a word, where they are one run of Arabic without signs. */
const WORD = /[\u0621-\u064a\u066e-\u06d3]+/g;
const onlyWordIn = (text: string) => {
  const found = [...text.matchAll(WORD)];
  return found.length === 1 ? found[0]! : null;
};
const sorted = (text: string) => [...text].sort().join("");

/** What the word is by its shapes, given from left to right. */
function readByShapes({ text, drawn }: FlowPiece, shapes: string[]): string {
  const own = onlyWordIn(text);
  const seen = onlyWordIn(drawn!.text);
  if (!own || !seen) return text;
  // A full stop beside the word is in its box too.
  const letters = shapes.filter((shape) => onlyWordIn(shape));
  if (letters.join("") !== seen[0]) return text;
  const read = letters.reverse().join("");
  if (sorted(read) !== sorted(own[0])) return text;
  const { index } = own;
  return text.slice(0, index) + read + text.slice(index + own[0].length);
}

/** The shapes of a page's lines with a lam-alef, by height, as poppler has it. */
const ROW = 20;
function shapesOf({ items, mediaFrame }: ScannedPage) {
  const rows = new Map<number, LineShape[]>();
  for (const item of items)
    for (const [x, y, text] of (item.kind === "text" && item.shapes) || []) {
      const [px, py] = mapBox(mediaFrame, [x, y, x, y]);
      const row = rows.get(Math.floor(py / ROW));
      if (row) row.push([px, py, text]);
      else rows.set(Math.floor(py / ROW), [[px, py, text]]);
    }
  for (const row of rows.values()) row.sort((a, b) => a[0] - b[0]);
  return rows;
}

/** `flow` with those words as the page's shapes have them; itself where none is. */
export function withLamAlefs(
  flow: PdfFlowText,
  scan: PdfPageScan,
): PdfFlowText {
  const scanned = new Map(
    scan.pages.flatMap((page) => {
      const rows = shapesOf(page);
      return rows.size > 0 ? [[page.pageNumber, rows] as const] : [];
    }),
  );
  if (scanned.size === 0) return flow;
  return {
    ...flow,
    pages: flow.pages.map((page) => {
      const rows = scanned.get(page.pageNumber);
      if (!rows || !page.pieces) return page;
      const pieces = page.pieces.map((cells) =>
        cells.map((cell) =>
          cell.map((piece) => {
            if (!piece.drawn?.fromRight || !PAIR.test(piece.drawn.text))
              return piece;
            const [x0, y0, x1, y1] = piece.drawn.box;
            const own: LineShape[] = [];
            for (let r = Math.floor(y0 / ROW); r <= Math.floor(y1 / ROW); r++)
              for (const shape of rows.get(r) ?? []) {
                const [x, y] = shape;
                if (x > x0 && x < x1 && y > y0 && y < y1) own.push(shape);
              }
            own.sort((a, b) => a[0] - b[0]);
            const text = readByShapes(
              piece,
              own.map(([, , said]) => said.normalize("NFKC")),
            );
            return text === piece.text ? piece : { ...piece, text };
          }),
        ),
      );
      return {
        ...page,
        pieces,
        paragraphs: page.paragraphs.map((cells, i) =>
          cells.map(
            (cell, c) => pieces[i]?.[c]?.map((p) => p.text).join("") ?? cell,
          ),
        ),
      };
    }),
  };
}
