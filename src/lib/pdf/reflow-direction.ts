/**
 * What a browser and an e-reader are told of text that is written from the
 * right (2026-12-27), for PDF to HTML and PDF to EPUB.
 */
import {
  arabicLanguage,
  startsAtRight,
} from "@/lib/workers/pdf-office-export/docx-direction";

const RIGHT =
  "\\p{Script=Hebrew}\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Thaana}\\p{Script=Nko}";
const FROM_THE_RIGHT = new RegExp(`(?=\\p{L})[${RIGHT}]`, "gu");
const LETTER = /\p{L}/gu;
const HEBREW = /\p{Script=Hebrew}/u;
const ARABIC = /\p{Script=Arabic}/u;

const countOf = (text: string, what: RegExp) => text.match(what)?.length ?? 0;

/**
 * The language that letters written from the right show, or null. Without a
 * country: Arabic letters do not say one.
 */
export function languageShown(text: string): string | null {
  if (!isMostlyFromTheRight(text)) return null;
  if (HEBREW.test(text)) return ARABIC.test(text) ? null : "he";
  return arabicLanguage(text)?.slice(0, 2) ?? null;
}

/** Is most of a document in letters written from the right? */
export const isMostlyFromTheRight = (text: string): boolean =>
  countOf(text, FROM_THE_RIGHT) * 2 > countOf(text, LETTER);

/** Is `text` a line, a cell or a paragraph that starts at the right? */
export function readsFromTheRight(text: string, documentDoes: boolean) {
  return startsAtRight(text, { fromRight: documentDoes });
}

/** Letters, and none that are written from the right. */
export const isFromTheLeft = (text: string): boolean =>
  countOf(text, LETTER) > 0 && countOf(text, FROM_THE_RIGHT) === 0;

/**
 * Numbers that a browser turns round in a line from the right: one with a
 * sign or a currency in front (-120.50, +966 11 234 5678), and one in groups
 * (2027-01-15, 03-1234567, (02) 654-3210). "5-7" and 15/01/2027 are left as
 * they are: the first is a span, read from the right like the words round it,
 * and the second stays whole.
 */
const TURNED = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[
    // A sign, a currency, or both.
    "(?:[-+\\u2212][$€£₪]?|[$€£₪])\\p{Nd}[\\p{Nd}.,\\u066b\\u066c]*(?:[- ]\\p{Nd}+)*",
    "\\p{Nd}+(?:[- ]\\p{Nd}+){2,}",
    // An area code: 03-1234567, (02) 654-3210.
    "0\\p{Nd}+-\\p{Nd}+",
    "\\(\\p{Nd}{1,4}\\) ?\\p{Nd}+(?:[- ]\\p{Nd}+)+",
  ].join("|")})(?![\\p{L}\\p{N}])`,
  "gu",
);

/** `text` in pieces; the ones that have to be kept from left to right say so. */
export function numbersApart(text: string): { text: string; keep: boolean }[] {
  const out: { text: string; keep: boolean }[] = [];
  let at = 0;
  for (const { 0: number, index } of text.matchAll(TURNED)) {
    // The end of a sentence is not the number's.
    const own = number.replace(/[.,]+$/, "");
    if (index > at) out.push({ text: text.slice(at, index), keep: false });
    out.push({ text: own, keep: true });
    at = index + own.length;
  }
  if (at < text.length) out.push({ text: text.slice(at), keep: false });
  return out;
}
