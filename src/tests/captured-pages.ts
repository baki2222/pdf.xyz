/**
 * Pages as poppler reads them, kept small: `reading-order-pages.json`.
 *
 *  - `live`: 28 pages made for the reading order (contracts, forms, CVs,
 *    letters, papers and newsletters in columns; every word invented), printed
 *    by Chromium and by Word, and read on 2026-12-26 with `pdftotext
 *    -bbox-layout` in the worker image production ran that day (poppler 22.12).
 *    `paragraphs` are the ones each page was MADE from, in the order a person
 *    reads them: they do not come from the code under test.
 *  - `standIn`: 9 pages made to be read wrong, read with
 *    `poppler-flow-standin`. `paragraphs` are what the code gave on the day,
 *    each page compared with its print. (`price-list` had an item cut in two,
 *    its price in the middle, until its wrapped line was put under it later
 *    that day: the item is whole now, and its price a line of its own.)
 *
 * Only what `parseBboxFlow` hands on is kept: each block as
 * its lines, "top bottom|left right word|left right word", in points. A
 * line's box is its words', as poppler's is.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FlowLine, PdfFlowLayout } from "@/lib/workers/pdf-text/parse";

export interface CapturedPage {
  blocks: string[][];
  paragraphs: string[];
}

export function capturedPages(): {
  live: Record<string, CapturedPage>;
  standIn: Record<string, CapturedPage>;
} {
  return JSON.parse(
    readFileSync(
      fileURLToPath(new URL("./reading-order-pages.json", import.meta.url)),
      "utf8",
    ),
  );
}

/** What `parseBboxFlow` gives for the page. */
export function capturedPage({
  blocks,
}: Pick<CapturedPage, "blocks">): PdfFlowLayout {
  const line = (packed: string): FlowLine => {
    const [rows, ...parts] = packed.split("|");
    const [yMin, yMax] = rows!.split(" ").map(Number) as [number, number];
    const words = parts.map((part) => {
      const [, xMin, xMax, text] = /^(\S+) (\S+) (.*)$/u.exec(part)!;
      return {
        text: text!,
        xMin: Number(xMin),
        xMax: Number(xMax),
        yMin,
        yMax,
      };
    });
    return {
      words,
      xMin: Math.min(...words.map((w) => w.xMin)),
      xMax: Math.max(...words.map((w) => w.xMax)),
      yMin,
      yMax,
    };
  };
  return {
    pageCount: 1,
    pages: [
      {
        pageNumber: 1,
        blocks: blocks.map((lines, flow) => ({
          flow,
          lines: lines.map(line),
        })),
      },
    ],
  };
}
