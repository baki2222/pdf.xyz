/**
 * Apart from `./ocr` since 2026-12-23: that module is in the OCR page's first
 * load, and only a finished job's summary and the batch list ask this.
 */
import { OCR_MIN_WORDS_FOR_CONFIDENCE_ADVICE, type OcrResultMeta } from "./ocr";

/** Mean below which recognition is described as shaky. Provisional — see below. */
const OCR_LOW_MEAN_CONFIDENCE = 0.7;
/** Low-word share above which recognition is described as shaky. Provisional. */
const OCR_LOW_WORD_RATIO = 0.35;

/**
 * Whether a completed run's own numbers suggest the output is worth a second look.
 *
 * **This is a quality signal, not a language verdict.** It cannot say "this document is
 * Bengali" or "you picked the wrong language" — nothing in the pipeline identifies
 * script, so any such claim would be invention. Low confidence has several ordinary
 * causes: a blurry or skewed scan, low resolution, an unusual typeface. A wrong
 * language is one more.
 *
 * Returns `false` unless there are enough words to mean something, so a five-word
 * receipt never triggers an alarm on the strength of one misread token.
 *
 * The two thresholds are the Tesseract-ecosystem convention, **not** values derived
 * from this product's corpus, which is exactly why they drive a suggestion and never a
 * failure: no job is rejected, retried, or downgraded on this. Once the figures have
 * been observed across real traffic they should be re-derived from that distribution.
 */
export function ocrConfidenceLooksLow(meta: OcrResultMeta): boolean {
  const { meanConfidence, lowConfidenceWordRatio, recognizedWords } = meta;
  if (
    recognizedWords === null ||
    recognizedWords < OCR_MIN_WORDS_FOR_CONFIDENCE_ADVICE
  ) {
    return false;
  }
  // Either signal alone is enough: the mean catches a uniformly poor read, the ratio
  // catches the long low tail a mean would average away.
  return (
    (meanConfidence !== null && meanConfidence < OCR_LOW_MEAN_CONFIDENCE) ||
    (lowConfidenceWordRatio !== null &&
      lowConfidenceWordRatio > OCR_LOW_WORD_RATIO)
  );
}
