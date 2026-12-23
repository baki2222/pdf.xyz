/**
 * What the OCR language picker's "Find a language" field searches (audit
 * platform#7, 2026-12-23): the English name, the language's own name, and its
 * code. A chunk of its own, asked for when the field is first focused: the
 * names are over a kilobyte that every OCR page would pay for before anybody
 * searches. Until it arrives, or if it never does, the field searches the
 * English names. The `Record` type refuses a language without a name.
 *
 * The sentences for a language that cannot be picked are here for the same
 * reason: only a page that has to say one downloads them.
 */
import {
  DEFAULT_OCR_LANGUAGE,
  OCR_LANGUAGE_CODES,
  describeOcrLanguage,
  type OcrLanguage,
} from "./ocr";
import type { WorkerStatus } from "@/lib/workers/status";

/** Each language's own name, and other names people type for it. */
export const OCR_LANGUAGE_NAMES: Record<OcrLanguage, string> = {
  eng: "",
  spa: "Español Castellano",
  fra: "Français",
  deu: "Deutsch",
  ita: "Italiano",
  por: "Português",
  nld: "Nederlands Flemish Vlaams",
  rus: "Русский язык",
  ukr: "Українська мова",
  pol: "Polski Język polski",
  swe: "Svenska",
  tur: "Türkçe",
  chi_sim: "中文 简体中文 汉语 普通话 Mandarin",
  jpn: "日本語 にほんご",
  kor: "한국어 한국말",
  vie: "Tiếng Việt",
  ind: "Bahasa Indonesia",
  tha: "ไทย ภาษาไทย",
  ara: "العربية عربي اللغة العربية",
  hin: "हिन्दी हिंदी",
  ben: "বাংলা ভাষা Bangla",
  chi_tra: "中文 繁體中文 正體中文 漢語 國語 Mandarin",
  ell: "Ελληνικά",
  heb: "עברית",
  fas: "فارسی زبان فارسی Farsi",
  urd: "اردو",
  mar: "मराठी",
  nep: "नेपाली",
  guj: "ગુજરાતી",
  tam: "தமிழ்",
  tel: "తెలుగు",
  msa: "Bahasa Melayu Bahasa Malaysia",
  fil: "Tagalog Pilipino",
  swa: "Kiswahili",
  ces: "Čeština Český jazyk",
  ron: "Română Limba română Moldovan",
  hun: "Magyar",
  dan: "Dansk",
  nor: "Norsk Bokmål Nynorsk",
  fin: "Suomi",
  cat: "Català Valencià Valencian",
  bul: "Български език",
  srp: "Српски језик Srpski",
  aze: "Azərbaycanca Azərbaycan dili Azeri",
  kaz: "Қазақша Қазақ тілі",
  uzb: "Oʻzbekcha Oʻzbek tili",
  tgk: "Тоҷикӣ Забони тоҷикӣ",
  kmr: "Kurdî Kurmancî",
  pus: "پښتو",
  snd: "سنڌي",
  uig: "ئۇيغۇرچە ئۇيغۇر تىلى Uighur",
  asm: "অসমীয়া",
  ori: "ଓଡ଼ିଆ Oriya",
  kan: "ಕನ್ನಡ",
  mal: "മലയാളം",
  sin: "සිංහල Sinhalese",
  khm: "ខ្មែរ ភាសាខ្មែរ Cambodian",
  mya: "မြန်မာဘာသာ မြန်မာစာ ဗမာစာ Myanmar",
  jav: "Basa Jawa",
  sun: "Basa Sunda",
  ceb: "Bisaya Binisaya Sinugboanon Visayan",
  amh: "አማርኛ",
  yor: "Yorùbá",
  afr: "",
  hat: "Kreyòl ayisyen",
};

/**
 * What a person types and what a name is written as, made the same: lower
 * case, accents off ("cestina" finds Čeština), ə as e, no apostrophe of any
 * kind ("ozbek", and O‘zbek with the curly quote a phone types), and brackets
 * and runs of spaces as one space, so "chinese simplified" finds the chip
 * that reads "Chinese (Simplified)".
 */
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\p{M}\p{Cf}'`´‘’ʻʼ]+/gu, "")
    .toLowerCase()
    .replace(/ə/g, "e")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Does `query` start a word of the language's names, or its code? */
export function matchesOcrLanguage(code: OcrLanguage, query: string): boolean {
  // A space before every word: a match starts one, so "man" finds Mandarin
  // and not German.
  return ` ${fold(`${describeOcrLanguage(code)} ${OCR_LANGUAGE_NAMES[code]} ${code}`)}`.includes(
    ` ${fold(query)}`,
  );
}

const listed = (codes: readonly OcrLanguage[]) => {
  const labels = codes.map(describeOcrLanguage);
  return labels.length < 2
    ? labels.join("")
    : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
};

/** What the picker knows of its languages; its own choice, structurally. */
export interface OcrLanguageOffer {
  installed: ReadonlySet<string>;
  status: WorkerStatus | null | undefined;
  offered: readonly OcrLanguage[];
  fromBrowser: readonly OcrLanguage[] | null;
}

/**
 * What the picker says about its languages, beyond the chips; "" for each
 * that has nothing to say.
 */
export function ocrLanguageNotes(
  { installed, status, offered, fromBrowser }: OcrLanguageOffer,
  query: string,
): { search: string; greyed: string; browser: string } {
  // Every pack the worker reports; the whole catalogue until it reports.
  const reported: readonly string[] = status?.ocr.available
    ? status.ocr.languages
    : OCR_LANGUAGE_CODES;
  /**
   * Where to read those this tool leaves out (the right-to-left ones, in the
   * tools that run OCR first), of the ones the server has.
   */
  const elsewhere = (codes: readonly OcrLanguage[]) => {
    const withheld = codes.filter(
      (code) => !offered.includes(code) && reported.includes(code),
    );
    return withheld.length > 0
      ? `OCR PDF reads ${listed(withheld)}. This tool does not: words written from right to left can come out of order here.`
      : "";
  };
  const found = OCR_LANGUAGE_CODES.filter((code) =>
    matchesOcrLanguage(code, query),
  );
  const missing = (fromBrowser ?? []).filter((code) => !installed.has(code));
  const absent = missing.filter((code) => !reported.includes(code));
  return {
    // An empty search: a language this tool leaves out is named, not denied.
    search: elsewhere(found),
    // On the page: a phone never shows the chip's hover title.
    greyed: found.some((code) => offered.includes(code) && !installed.has(code))
      ? "The greyed out languages are not installed on our OCR server right now."
      : "",
    browser: [
      // English is added to every browser's picks, so on its own it is the
      // default and not the browser's choice.
      fromBrowser?.some(
        (code) => code !== DEFAULT_OCR_LANGUAGE && installed.has(code),
      ) &&
        "Chosen from your browser's languages. Change them if the page is printed in others.",
      missing.length > 0 &&
        `Not picked from your browser's languages: ${listed(missing)}.`,
      absent.length > 0 &&
        `Our OCR server does not have ${listed(absent)} right now.`,
      elsewhere(missing),
    ]
      .filter(Boolean)
      .join(" "),
  };
}
