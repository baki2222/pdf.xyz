import type { PDFField } from "pdf-lib";
import {
  COMB_FILL,
  defaultAppearanceFor,
  LEADING,
  MIN_SIZE,
  multilineAutoSize,
  statedSize,
} from "../auto-text";
import type { PdfLibModule } from "../pdf-lib";

/**
 * How a form field has its answer drawn: the size, colour, side and ground it
 * states. The editor's control over the field is all that a person sees of the
 * answer (`page-render.ts` leaves the drawn one out of the page's picture), so
 * it is given the same (2026-12-28).
 */
export interface FieldLook {
  /** In points; 0 is automatic: {@link lookSize}. */
  size: number;
  /** CSS colour of the letters, when the field states one. */
  color?: string;
  /** CSS colour of the box, when it has one. */
  paper?: string;
  align?: "center" | "right";
  /** Width of its border, in points. */
  border: number;
}

type Widget = ReturnType<PDFField["acroField"]["getWidgets"]>[number];

/** 1, 3 or 4 numbers from 0 to 1, as a PDF states a colour. */
function cssColour(parts: readonly number[] | undefined): string | undefined {
  if (!parts || parts.some((n) => !Number.isFinite(n))) return undefined;
  const [a = 0, b = 0, c = 0, k = 0] = parts;
  const rgb =
    parts.length === 1
      ? [a, a, a]
      : parts.length === 3
        ? [a, b, c]
        : parts.length === 4
          ? [a, b, c].map((n) => (1 - n) * (1 - k))
          : null;
  return rgb
    ? `rgb(${rgb.map((n) => Math.round(Math.min(1, Math.max(0, n)) * 255)).join(", ")})`
    : undefined;
}

/** The colour the last operator of a default appearance sets for letters. */
function textColour(da: string): string | undefined {
  const last = [
    ...da.matchAll(/(?:^|\s)((?:[-+\d.]+\s+)+)(rg|g|k)(?=\s|$)/g),
  ].pop();
  if (!last) return undefined;
  const count = { g: 1, rg: 3, k: 4 }[last[2] as "g" | "rg" | "k"];
  const parts = last[1]!.trim().split(/\s+/).slice(-count).map(Number);
  return parts.length === count ? cssColour(parts) : undefined;
}

/** /F 2 (hidden) and 32 (no view): on the page of no reader. */
export function isUnseen(lib: PdfLibModule, widget: Widget): boolean {
  const flags = widget.dict.lookup(lib.PDFName.of("F"));
  return flags instanceof lib.PDFNumber && (flags.asNumber() & (2 | 32)) !== 0;
}

export function readLook(
  lib: PdfLibModule,
  field: PDFField,
  widget: Widget,
): FieldLook {
  const da = defaultAppearanceFor(lib, field, widget) ?? "";
  const color = textColour(da);
  const paper = cssColour(
    widget.getAppearanceCharacteristics()?.getBackgroundColor(),
  );
  const side =
    field instanceof lib.PDFTextField ? field.getAlignment() : undefined;
  const align =
    side === lib.TextAlignment.Center
      ? "center"
      : side === lib.TextAlignment.Right
        ? "right"
        : undefined;
  return {
    size: Math.abs(statedSize(da) ?? 0),
    ...(color ? { color } : {}),
    ...(paper ? { paper } : {}),
    ...(align ? { align } : {}),
    border: widget.getBorderStyle()?.getWidth() ?? 0,
  };
}

/** Helvetica, which answers are written in, at one point (pdf-lib's figures). */
const FULL = 0.925;
const TAIL = 0.207;
/** How much of a comb box's width pdf-lib lets a letter fill. */
const COMB_WIDTH = 0.75;

/** The height of a line of `auto-text.ts`, for a size of one. */
export const LOOK_LINE = FULL * LEADING;

/**
 * The size, in points, the answer is drawn with in a box of `rect`: the one the
 * field states, else the one the export will choose (`auto-text.ts`).
 * `widthOf` measures at one point.
 */
export function lookSize(
  look: FieldLook,
  text: string,
  rect: { width: number; height: number },
  kind: { multiline: boolean; cells?: number },
  widthOf: (text: string) => number,
): number {
  if (look.size > 0) return look.size;
  const inset = (look.border + (kind.cells ? 0 : 1)) * 2;
  const width = Math.max(0, rect.width - inset);
  const height = Math.max(0, rect.height - inset);
  const lines = text.split(/\r\n|\r|\n/);
  if (kind.multiline)
    return multilineAutoSize(
      lines,
      { width: widthOf, full: FULL, tail: TAIL },
      { width, height },
    );
  const widest = Math.max(
    0.01,
    ...(kind.cells ? [...text].map(widthOf) : [widthOf(text)]),
  );
  const fits = kind.cells
    ? Math.min(
        (height * COMB_FILL) / (FULL - TAIL),
        ((width / kind.cells) * COMB_WIDTH) / widest,
      )
    : Math.min(height / LOOK_LINE, width / widest);
  return Math.max(MIN_SIZE, Math.floor(fits));
}
