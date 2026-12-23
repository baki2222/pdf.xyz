/**
 * What the OCR language picker's "Find a language" field searches (audit
 * platform#7, 2026-12-23): the English name, the language's own name, and its
 * code. A chunk of its own, asked for when the field is first focused: the
 * names are over a kilobyte that every OCR page would pay for before anybody
 * searches. Until it arrives, or if it never does, the field searches the
 * English names. The `Record` type refuses a language without a name.
 */
import { OCR_LANGUAGES, type OcrLanguage } from "./ocr";

/** Each language's own name, and other names people type for it. */
export const OCR_LANGUAGE_NAMES: Record<OcrLanguage, string> = {
  eng: "",
  spa: "Español Castellano",
  fra: "Français",
  deu: "Deutsch",
  ita: "Italiano",
  por: "Português",
  nld: "Nederlands Flemish Vlaams",
  rus: "Русский",
  ukr: "Українська",
  pol: "Polski",
  swe: "Svenska",
  tur: "Türkçe",
  chi_sim: "中文 简体 Mandarin",
  jpn: "日本語",
  kor: "한국어",
  vie: "Tiếng Việt",
  ind: "Bahasa Indonesia",
  tha: "ไทย",
  ara: "العربية",
  hin: "हिन्दी",
  ben: "বাংলা Bangla",
  chi_tra: "中文 繁體 Mandarin",
  ell: "Ελληνικά",
  heb: "עברית",
  fas: "فارسی Farsi",
  urd: "اردو",
  mar: "मराठी",
  nep: "नेपाली",
  guj: "ગુજરાતી",
  tam: "தமிழ்",
  tel: "తెలుగు",
  msa: "Bahasa Melayu",
  fil: "Tagalog",
  swa: "Kiswahili",
  ces: "Čeština",
  ron: "Română Moldovan",
  hun: "Magyar",
  dan: "Dansk",
  nor: "Norsk Bokmål",
  fin: "Suomi",
  cat: "Català Valencian",
  bul: "Български",
  srp: "Српски",
  aze: "Azərbaycan Azeri",
  kaz: "Қазақ",
  uzb: "Oʻzbek O'zbek",
  tgk: "Тоҷикӣ",
  kmr: "Kurdî",
  pus: "پښتو",
  snd: "سنڌي",
  uig: "ئۇيغۇرچە Uighur",
  asm: "অসমীয়া",
  ori: "ଓଡ଼ିଆ Oriya",
  kan: "ಕನ್ನಡ",
  mal: "മലയാളം",
  sin: "සිංහල Sinhalese",
  khm: "ខ្មែរ Cambodian",
  mya: "မြန်မာ Myanmar",
  jav: "Basa Jawa",
  sun: "Basa Sunda",
  ceb: "Bisaya Visayan",
  amh: "አማርኛ",
  yor: "Yorùbá",
  afr: "",
  hat: "Kreyòl ayisyen",
};

/** Lower case, accents off, so "cestina" finds Čeština. */
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .trim();

/** Does `query` start a word of the language's names, or its code? */
export function matchesOcrLanguage(code: OcrLanguage, query: string): boolean {
  const wanted = fold(query);
  if (wanted === "") return true;
  const label = OCR_LANGUAGES.find((l) => l.code === code)?.label ?? "";
  // A space before every word: a match starts one, so "man" finds Mandarin
  // and not German.
  const names = ` ${fold(`${label} ${OCR_LANGUAGE_NAMES[code]} ${code}`).replace(/[()_]/g, " ")}`;
  return names.includes(` ${wanted.replace(/[()_]/g, " ").trim()}`);
}
