import type { PDFPage } from "pdf-lib";
import type { PdfLibModule } from "./pdf-lib";
import type { RedactionRect } from "./redact-defaults";

/**
 * The length of a page's own unit in points: its `/UserUnit`, a positive
 * number, else 1, as pdf.js reads it (`Page.userUnit`). Redact PDF shows a
 * page's size, and takes every box, in points; what the page draws, and the
 * frames of `page-frame.ts`, are in its own unit.
 */
export function pageUnit(lib: PdfLibModule, page: PDFPage): number {
  const raw = page.node.lookup(lib.PDFName.of("UserUnit"));
  const unit = raw instanceof lib.PDFNumber ? raw.asNumber() : 1;
  return Number.isFinite(unit) && unit > 0 ? unit : 1;
}

/** `rect` between a page's own unit and points: every side `times` as long. */
export function scaledRect<R extends RedactionRect>(rect: R, times: number): R {
  if (times === 1) return rect;
  return {
    ...rect,
    x: rect.x * times,
    y: rect.y * times,
    width: rect.width * times,
    height: rect.height * times,
  };
}
