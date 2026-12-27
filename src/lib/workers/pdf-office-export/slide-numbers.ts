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
 *   the text, and from the right in English.
 * - The shekel sign is a Hebrew letter to it, whatever the run says. Only the
 *   order of the letters moves it.
 */
import { numberIn } from "../pdf-text/drawn-numbers";
import type { DrawnLetter } from "../pdf-text/reading-letters";

const PERSIAN_DIGIT = /[\u06f0-\u06f9]/;
const DIGIT = /\p{Nd}/u;
/** Digits with one sign, before or after them. */
const SIGNED = /^(?:[-+\u2212]\p{Nd}+|\p{Nd}+[-+\u2212])$/u;
const SHEKEL = /^[-+\u2212]?(?:₪[\d.,]*\d|\d[\d.,]*₪)$/;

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
    if (text.some((t) => PERSIAN_DIGIT.test(t))) {
      // A minus before or after the number is at its other side in both.
      const isSigned = SIGNED.test(text.join(""));
      inEnglish.fill(chains.length > 1 && !isSigned, from, to);
    } else if (chains.length > 1 && !language.startsWith("ar"))
      for (const [start, end] of chains)
        inEnglish.fill(
          text.slice(start - from, end - from).some((t) => DIGIT.test(t)),
          start,
          end,
        );
  }
}

/** The shekel sign of each amount on the side of it where the page has it. */
export function withShekels<T extends DrawnLetter>(
  letters: readonly T[],
): readonly T[] {
  let out: T[] | undefined;
  for (const [from, to] of numbersIn(letters)) {
    const own = letters.slice(from, to);
    if (!SHEKEL.test(own.map((l) => l.text).join(""))) continue;
    const sheqel = own.find((l) => l.text === "₪")!;
    const signs = own[0]!.text === "₪" || DIGIT.test(own[0]!.text) ? 0 : 1;
    const number = own.slice(signs).filter((l) => l !== sheqel);
    const isRight = sheqel.x0 > number.at(-1)!.x0;
    out ??= [...letters];
    out.splice(
      from,
      to - from,
      ...own.slice(0, signs),
      ...(isRight ? [sheqel, ...number] : [...number, sheqel]),
    );
  }
  return out ?? letters;
}
