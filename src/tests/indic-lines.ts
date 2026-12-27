import { readFileSync } from "node:fs";
import { loadPdf } from "@/lib/pdf/engine";
import { loadPdfLib } from "@/lib/pdf/pdf-lib";
import {
  allGlyphs,
  analyzePage,
  type Box,
} from "@/lib/pdf/editor/page-content";
import typed from "@/tests/fixtures/indic-lines/lines.json";

/** Pages in Indian scripts from Word, Excel, Writer and Chrome: see README. */
export type IndicFile = keyof typeof typed;
export const INDIC_LINES: Record<IndicFile, string[]> = typed;
export const INDIC_FILES = Object.keys(typed) as IndicFile[];

export const indicFile = (name: IndicFile) =>
  new Uint8Array(readFileSync(`src/tests/fixtures/indic-lines/${name}.pdf`));

/** The cell of every glyph of the first page but the spaces, in user space. */
export async function cellsOf(bytes: Uint8Array): Promise<Box[]> {
  const page = (await loadPdf(bytes)).getPage(0);
  return [...allGlyphs(analyzePage(await loadPdfLib(), page))]
    .map(({ show, index }) => show.glyphs[index]!)
    .filter((g) => !/^\s+$/u.test(g.unicode))
    .map((g) => g.box);
}
