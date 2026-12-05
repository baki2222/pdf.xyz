/**
 * The facts the two English-language Bangla guides rest on (audit
 * search-demand#10, 2026-11-29): "How to translate a PDF from English to
 * Bangla and back" and "How to extract text from a Bangla PDF".
 *
 * Every fact is READ from the constant the tool runs on, never typed: that
 * Bengali is a Translate PDF language in both directions, whether it is in
 * the set CI makes the worker image prove it prints as a reflowed PDF,
 * which recognition pack a Bengali scan is read with, and that OCR PDF
 * offers that pack. Each function takes its source as a parameter so the
 * guard (`bangla-guides.test.ts`) can recompute the copy with Bengali
 * removed, and a fact that stops being true throws while the catalogue is
 * built rather than shipping a sentence that went false.
 *
 * A feature module of its own, imported only by `catalog.ts` and its test,
 * so no first-load module gains an import or an export.
 */
import { OCR_LANGUAGES, type OcrLanguage } from "@/lib/jobs/ocr";
import { translateSourceOcrPack } from "@/lib/jobs/translate-ocr";
import {
  LANGUAGE_NAMES,
  TRANSLATE_LANGUAGES,
  TRANSLATE_PDF_CI_REQUIRED,
  type TranslateLanguage,
} from "@/lib/jobs/translate-pdf";

export const BENGALI: TranslateLanguage = "bn";
export const ENGLISH: TranslateLanguage = "en";

/** The two names the panel's language menus show, read from Translate PDF. */
export function translatePairNames(
  languages: readonly string[] = TRANSLATE_LANGUAGES,
): { bengali: string; english: string } {
  for (const code of [BENGALI, ENGLISH]) {
    if (!languages.includes(code)) {
      throw new Error(
        `a Bangla guide says Translate PDF offers ${LANGUAGE_NAMES[code]}, but TRANSLATE_LANGUAGES has no "${code}"`,
      );
    }
  }
  return { bengali: LANGUAGE_NAMES[BENGALI], english: LANGUAGE_NAMES[ENGLISH] };
}

/**
 * Whether both directions' targets are in the set CI makes the built worker
 * image prove it prints as a reflowed PDF. Never a promise about one job:
 * the panel's "You get" line is the runtime authority, and the copy says so.
 */
export function pairGetsReflowedPdf(
  required: readonly string[] = TRANSLATE_PDF_CI_REQUIRED,
): boolean {
  return required.includes(BENGALI) && required.includes(ENGLISH);
}

/**
 * The recognition pack a Bengali scan is read with inside Translate PDF and
 * in OCR PDF: the same pack in both, offered by OCR PDF's menu.
 */
export function bengaliScanPack(
  packFor: (
    source: TranslateLanguage,
  ) => OcrLanguage | null = translateSourceOcrPack,
  ocrLanguages: readonly { code: string; label: string }[] = OCR_LANGUAGES,
): { code: string; label: string } {
  const pack = packFor(BENGALI);
  const offered = ocrLanguages.find((l) => l.code === pack);
  if (!pack || !offered) {
    throw new Error(
      "a Bangla guide says a Bengali scan can be recognised, but no Bengali recognition pack is offered",
    );
  }
  return offered;
}
