/**
 * How a page draws a number that it holds in another order than it is read in
 * (2026-12-28).
 *
 * "2027-01-15" in Arabic text is drawn "15-01-2027" by one program and in one
 * place, and as it was typed in another. Word, Excel and PowerPoint each have a
 * rule of their own for the same letters, so our file says which way it goes.
 * That is told by the number's parts: a part is drawn from left to right, and
 * the parts follow each other from the right.
 */

import { readsFromRight } from "./reading-letters";

/** A letter that a number with signs may hold. */
const OF_NUMBER = /^[-+\u2212\u2010.,:/$€£₪%\u066a\u066b\u066c#±\p{Nd}]$/u;
const DIGIT = /\p{Nd}/u;
/** A sign that programs draw on either side: a stop or a colon is never one. */
const TURNS = /[-+\u2212\u2010/$€£₪%\u066a#±]/;
/** Longer than any number: a page can hold a word of thousands of signs, and
 * its parts are looked for again and again. */
const LONGEST = 40;

export interface NumberPart {
  text: string;
  /** It holds digits, not signs alone. */
  isNumber: boolean;
}

export interface DrawnNumber {
  /** Where the number is in its word. */
  from: number;
  to: number;
  /** In the order they are read, the first drawn furthest to the right. */
  parts: NumberPart[];
}

const isEnd = (letter: string) => DIGIT.test(letter) || TURNS.test(letter);
/** "INV-204" is one word from the left, and no number of ours. */
const hasLatin = (word: string) =>
  [...word].some((l) => /\p{L}/u.test(l) && !readsFromRight(l));

/** The number in a word, without a bracket or a full stop beside it. */
export function numberIn(word: string): { from: number; to: number } | null {
  let from = 0;
  let to = word.length;
  while (from < to && !isEnd(word[from]!)) from += 1;
  while (to > from && !isEnd(word[to - 1]!)) to -= 1;
  const letters = [...word.slice(from, to)];
  return letters.every((l) => OF_NUMBER.test(l)) &&
    letters.some((l) => DIGIT.test(l)) &&
    letters.some((l) => TURNS.test(l))
    ? { from, to }
    : null;
}

/**
 * The parts of the number in `word`, which the page draws as `drawn` from left
 * to right. Null for a word without a number that has a sign, and where the
 * one cannot be cut into parts that make the other.
 */
export function drawnNumber(word: string, drawn: string): DrawnNumber | null {
  if (word.length > LONGEST || drawn.length > LONGEST) return null;
  if (hasLatin(word)) return null;
  const own = numberIn(word);
  const seen = numberIn(drawn);
  if (!own || !seen) return null;
  let rest = word.slice(own.from, own.to);
  let left = drawn.slice(seen.from, seen.to);
  if (rest.length !== left.length) return null;
  const parts: NumberPart[] = [];
  while (rest !== "") {
    let length = rest.length;
    // "-01-" of a date reads the same from both ends: two parts with digits
    // that touch are no two parts.
    const afterNumber = parts.at(-1)?.isNumber === true;
    while (
      length > 0 &&
      (!left.endsWith(rest.slice(0, length)) ||
        (afterNumber && DIGIT.test(rest.slice(0, length))))
    )
      length -= 1;
    if (length === 0) return null;
    const text = rest.slice(0, length);
    parts.push({ text, isNumber: DIGIT.test(text) });
    rest = rest.slice(length);
    left = left.slice(0, left.length - length);
  }
  return { ...own, parts };
}
