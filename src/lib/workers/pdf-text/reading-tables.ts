/**
 * Arabic, Hebrew, Persian and Urdu pages for the two tools that read a page's
 * TABLES: Extract Tables and PDF to Excel (2026-12-27).
 *
 * Both number their columns from the left. So a page that reads from the right
 * is given to them turned, as PDF to Word gets it (`./reading-side`): the
 * letters in reading order, and the first column, which is the rightmost, at
 * the left. What they make of it says on which side it starts.
 *
 * Extract Tables takes the words with their boxes ({@link turnedItems}). PDF to
 * Excel takes lines of text runs (`../pdf-office-export/layout-grid`), which it
 * reads from `-layout` text for every other page; {@link sheetLines} makes
 * them of the words themselves. That text has the columns from the left and
 * signs of direction inside the words, which made every number text.
 *
 * A page is in the answer only if it is turned: all others are read as before.
 */
import {
  type Phrase,
  phrasesOfRows,
  type PositionedTextItem,
} from "../table-extract/detect";
import type { FlowLine, FlowPage, FlowWord, PdfFlowLayout } from "./parse";
import { withoutHiddenMarks } from "./reading-letters";
import { heightOf } from "./reading-lines";
import { drawsByUnicode } from "./reading-numbers";
import { isSideways, mirroredPage, readingPage } from "./reading-side";

import { markedText } from "./sheet-marks";

export interface TurnedPage {
  page: FlowPage;
  /** Its first column is the rightmost. */
  rightToLeft: boolean;
}

const HAS_LETTER = /\p{L}/u;
const hasLetter = ({ blocks }: FlowPage) =>
  blocks.some(({ lines }) =>
    lines.some(({ words }) => words.some((w) => HAS_LETTER.test(w.text))),
  );

/**
 * The pages that are turned, by number, one at a time. A page of figures
 * alone, such as the last one of a long table, has no side of its own: it
 * takes that of the page before it.
 */
export function* turnedPages(
  layout: PdfFlowLayout,
): Generator<void, Map<number, TurnedPage>> {
  const turned = new Map<number, TurnedPage>();
  let fromRight = false;
  const program = { byUnicode: drawsByUnicode(layout.producer) };
  for (const page of layout.pages) {
    const read = readingPage(page, undefined, undefined, program);
    if (hasLetter(page)) fromRight = read.mirror !== null;
    if (read.page !== page && (read.mirror !== null || !fromRight))
      turned.set(page.pageNumber, {
        page: read.page,
        rightToLeft: read.mirror !== null,
      });
    else if (!hasLetter(page) && fromRight && page.blocks.length > 0)
      turned.set(page.pageNumber, {
        page: mirroredPage(read.page),
        rightToLeft: true,
      });
    yield;
  }
  return turned;
}

/** `words` as the table finder takes them: y grows upward from `pageHeight`. */
const itemsOf = (words: readonly FlowWord[], pageHeight = 0) =>
  words.flatMap((word): PositionedTextItem[] => {
    const text = withoutHiddenMarks(word.text);
    return text.trim() === ""
      ? []
      : [
          {
            text,
            x: word.xMin,
            y: pageHeight - word.yMax,
            width: Math.max(0, word.xMax - word.xMin),
            height: Math.max(0, word.yMax - word.yMin),
          },
        ];
  });

/** And with how each is drawn, for {@link markedText}. */
const drawnItems = (words: readonly FlowWord[]) =>
  words.flatMap((word) =>
    itemsOf([word]).map((item) =>
      word.drawn?.fromRight
        ? {
            ...item,
            drawn: word.drawn.text,
            ...(word.drawn.leads ? { leads: true as const } : {}),
          }
        : item,
    ),
  );

/** The words of a turned page as Extract Tables takes them. */
export const turnedItems = ({ blocks }: FlowPage, pageHeight: number) =>
  itemsOf(
    blocks.flatMap(({ lines }) => lines.flatMap(({ words }) => words)),
    pageHeight,
  );

/** A run of text on a line, and from where to where, in whole steps. */
export interface SheetRun {
  text: string;
  start: number;
  end: number;
}

/** So many steps to a point: two columns are kept apart by one. */
const STEPS = 2;
/** Two lines stand on one row when their middles are this near, in heights. */
const ROW = 0.5;
/** A line's height in letters' own size: poppler's box is that much higher. */
const LINE_EMS = 1.3;
/** From this many letter sizes on, `-layout` leaves a line empty between. */
const EMPTY_LINE_EMS = 2;
const middle = (line: FlowLine) => (line.yMin + line.yMax) / 2;

/** The lines that stand on one printed row, top to bottom. */
function rowsOf(page: FlowPage): FlowLine[][] {
  const rows: FlowLine[][] = [];
  const upright = page.blocks.flatMap((b) => (isSideways(b) ? [] : b.lines));
  for (const line of upright.sort((a, b) => middle(a) - middle(b))) {
    const first = rows.at(-1)?.[0];
    if (
      first &&
      middle(line) - middle(first) <=
        ROW * Math.min(heightOf(line), heightOf(first))
    )
      rows.at(-1)!.push(line);
    else rows.push([line]);
  }
  return rows;
}

const runOf = ({ text, x0, x1, from }: Phrase): SheetRun => {
  const start = Math.round(x0 * STEPS);
  return {
    text: from ? markedText(from) : text,
    start,
    end: Math.max(start + 1, Math.round(x1 * STEPS)),
  };
};

/**
 * The lines of a turned page as PDF to Excel places them: one list of runs for
 * each, and an empty one where `-layout` would leave a line empty. Text
 * written up the page comes last, each piece on a line of its own.
 */
export function sheetLines(page: FlowPage): SheetRun[][] {
  const out: SheetRun[][] = [];
  const rows = rowsOf(page);
  const phrases = phrasesOfRows(
    rows.map((lines) => drawnItems(lines.flatMap((line) => line.words))),
  );
  let above: FlowLine | undefined;
  for (const [r, row] of rows.entries()) {
    const line = row[0]!;
    if (
      above &&
      middle(line) - middle(above) >=
        (EMPTY_LINE_EMS * heightOf(above)) / LINE_EMS
    )
      out.push([]);
    out.push(phrases[r]!.map(runOf));
    above = line;
  }
  for (const block of page.blocks.filter(isSideways))
    for (const { words } of block.lines) {
      const text = words.map((w) => withoutHiddenMarks(w.text)).join(" ");
      out.push([], [{ text, start: 0, end: 1 }]);
    }
  return out;
}
