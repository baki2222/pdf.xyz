import type { PDFDocument } from "pdf-lib";
import { loadPdfLib } from "./pdf-lib";
import {
  DEFAULT_PAGE_NUMBER_MARGIN,
  embedPageNumberFont,
  PAGE_NUMBER_BOX_COLOR,
  PAGE_NUMBER_BOX_PADDING,
  pageNumberAlign,
  pageNumberLabels,
  type PageNumberOptions,
  type NumberingPlan,
} from "./page-numbers";
import {
  clamp,
  loadPdf,
  resolveAlign,
  stampViewAnchor,
  viewerSize,
  visibleBox,
  type RGB,
} from "./stamp";

/**
 * Add Page Numbers' page preview (audit page-numbers#7, 2026-11-06): where
 * the run will draw a page's label, in the page's frame as a reader sees it.
 * The same plan and labels (`pageNumberLabels`), the same face choice
 * (`embedPageNumberFont` over every label), the
 * same alignment and mirroring (`pageNumberAlign`) and the same anchor
 * (`stampViewAnchor`, which `placeStamp` maps into the page) as
 * `addPageNumbers`; `page-numbers-preview.test.ts` holds the numbers to the
 * text pdf.js finds in the saved file.
 *
 * Its own module, imported only by the lazy preview, so the editor's chunk
 * does not carry it.
 */

/** What the preview draws on one page. */
export interface PageNumberPreview {
  /** The page as a reader sees it, in points. */
  sheet: { width: number; height: number };
  /** The label, or null when this page gets none. */
  label: {
    text: string;
    /** Left edge and baseline, in points from the sheet's top-left. */
    x: number;
    baseline: number;
    width: number;
    height: number;
    ascent: number;
    size: number;
    /**
     * Whether the face the run picks is bold. Bold ticked is not enough: a
     * script only a regular Noto face can draw is set regular.
     */
    bold: boolean;
    /** Whether that face is an italic, on the same terms as `bold`. */
    italic: boolean;
    /** The built-in family it is in; "other" is a downloaded face. */
    family: "helvetica" | "times" | "courier" | "other";
  } | null;
  /** The box behind the label, from the sheet's top-left, or null. */
  box: {
    x: number;
    y: number;
    width: number;
    height: number;
    color: RGB;
    opacity: number;
  } | null;
  /** Whether left and right swapped on this page (facing pages). */
  mirrored: boolean;
}

/** One parsed copy per document, so a keystroke does not re-read it. */
const parsed = new WeakMap<Uint8Array, Promise<PDFDocument>>();

/**
 * The pages a preview shows: the first page that gets a number and, when
 * there is one, the first numbered EVEN page after it, where facing pages
 * mirror the label. 0-based.
 */
export function pageNumberPreviewPages(plan: NumberingPlan): number[] {
  const first = plan.stamps[0];
  if (!first) return [];
  const even = plan.stamps.find(
    (s) => s.index !== first.index && (s.index + 1) % 2 === 0,
  );
  return even ? [first.index, even.index] : [first.index];
}

/** Page `index` of `bytes` as Add Page Numbers will stamp it. */
export async function pageNumberPreview(
  bytes: Uint8Array,
  index: number,
  options: PageNumberOptions,
): Promise<PageNumberPreview> {
  let open = parsed.get(bytes);
  if (!open) {
    open = loadPdf(bytes);
    parsed.set(bytes, open);
  }
  const doc = await open;
  const count = doc.getPageCount();
  const at = Math.min(Math.max(0, index), count - 1);
  const page = doc.getPage(at);
  const box = visibleBox(page);
  const rotation = page.getRotation().angle;
  const sheet = viewerSize(box, rotation);
  const { plan, labelOf, labels } = pageNumberLabels(count, options);
  const stamp = plan.stamps.find((s) => s.index === at);
  const text = stamp ? labelOf(stamp) : "";
  const { h, v } = resolveAlign(options.position ?? "bottom-center");
  const align = pageNumberAlign(h, at, options.facing);
  const mirrored = align !== h;
  if (text.trim().length === 0)
    return { sheet, label: null, box: null, mirrored };

  // Measured in a scratch document with the face the run would pick.
  const { PDFDocument } = await loadPdfLib();
  const font = await embedPageNumberFont(
    await PDFDocument.create(),
    labels,
    options,
  );
  const size = clamp(options.fontSize ?? 11, 6, 96);
  const margin = clamp(options.margin ?? DEFAULT_PAGE_NUMBER_MARGIN, 0, 240);
  const width = font.widthOfTextAtSize(text, size);
  const height = font.heightAtSize(size);
  const ascent = font.heightAtSize(size, { descender: false });
  const anchor = stampViewAnchor({
    box,
    pageRotation: rotation,
    textWidth: width,
    textHeight: height,
    h: align,
    v,
    margin,
  });
  const baseline = sheet.height - anchor.vy;
  const pad = size * PAGE_NUMBER_BOX_PADDING;
  const descent = height - ascent;
  return {
    sheet,
    label: {
      text,
      x: anchor.vx,
      baseline,
      width,
      height,
      ascent,
      size,
      bold: /bold/i.test(font.name),
      italic: /oblique|italic/i.test(font.name),
      family:
        (["helvetica", "times", "courier"] as const).find((name) =>
          font.name.toLowerCase().startsWith(name),
        ) ?? "other",
    },
    box: options.background
      ? {
          x: anchor.vx - pad,
          y: baseline + descent + pad - (height + 2 * pad),
          width: width + 2 * pad,
          height: height + 2 * pad,
          color: options.background.color ?? PAGE_NUMBER_BOX_COLOR,
          opacity: clamp(options.background.opacity ?? 1, 0.1, 1),
        }
      : null,
    mirrored,
  };
}
