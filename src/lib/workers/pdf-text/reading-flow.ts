/**
 * The flow of a document for PDF to Word, its right-to-left pages in reading
 * order (2026-12-27).
 *
 * `./reading-side` turns such a page before `./flow` makes paragraphs of it,
 * and here the paragraphs' boxes are turned back, so that whatever asks where
 * a paragraph or a word is gets the place it is drawn at. A table's own columns
 * are not: on a mirrored page they run from the right edge of the page, as
 * Word counts them in a table that starts at the right.
 *
 * Without such a page this is `flowWithTables`, to the byte.
 */
import type { FlowBox, FlowPiece, PdfFlowText, PdfFlowTextPage } from "./flow";
import { inTurns } from "../breathe";
import type { PdfFlowLayout } from "./parse";
import { drawsByUnicode } from "./reading-numbers";
import { readingPage } from "./reading-side";
import type { PageRules } from "./ruled";
import { flowWithTables, type FlowWithTables } from "./ruled-flow";

/** The pages that were turned, by number, and what each is mirrored at. */
type Turned = ReadonlyMap<number, number | null>;

/** `box` seen from the other side of the page. */
export function mirrorBox(
  [x0, y0, x1, y1]: FlowBox,
  mirror: number,
): [number, number, number, number] {
  return [mirror - x1, y0, mirror - x0, y1];
}

/** What a page draws, seen from the side its text starts at. */
export function mirrorRules(rules: PageRules, mirror: number): PageRules {
  return {
    ...rules,
    ...(rules.page ? { page: mirrorBox(rules.page, mirror) } : {}),
    lines: rules.lines.map((line) => ({
      ...line,
      box: mirrorBox(line.box, mirror),
    })),
    marks: rules.marks.map((mark) => ({
      ...mark,
      box: mirrorBox(mark.box, mirror),
      ...(mark.hole ? { hole: mirrorBox(mark.hole, mirror) } : {}),
    })),
  };
}

/** The page with every box where it is drawn, and how it was turned. */
function turnedBack(
  page: PdfFlowTextPage,
  mirror: number | null,
): PdfFlowTextPage {
  const drawnAt = (piece: FlowPiece): FlowPiece =>
    piece.drawn ? { ...piece, box: piece.drawn.box } : piece;
  return {
    ...page,
    ...(page.boxes && mirror !== null
      ? { boxes: page.boxes.map((box) => mirrorBox(box, mirror)) }
      : {}),
    ...(page.pieces
      ? { pieces: page.pieces.map((p) => p.map((c) => c.map(drawnAt))) }
      : {}),
    readFrom: { mirror },
  };
}

function withPagesBack<T extends PdfFlowText>(flow: T, turned: Turned): T {
  return {
    ...flow,
    pages: flow.pages.map((page) => {
      const mirror = turned.get(page.pageNumber);
      return mirror === undefined ? page : turnedBack(page, mirror);
    }),
  };
}

function* turnPages(
  layout: PdfFlowLayout,
): Generator<void, { layout: PdfFlowLayout; turned: Turned }> {
  const turned = new Map<number, number | null>();
  const pages = [];
  const program = { byUnicode: drawsByUnicode(layout.producer) };
  for (const page of layout.pages) {
    const read = readingPage(page, undefined, undefined, program);
    if (read.page !== page) turned.set(page.pageNumber, read.mirror);
    pages.push(read.page);
    yield;
  }
  return { layout: turned.size > 0 ? { ...layout, pages } : layout, turned };
}

/** {@link flowWithTables} with each page in the order it is read in. */
export async function flowInReadingOrder(
  drawn: PdfFlowLayout,
): Promise<FlowWithTables> {
  const { layout, turned } = await inTurns(turnPages(drawn));
  const flow = await flowWithTables(layout);
  if (turned.size === 0) return flow;
  const { readTables, ...words } = flow;
  return {
    ...withPagesBack(words, turned),
    ...(readTables
      ? {
          readTables: async (rules) => {
            const seen = new Map(
              [...rules].map(([number, own]) => {
                const mirror = turned.get(number) ?? null;
                return [
                  number,
                  mirror === null ? own : mirrorRules(own, mirror),
                ] as const;
              }),
            );
            return withPagesBack(await readTables(seen), turned);
          },
        }
      : {}),
  };
}
