/**
 * PDF to Word's OCR deployment proof: a REAL scan (an image-only page of a
 * known sentence, no text layer) and the verdict that reads the DOCX for it.
 * Here rather than in `scripts/worker-prove-tools.ts` so both directions of
 * the verdict, and the fixture's own claim to be a scan, are tested.
 *
 * The scan is the typed sentence drawn by pdf.js — what a viewer paints —
 * rasterised and placed back as the page's only content. So it has no
 * selectable text at all (the export alone refuses it: `no_text`), and the
 * only way its words reach a DOCX is OCR reading the picture.
 */
import { PDFDocument } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import { encodePng } from "@/lib/pdf/extract-images";
import { drawRasterImage, embedRasterImage } from "@/lib/pdf/raster-image";
import { readDocxParagraphs } from "@/lib/workers/pdf-office-export/docx-text";
import { renderPdfPages } from "./pdf-render";

/** The words printed on the scan, read back out of the DOCX. */
export const SCANNED_LINE = "Scanned invoice number 4718 paid in full";

const PAGE: [number, number] = [595, 842];

/** One A4 page, the sentence large and black on white, then rasterised. */
export async function scannedTextPdf(): Promise<Uint8Array> {
  const typed = await PDFDocument.create();
  const font = await embedDrawingFont(typed, [SCANNED_LINE]);
  typed.addPage(PAGE).drawText(SCANNED_LINE, { x: 40, y: 700, size: 26, font });
  // ~200 DPI on A4's long side: what a desk scanner's default produces.
  // With pdf.js's standard font data: without it Helvetica paints in a
  // fallback outline, and on 2026-10-24 production OCR read that line's
  // "4718" as "4/71 6" — the proof failed on the fixture, not the product.
  return scanOfFirstPage(await typed.save(), 2339);
}

/**
 * The first page of `typed` as a SCAN: rasterised by pdf.js at `longSide`
 * pixels on its longer side, composited over white, and placed back as the
 * only content of a page the same size — so it carries no text layer and only
 * OCR can read its words. Shared with the in-image language proof
 * (`@/lib/workers/ocr-languages-proof`), whose typed pages come from Chromium.
 *
 * `degrade`, when given, works on the grey pixels in place before they are
 * encoded — the Bengali proof's noisy scan (`degradeScan` in
 * `@/lib/probes/bengali-ocr-proof`).
 */
export async function scanOfFirstPage(
  typed: Uint8Array,
  longSide: number,
  degrade?: (gray: Uint8Array, width: number, height: number) => void,
): Promise<Uint8Array> {
  const [page] = await renderPdfPages(typed, longSide, {
    standardFonts: true,
  });
  if (!page) throw new Error("the typed page did not render");
  const source = await PDFDocument.load(typed);
  const first = source.getPage(0);
  const size: [number, number] = [first.getWidth(), first.getHeight()];
  const gray = new Uint8Array(page.width * page.height);
  for (let i = 0; i < gray.length; i++) {
    const r = page.data[i * 4]!;
    const g = page.data[i * 4 + 1]!;
    const b = page.data[i * 4 + 2]!;
    const a = page.data[i * 4 + 3]! / 255;
    // Composite over white: a transparent canvas pixel is paper, not ink.
    gray[i] = Math.round(
      255 * (1 - a) + a * (0.299 * r + 0.587 * g + 0.114 * b),
    );
  }
  degrade?.(gray, page.width, page.height);
  const scan = await PDFDocument.create();
  const img = await embedRasterImage(
    scan,
    encodePng(page.width, page.height, "gray8", gray),
    "png",
  );
  await drawRasterImage(scan.addPage(size), img, {
    x: 0,
    y: 0,
    width: size[0],
    height: size[1],
  });
  return scan.save();
}

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * The DOCX carries the scan's words as TEXT. Every word of the sentence must
 * be there (OCR may break the line, not drop a word); a DOCX with the picture
 * alone has none of them.
 */
export async function scannedDocxVerdict(
  bytes: Uint8Array,
): Promise<{ ok: boolean; detail: string }> {
  let text: string;
  try {
    text = (await readDocxParagraphs(bytes)).join(" ");
  } catch {
    return { ok: false, detail: "the artifact is not a readable DOCX" };
  }
  const have = new Set(words(text));
  const missing = words(SCANNED_LINE).filter((w) => !have.has(w));
  return missing.length === 0
    ? {
        ok: true,
        detail: `every word of the scanned line is text in the DOCX (${text.length} characters)`,
      }
    : {
        ok: false,
        detail: `the DOCX is missing ${missing.length} of the scanned line's words (${missing.join(", ")}), out of ${text.length} characters of text`,
      };
}
