/**
 * Numbers on a slide whose text reads from the right, drawn as the page draws
 * them (2026-12-28).
 *
 * PowerPoint draws the same number another way by the language of its run and
 * by its digits (measured in PowerPoint 16):
 *
 * - "2027-01-15" in English stands as it is written; with its digits in
 *   English and its signs in the language of the text, its parts follow each
 *   other from the right in every language and place.
 * - Persian digits are the other way about: from the left in the language of
 *   the text, and from the right in English, a time at its colon as well. So
 *   there the signs that turn a number are in English, and its digits not.
 * - The shekel sign is a Hebrew letter to it, whatever the run says. Only the
 *   order of the letters moves it.
 * - So it is with the percent sign of Arabic digits, always at their left.
 */
import { numberIn } from "../pdf-text/drawn-numbers";
import type { DrawnLetter } from "../pdf-text/reading-letters";

const PERSIAN_DIGIT = /[\u06f0-\u06f9]/;
const DIGIT = /\p{Nd}/u;
/** Digits with one sign, before or after them. */
const SIGNED = /^(?:[-+\u2212]\p{Nd}+|\p{Nd}+[-+\u2212])$/u;
const SHEKEL = /^[-+\u2212]?(?:₪[\d.,]*\d|\d[\d.,]*₪)$/;
const ARABIC_PERCENT =
  /^[\u0660-\u0669][\u0660-\u0669\u066b\u066c.,]*[%\u066a]$/;
/** The sign of such an amount. */
const MOVED = /^[₪%\u066a]$/;

/** The numbers with signs among `letters`, as from and to. */
function* numbersIn(
  letters: readonly DrawnLetter[],
): Generator<[number, number]> {
  for (let start = 0; start < letters.length; start++) {
    if (letters[start]!.kind === "space") continue;
    let end = start + 1;
    while (end < letters.length && letters[end]!.kind !== "space") end += 1;
    const word = letters.slice(start, end);
    const found = numberIn(
      word.map((l) => (l.text.length === 1 ? l.text : "x")).join(""),
    );
    if (found) yield [start + found.from, start + found.to];
    start = end;
  }
}

/** Where the letters from `from` to `to` start anew at the left of the last. */
function chainsOf(
  letters: readonly DrawnLetter[],
  from: number,
  to: number,
): [number, number][] {
  const out: [number, number][] = [];
  for (let i = from; i < to; i++)
    if (i > from && letters[i]!.x0 > letters[i - 1]!.x0) out.at(-1)![1] = i + 1;
    else out.push([i, i + 1]);
  return out;
}

/**
 * Sets in `inEnglish` which letters of a number are in a run in English, for
 * one that PowerPoint would draw otherwise than the page. `letters` are a line
 * from the right in reading order. Arabic turns a number by itself.
 */
export function markNumbers(
  letters: readonly DrawnLetter[],
  inEnglish: boolean[],
  language: string,
): void {
  for (const [from, to] of numbersIn(letters)) {
    const chains = chainsOf(letters, from, to);
    const text = letters.slice(from, to).map((l) => l.text);
    const hasDigit = (start: number, end: number) =>
      letters.slice(start, end).some((l) => DIGIT.test(l.text));
    if (text.some((t) => PERSIAN_DIGIT.test(t))) {
      // A minus before or after the number is at its other side in both.
      const isTurned = chains.length > 1 && !SIGNED.test(text.join(""));
      for (const [start, end] of chains)
        inEnglish.fill(isTurned && !hasDigit(start, end), start, end);
    } else if (chains.length > 1 && !language.startsWith("ar"))
      for (const [start, end] of chains)
        inEnglish.fill(hasDigit(start, end), start, end);
  }
}

/**
 * The shekel sign of each amount, and the percent sign of one in Arabic digits,
 * on the side of it where the page has it.
 */
export function withMovedSigns<T extends DrawnLetter>(
  letters: readonly T[],
): readonly T[] {
  let out: T[] | undefined;
  for (const [from, to] of numbersIn(letters)) {
    const own = letters.slice(from, to);
    const text = own.map((l) => l.text).join("");
    if (!SHEKEL.test(text) && !ARABIC_PERCENT.test(text)) continue;
    const sign = own.find((l) => MOVED.test(l.text))!;
    const signs = own[0] === sign || DIGIT.test(own[0]!.text) ? 0 : 1;
    const number = own.slice(signs).filter((l) => l !== sign);
    const isRight = sign.x0 > number.at(-1)!.x0;
    out ??= [...letters];
    out.splice(
      from,
      to - from,
      ...own.slice(0, signs),
      ...(isRight ? [sign, ...number] : [...number, sign]),
    );
  }
  return out ?? letters;
}
