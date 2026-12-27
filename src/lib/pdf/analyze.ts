import { isImageStream } from "./image-stream";
import { loadPdfLib } from "./pdf-lib";
import { loadPdf } from "./engine";
import { countSignatures } from "./signed";
import {
  NO_EXTRAS,
  dropUnseen,
  removeExtras,
  settleExtras,
  type CleanupExtras,
  type ExtrasRemoved,
  type RepackRemoved,
} from "./compress-cleanup";

/**
 * Honest compression analysis for the "Compress PDF" tool.
 *
 * pdf-lib (our in-browser engine) cannot re-encode or downsample embedded
 * images, which is where real compression lives — so we do NOT fake a
 * compression ratio. Instead we:
 *   1. Measure how much of the file is image data (the compressible part).
 *   2. Run a genuine *lossless* structural repack and report the real delta.
 *   3. Recommend, honestly, whether a secure image-downsampling worker would
 *      meaningfully help (see docs/ENGINE_ROADMAP.md).
 *
 * Everything here is pdf-lib-only and isomorphic, so it is fully unit-testable.
 */

const PRODUCER = "pdf.xyz";

/** Lossless repack must trim at least this fraction to be worth surfacing. */
export const LOSSLESS_MIN_RATIO = 0.03;

/** A smaller file is offered as one from 1 KB up, or from 1% of the file. */
const MIN_SAVING_BYTES = 1024;
const MIN_SAVING_RATIO = 0.01;

/**
 * What a run saved, or 0 when nobody would call it a saving.
 *
 * A repack writes the file's dates anew, so it can come out a byte or two
 * smaller: until 2026-12-27 that was offered as "−1 B, 0% smaller". With a
 * size asked for (`target`), the byte that takes the file under it counts.
 */
export function worthwhileSaving(
  before: number,
  after: number,
  target?: number | null,
): number {
  const saved = before - after;
  const counts =
    saved >= MIN_SAVING_BYTES ||
    saved >= before * MIN_SAVING_RATIO ||
    (target != null && before > target && after <= target);
  return saved > 0 && counts ? saved : 0;
}

/** What part of a file a saving is, in words: 1 KB of 9 MB is not "0%". */
export function savedShare(saved: number, before: number): string {
  const share = before > 0 ? saved / before : 0;
  return share < 0.01 ? "under 1%" : `${Math.round(share * 100)}%`;
}

/** At/above this image share, server-side downsampling is the real win. */
export const IMAGE_HEAVY_SHARE = 0.4;

/** Raw, numeric findings from analyzing a PDF. Serializable and pure to reason about. */
export interface PdfAnalysis {
  pageCount: number;
  /** Original file size in bytes. */
  originalBytes: number;
  /** Number of image XObjects found. */
  imageCount: number;
  /** Summed encoded byte length of those image streams. */
  imageBytes: number;
  /** File size after a lossless structural repack. */
  optimizedBytes: number;
  /**
   * Digital signatures in the file. Every one of them stops validating after
   * the repack — or any other rewrite — because a signature covers exact byte
   * ranges. The repack is visually lossless; for a signed file it is not
   * lossless, and the UI must say so before the download.
   */
  signatureCount: number;
  /**
   * What the repack dropped that no page shows (audit compress-pdf#6):
   * page thumbnails and objects nothing refers to (`./compress-cleanup`).
   */
  removed: RepackRemoved;
  /**
   * What the person's ticked "Remove extras" options removed (audit
   * compress-pdf#6): nothing unless they asked (`./compress-cleanup`).
   */
  extras: ExtrasRemoved;
}

/** Analysis plus the actual losslessly-optimized bytes, ready to download. */
export interface AnalyzeResult {
  analysis: PdfAnalysis;
  optimized: Uint8Array;
}

export type OptimizeRecommendation =
  "lossless-helps" | "needs-worker" | "already-lean";

/** Derived, display-ready metrics + an honest recommendation. */
export interface OptimizationSummary {
  /** Fraction of the file that is image data (0–1). */
  imageShare: number;
  /** Bytes saved by the lossless repack (never negative). */
  savedBytes: number;
  /** Fraction saved by the lossless repack (0–1). */
  savedRatio: number;
  /**
   * Images make up {@link IMAGE_HEAVY_SHARE} or more of the file. Independent
   * of `recommendation`: a file the repack trims can still be mostly images,
   * and the panel says so beside the lossless headline (audit compress-pdf#7).
   */
  imageHeavy: boolean;
  recommendation: OptimizeRecommendation;
}

/**
 * The image predicate is shared with the file probe (`./probe`), which counts
 * drawn images to decide whether a page is a scan. It lives in a leaf
 * (`./image-stream`) so the probe does not import this module — and with it
 * the editing engine — just to ask what an XObject is.
 */
export { isImageStream };

/** The batch path's result: the repacked bytes, and what they cost. */
export interface LosslessResult {
  bytes: Uint8Array;
  /** Signatures in the INPUT, every one of which `bytes` has invalidated. */
  signatureCount: number;
}

/**
 * Lossless structural repack: re-serialize with object streams and refresh the
 * producer. Never changes rendered content — only how objects are packed. It
 * DOES change the bytes, which is what a digital signature covers, so the
 * signature count travels with the result rather than being a second parse a
 * caller may forget.
 */
export async function optimizeLossless(
  bytes: Uint8Array,
): Promise<LosslessResult> {
  const lib = await loadPdfLib();
  const doc = await loadPdf(bytes);
  const signatureCount = countSignatures(lib, doc);
  doc.setProducer(PRODUCER);
  doc.setCreator(PRODUCER);
  // Last, after the stamp: drop what no page shows (`./compress-cleanup`).
  dropUnseen(lib, doc);
  return { bytes: await doc.save({ useObjectStreams: true }), signatureCount };
}

/**
 * Inspect a PDF and losslessly repack it, returning both the numeric analysis
 * and the optimized bytes. Does a single parse for the analysis and one repack.
 */
export async function analyzePdf(
  bytes: Uint8Array,
  extras: CleanupExtras = NO_EXTRAS,
): Promise<AnalyzeResult> {
  const lib = await loadPdfLib();
  const doc = await loadPdf(bytes);
  // Counted BEFORE the save below: it reads the document as the user gave it.
  const signatureCount = countSignatures(lib, doc);

  let imageCount = 0;
  let imageBytes = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (isImageStream(lib, obj)) {
      imageCount += 1;
      imageBytes += obj.contents.length;
    }
  }

  doc.setProducer(PRODUCER);
  doc.setCreator(PRODUCER);
  // Images were counted above, in the file as given; the repack then drops
  // what no page shows (`./compress-cleanup`, audit compress-pdf#6).
  // The person's extras go first, so the sweep below also takes what they
  // left unreferenced (the attached bytes, the XMP stream).
  const pendingExtras = removeExtras(lib, doc, extras);
  const removed = dropUnseen(lib, doc);
  // Counted after the sweep: what is still in the file was not removed.
  const removedExtras = settleExtras(doc, pendingExtras);
  const optimized = await doc.save({ useObjectStreams: true });

  return {
    analysis: {
      pageCount: doc.getPageCount(),
      originalBytes: bytes.byteLength,
      imageCount,
      imageBytes,
      optimizedBytes: optimized.byteLength,
      signatureCount,
      removed,
      extras: removedExtras,
    },
    optimized,
  };
}

/** Pure: derive display metrics + an honest recommendation from raw findings. */
export function summarizeAnalysis(
  // What was removed does not move the verdict, so callers need not say.
  analysis: Omit<PdfAnalysis, "removed" | "extras">,
): OptimizationSummary {
  const originalBytes = Math.max(0, analysis.originalBytes);
  const imageShare =
    originalBytes > 0
      ? Math.min(1, Math.max(0, analysis.imageBytes) / originalBytes)
      : 0;
  const savedBytes = worthwhileSaving(
    analysis.originalBytes,
    analysis.optimizedBytes,
  );
  const savedRatio = originalBytes > 0 ? savedBytes / originalBytes : 0;

  const imageHeavy = imageShare >= IMAGE_HEAVY_SHARE;

  let recommendation: OptimizeRecommendation;
  if (savedRatio >= LOSSLESS_MIN_RATIO) {
    recommendation = "lossless-helps";
  } else if (imageHeavy) {
    recommendation = "needs-worker";
  } else {
    recommendation = "already-lean";
  }

  return { imageShare, savedBytes, savedRatio, imageHeavy, recommendation };
}
