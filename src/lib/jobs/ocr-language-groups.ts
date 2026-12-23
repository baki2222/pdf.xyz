/**
 * How the OCR language picker orders its languages (audit platform#7,
 * 2026-12-23): a list of this length needs headings and a search field
 * (`./ocr-language-names`), where 34 chips in one run did not.
 *
 * Every language of the catalogue is in exactly one group;
 * `ocr-language-groups.test.ts` holds that to `OCR_LANGUAGES`, both ways, which
 * is also what makes the cast below safe.
 */
import type { OcrLanguage } from "./ocr";

/** The codes as one string each: every OCR page downloads this list. */
const group = (label: string, codes: string) => ({
  label,
  codes: codes.split(" ") as readonly OcrLanguage[],
});

/** Headings in the order drawn; "Common" first, then by region. */
export const OCR_LANGUAGE_GROUPS = [
  group("Common", "eng spa fra deu por ita rus ara hin ben chi_sim jpn"),
  group(
    "Europe",
    "bul cat ces dan nld fin ell hun nor pol ron srp swe tur ukr",
  ),
  group("Middle East and Central Asia", "aze heb kaz kmr pus fas tgk uig uzb"),
  group("South Asia", "asm guj kan mal mar nep ori snd sin tam tel urd"),
  group(
    "East and Southeast Asia",
    "mya ceb chi_tra fil ind jav khm kor msa sun tha vie",
  ),
  group("Africa and the Caribbean", "afr amh hat swa yor"),
];
