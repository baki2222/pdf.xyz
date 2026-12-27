/**
 * The flow of a document whose pages draw their tables (2026-12-27).
 *
 * `./ruled` finds the grids; here a page that has one is read again. The
 * words in a grid leave poppler's blocks, and one line for each of its rows
 * takes their place, so that everything the page's reading knows of columns,
 * bands and labels sees one table where the PDF draws one, and no cell's
 * words are ever read into the text beside it. Each cell's text is then made
 * by the page's own paragraph code, as if the cell were a page.
 *
 * A page without such a grid is not read again: it is the very page the
 * words alone gave. Only PDF to Word's worker loads this module; `./flow` is
 * also part of the site's own scripts, and does not import it.
 */
import { inTurns } from "../breathe";
import {
  flowPageOf,
  flowTextSteps,
  placedPage,
  WORD_FLOW_POLICY,
  type FlowPiece,
  type PdfFlowText,
  type PdfFlowTextPage,
  type PlacedParagraph,
} from "./flow";
import type { FlowBlock, FlowLine, FlowPage, PdfFlowLayout } from "./parse";
import {
  lineWith,
  PAGE_WORK,
  ruledTables,
  type DrawnBox,
  type PageRules,
  type RuledTable,
  type WordRow,
  wordsInside,
} from "./ruled";

/** What a document's tables may cost to look at, as {@link PAGE_WORK}. */
export const DOCUMENT_WORK = 20 * PAGE_WORK;

/** A document's flow, and how to read it once more with its drawn tables. */
export interface FlowWithTables extends PdfFlowText {
  /**
   * The same words with the tables the pages draw, `rules` being what each
   * page draws, by its number ({@link ruledFlowSteps}). It holds poppler's
   * whole reading of the document: let go of it when it has been asked.
   */
  readTables?: (rules: ReadonlyMap<number, PageRules>) => Promise<PdfFlowText>;
}

/** The flow of `layout` by its words alone, able to read its tables. */
export async function flowWithTables(
  layout: PdfFlowLayout,
): Promise<FlowWithTables> {
  const flow = await inTurns(flowTextSteps(layout));
  return {
    ...flow,
    readTables: (rules) =>
      inTurns(ruledFlowSteps(layout, flow, rules, DOCUMENT_WORK)),
  };
}

/** The rows of the tables a page has by its words alone. */
function wordRows({ tables, boxes }: PdfFlowTextPage): WordRow[] {
  return (tables ?? []).flatMap((row, i) => {
    const box = boxes?.[i];
    if (!row || !box) return [];
    return [
      {
        table: row.table,
        columns: new Set(row.col).size,
        x: (box[0] + box[2]) / 2,
        y: (box[1] + box[3]) / 2,
      },
    ];
  });
}

/** One cell's text, its paragraphs apart by a line feed, and its words. */
function cellText(
  pageNumber: number,
  blocks: readonly FlowBlock[],
  left: number,
  right: number,
): { text: string; pieces: FlowPiece[] } {
  let white = Infinity;
  for (const { lines } of blocks)
    for (const l of lines)
      white = Math.min(white, l.xMin - left, right - l.xMax);
  const { paragraphs } = placedPage(
    { pageNumber, blocks: [...blocks] },
    WORD_FLOW_POLICY,
    { cellWidth: right - left - 2 * Math.max(0, white) },
  );
  let text = "";
  const pieces: FlowPiece[] = [];
  for (const paragraph of paragraphs)
    paragraph.cells.forEach((part, i) => {
      const before = text === "" ? "" : i > 0 ? "\t" : "\n";
      text += before + part;
      paragraph.pieces[i]!.forEach((piece, k) =>
        pieces.push(k === 0 ? { ...piece, text: before + piece.text } : piece),
      );
    });
  return { text, pieces };
}

const boxOf = ({ grid: { xs, ys } }: RuledTable): DrawnBox => [
  xs[0]!,
  ys[0]!,
  xs[xs.length - 1]!,
  ys[ys.length - 1]!,
];

/** Each row of the table as a paragraph: the cells that start in it. */
function rowsOf(
  pageNumber: number,
  id: number,
  { grid, blocks }: RuledTable,
): PlacedParagraph[] {
  const { xs, ys } = grid;
  const spans = xs.slice(1).map((x, k) => [xs[k]!, x] as const);
  const rows = ys.slice(1).map((y, r) => ({
    cells: [] as string[],
    pieces: [] as FlowPiece[][],
    col: [] as number[],
    box: [xs[0]!, ys[r]!, xs[xs.length - 1]!, y] as const,
  }));
  grid.cells.forEach((cell, k) => {
    if (blocks[k]!.length === 0) return;
    const { text, pieces } = cellText(
      pageNumber,
      blocks[k]!,
      xs[cell.col]!,
      xs[cell.col + cell.cols]!,
    );
    const row = rows[cell.row]!;
    row.cells.push(text);
    row.pieces.push(pieces);
    row.col.push(cell.col);
  });
  return rows.map(({ cells, pieces, col, box }, row) => ({
    cells,
    pieces,
    box,
    row: { table: id, spans, col, ruled: { grid, row } },
  }));
}

/** A line as wide and as high as a row, in small letters: no list's item. */
function standIn([x0, , x1]: DrawnBox, top: number, bottom: number): FlowLine {
  const box = { xMin: x0, xMax: x1, yMin: top + 0.5, yMax: bottom - 0.5 };
  return { ...box, words: [{ ...box, text: "x" }] };
}

/** The page with `tables` in place of their words. */
function withTables(page: FlowPage, tables: readonly RuledTable[]) {
  const rows = new Map<FlowLine, PlacedParagraph[]>();
  const blocks: FlowBlock[] = [];
  const waiting = tables.map((table, k) => {
    const box = boxOf(table);
    const { ys } = table.grid;
    const lines = ys.slice(1).map((y, r) => standIn(box, ys[r]!, y));
    // Below 0: never the number of a table the page's words make.
    const own = rowsOf(page.pageNumber, -1 - k, table);
    for (const line of lines) rows.set(line, own);
    return { box, lines, placed: false };
  });
  for (const block of page.blocks) {
    const touched = new Set<(typeof waiting)[number]>();
    const lines = block.lines.flatMap((line) => {
      const inside = new Set<FlowLine["words"][number]>();
      for (const t of waiting)
        for (const word of wordsInside(t.box, line)) {
          inside.add(word);
          touched.add(t);
        }
      const words = line.words.filter((word) => !inside.has(word));
      return words.length > 0 ? [lineWith(line, words)] : [];
    });
    // Where the first of its words were, for the order poppler reads in.
    const put = (above: boolean) => {
      for (const t of touched) {
        const under = lines.length > 0 && lines[0]!.yMin < t.box[1];
        if (t.placed || under === above) continue;
        t.placed = true;
        blocks.push({ flow: block.flow, lines: t.lines });
      }
    };
    put(true);
    if (lines.length > 0) blocks.push({ ...block, lines });
    put(false);
  }
  return { page: { ...page, blocks }, rows };
}

/**
 * `flow`, the reading of `layout` by its words alone, with the tables its
 * pages draw: `rules` is what each page draws, by its number, and `left` what
 * looking at them may cost in all. The same object when no page draws one.
 */
export function* ruledFlowSteps(
  layout: PdfFlowLayout,
  flow: PdfFlowText,
  rules: ReadonlyMap<number, PageRules>,
  left: number,
): Generator<void, PdfFlowText> {
  let found = false;
  const pages: PdfFlowTextPage[] = [];
  for (const [i, page] of layout.pages.entries()) {
    const known = flow.pages[i]!;
    const drawn = rules.get(page.pageNumber);
    const work = { left: Math.min(left, PAGE_WORK) };
    left -= work.left;
    const tables = drawn ? ruledTables(drawn, page, wordRows(known), work) : [];
    left += Math.max(0, work.left);
    if (tables.length === 0) {
      pages.push(known);
    } else {
      found = true;
      const cut = withTables(page, tables);
      const placed = placedPage(cut.page, WORD_FLOW_POLICY, {
        rows: cut.rows,
      });
      pages.push(flowPageOf(page.pageNumber, placed));
    }
    yield;
  }
  return found ? { pageCount: flow.pageCount, pages } : flow;
}
