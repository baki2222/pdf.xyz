import { loadPdf } from "../engine";
import type { PDFPage } from "pdf-lib";
import { loadPdfLib, type PdfLibModule } from "../pdf-lib";
import { describeRun, observedCodes } from "./content-edit";
import {
  allGlyphs,
  analyzePage,
  type RunGeometry,
  type StreamAnalysis,
} from "./page-content";
import type { RunStyle } from "./runs";
import { shapedRefusal } from "./shaped-runs";

/**
 * How each run on a page looks and what it can be rewritten in, read from
 * the content stream (pdf-lib) — the same reading the export removes glyphs
 * with, so what the editor says about a run ("font substituted: Times
 * Bold") is what the export will do.
 */
export interface RunStyleReader {
  style(
    page: number,
    run: { transform: readonly number[]; width: number; str?: string },
  ): RunStyle;
  /** The page as it was read, or null when it could not be. */
  page(index: number): ReadStyledPage | null;
}

export interface ReadStyledPage {
  lib: PdfLibModule;
  page: PDFPage;
  analysis: StreamAnalysis;
}

const UNREADABLE: RunStyle = {
  color: null,
  opacity: 1,
  font: "helvetica",
  bold: false,
  italic: false,
  ownChars: "",
  fontName: "an unknown font",
  refusal:
    "This page's content could not be read, so its text can't be edited.",
  invisible: false,
};

export async function openRunStyles(
  bytes: Uint8Array,
): Promise<RunStyleReader> {
  const lib = await loadPdfLib();
  const doc = await loadPdf(bytes);
  const pages = doc.getPages();
  type Read = {
    page: StreamAnalysis;
    observed: ReturnType<typeof observedCodes>;
  } | null;
  const cache = new Map<number, Read>();
  const styles = new Map<string, RunStyle>();
  const analysis = (index: number): Read => {
    if (!cache.has(index)) {
      const page = pages[index];
      let read: Read = null;
      try {
        if (page) {
          const a = analyzePage(lib, page);
          read = { page: a, observed: observedCodes(allGlyphs(a)) };
        }
      } catch {
        read = null;
      }
      cache.set(index, read);
    }
    return cache.get(index)!;
  };
  return {
    page(index) {
      const read = analysis(index);
      return read && { lib, page: pages[index]!, analysis: read.page };
    },
    style(page, run) {
      const key = `${page}:${run.transform.join(",")}:${run.width}:${run.str}`;
      const known = styles.get(key);
      if (known) return known;
      const a = analysis(page);
      if (!a) return UNREADABLE;
      const t = run.transform;
      const geometry: RunGeometry = {
        transform: [t[0]!, t[1]!, t[2]!, t[3]!, t[4]!, t[5]!],
        width: run.width,
        str: run.str,
      };
      const d = describeRun(a.page, geometry, a.observed);
      const style: RunStyle = {
        color: d.color,
        opacity: d.opacity,
        font: d.substitute.font,
        bold: d.substitute.bold,
        italic: d.substitute.italic,
        ownChars: d.ownChars,
        fontName: d.fontName,
        span: d.span,
        setting: d.setting,
        refusal: d.refusal ?? shapedRefusal(lib, a.page, geometry),
        invisible: d.invisible,
      };
      styles.set(key, style);
      return style;
    },
  };
}
