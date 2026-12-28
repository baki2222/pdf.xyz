/**
 * Numbers at the two ends of a line that reads from the right (2026-12-28).
 *
 * A number is drawn by what stands before it. "2027-01-15" at the start of an
 * Arabic paragraph runs from left to right; after an Arabic word its parts run
 * from the right. A minus typed before the last number of a line is drawn at
 * its right, where the line's own words are.
 *
 * One definition for both readers: the browser's (`../../pdf/right-to-left-cell`)
 * and the worker's (`./reading-side`, `../pdf-office-export/right-to-left-lines`).
 *
 * Not every program draws by that rule. Word turns a date at the start of an
 * Arabic paragraph as well, so the same picture, "15-01-2027", is one date from
 * Word and another from a browser. The page cannot show which it is, and the
 * name of the program that made the file can ({@link drawsByUnicode}).
 */
import type { DrawnLetter } from "./reading-letters";

/** A letter that may hold a sign kept from joining two numbers. */
export interface NumberLetter extends DrawnLetter {
  /** The sign it is, while it is kept from joining two numbers. */
  joint?: string;
}

/** Where a line of a paragraph stands in it. */
export interface NumberSide {
  /** Its line has Arabic letters. */
  arabic: boolean;
  /** Its first word starts a paragraph: no line above goes on into it. */
  starts?: boolean;
  /** Its paragraph goes on in the line below. */
  wraps?: boolean;
}

/** What Chrome (and all that prints through it) and LibreOffice write. */
const BY_UNICODE = /^(?:Skia\/PDF|LibreOffice)\b/;

/**
 * Does the program that wrote this Producer draw a number at the start of an
 * Arabic paragraph as Unicode has it? Those named here were measured. A file
 * that names no program, or another, is read as one from Word.
 */
export const drawsByUnicode = (producer: string | undefined) =>
  producer !== undefined && BY_UNICODE.test(producer);

const NO_JOINT = "\u0000";
/** `letter` as a sign that joins nothing. */
export const apart = <T extends NumberLetter>(letter: T): T => ({
  ...letter,
  text: NO_JOINT,
  joint: letter.text,
});
/** The letter it was. */
export const withJoint = <T extends NumberLetter>(letter: T): T =>
  letter.joint ? { ...letter, text: letter.joint } : letter;

/** The digits that are drawn as European ones: Persian ones are too. */
const PLAIN_DIGIT = /^[0-9\u06f0-\u06f9]$/;
/** What goes with a number that it touches, on either side. */
const WITH_NUMBER = /^[$€£₪%\u066a#±]$/;
const IN_NUMBER = /^[-+.,:/]$/;
const NUMBER_ALONE = /^[-+\u2212.,:/$€£₪%\u066a#±0-9\u06f0-\u06f9]+$/;

/**
 * `letters` with the signs that one number has in it read as digits: they stay
 * where they are drawn. At the start of an Arabic paragraph those are all the
 * signs between two digits, so "2027-01-15" there is no "15-01-2027"; after an
 * Arabic word, and where a line goes on from the one above, a hyphen parts the
 * two. In Hebrew only "#45" and "±5" need it: the rest is one number anyway.
 */
export function withWholeNumbers<T extends DrawnLetter>(
  letters: readonly T[],
  { arabic, starts }: NumberSide,
): T[] {
  const isDigit = (l: T | undefined) => PLAIN_DIGIT.test(l?.text ?? "");
  const out = [...letters];
  const take = (i: number) => (out[i] = { ...letters[i]!, kind: "digit" });
  if (!arabic) {
    letters.forEach((l, i) => {
      if (/^[#±]$/.test(l.text) && isDigit(letters[i + 1])) take(i);
    });
    return out;
  }
  let from = letters.length;
  while (from > 0 && letters[from - 1]!.kind !== "space") from -= 1;
  const word = letters.slice(from);
  if (!starts || !NUMBER_ALONE.test(word.map((l) => l.text).join("")))
    return out;
  let first = letters.length;
  let last = -1;
  for (let i = from; i < letters.length; i++) {
    if (!isDigit(letters[i])) continue;
    first = Math.min(first, i);
    last = i;
  }
  if (last < 0) return out;
  while (first > from && WITH_NUMBER.test(letters[first - 1]!.text)) first -= 1;
  while (WITH_NUMBER.test(letters[last + 1]?.text ?? "")) last += 1;
  for (let i = first; i <= last; i++)
    if (WITH_NUMBER.test(letters[i]!.text) || IN_NUMBER.test(letters[i]!.text))
      take(i);
  return out;
}

/** "500-" at the left end of a line, and what comes after it. */
const SIGNED_AT_END = /^[$€£₪]?\p{Nd}[\p{Nd}.,:/]*[%$€£₪]?[-+\u2212](?= )/u;

/**
 * The sign at the right of the last number of a line was typed before it: one
 * typed after it is drawn at its left. Only a Hebrew line that broke at a
 * hyphen, "03-" and the rest below, is drawn so too.
 */
export function withLastSign<T extends NumberLetter>(
  letters: readonly T[],
  { arabic, wraps }: NumberSide,
): readonly T[] {
  if (!arabic && wraps) return letters;
  const text = letters.map((l) => (l.text.length === 1 ? l.text : "x"));
  const sign = (SIGNED_AT_END.exec(text.join(""))?.[0].length ?? 0) - 1;
  return sign < 0
    ? letters
    : letters.map((l, i) => (i === sign ? apart(l) : l));
}

/** An amount with its sign in front, as it is read: "-1,200.00", "-Rs120". */
const SIGNED =
  /^[-+\u2212](?:[A-Za-z]{1,3}\.?)?[\p{Nd}$€£₪][^\p{L}]*[\p{Nd}%]$/u;
/** One by itself in its cell, its sign at the side the cell starts at. */
const SIGN_AT_START = /^[\p{Nd}$€£₪][^\p{L}\s]*[-+\u2212]$/u;

/**
 * An amount with a sign, by itself in a cell: is it read as it is drawn, or
 * with its sign first? Null for anything else.
 */
export const signedAlone = (drawn: string): "asDrawn" | "signFirst" | null =>
  SIGNED.test(drawn)
    ? "asDrawn"
    : SIGN_AT_START.test(drawn)
      ? "signFirst"
      : null;

/** A gap that is a space, in ems. */
const SPACE = 0.1;
/** A line narrower than this, in ems, is not one that filled its paragraph. */
const FULL_LINE = 20;
/** One in a narrow column is, where more lines say so. */
const NARROW_LINE = 12;
const LINES_TO_A_COLUMN = 3;

/**
 * Does the paragraph go on from the line drawn from `x0` to `x1` into the next
 * one? It does when the first word there, `word` wide, had no room left on it;
 * `edge` is how far left any line of the paragraph goes.
 */
export const goesOn = (
  { x0, x1, em }: { x0: number; x1: number; em: number },
  word: number,
  edge: number,
  full = FULL_LINE,
) => x1 - x0 >= full * em && x0 - edge < word + SPACE * em;

/** A line that starts at the right, as {@link paragraphPlaces} takes it. */
export interface PlacedLine {
  x0: number;
  x1: number;
  /** Where it stands down the page. */
  base: number;
  em: number;
  /** How wide its first word is, the one furthest to the right. */
  word: number;
  /** That word has a digit. */
  isNumbered: boolean;
}

/** Lines of one paragraph are no further apart than this, in ems. */
export const NEXT_LINE_EM = 2.2;
/** And start this near each other. */
export const SAME_EDGE_EM = 0.3;
/** Two sizes this near are one, but for rounding. */
const SAME_EM = 0.05;

/**
 * Which of a page's lines starts a paragraph and which goes on below, in the
 * order they were given. A reader has the lines of one paragraph in several
 * blocks or in one, so this looks at where they stand alone: one below the
 * other, starting at one edge, in one size. In a narrow column a list
 * looks like a paragraph, so there every line but the last must be full, and
 * not each start with a number. `spend` counts the looks.
 */
export function paragraphPlaces(
  lines: readonly PlacedLine[],
  spend: (steps: number) => void,
): { starts: boolean; wraps: boolean }[] {
  const out = lines.map(() => ({ starts: true, wraps: false }));
  const down = lines.map((_, i) => i);
  down.sort((a, b) => lines[a]!.base - lines[b]!.base);
  const above = new Map<number, number>();
  /** How far left the lines go that stand one below the other. */
  const edges = new Map<
    number,
    { x0: number; lines: number; isColumn: boolean; numbered: number }
  >();
  /** The last line so far that starts at each point across the page. */
  const last = new Map<number, number>();
  for (const i of down) {
    const { x0, x1, base, em, isNumbered } = lines[i]!;
    const room = SAME_EDGE_EM * em;
    const numbered = isNumbered ? 1 : 0;
    edges.set(i, { x0, lines: 1, isColumn: true, numbered });
    for (let x = Math.round(x1 - room); x <= Math.round(x1 + room); x++) {
      spend(1);
      const k = last.get(x);
      if (k === undefined) continue;
      const other = lines[k]!;
      const apart = base - other.base;
      if (Math.abs(other.em - em) > SAME_EM * em) continue;
      if (apart < em / 2 || apart > NEXT_LINE_EM * em) continue;
      const edge = edges.get(k)!;
      edge.x0 = Math.min(edge.x0, x0);
      edge.lines += 1;
      edge.numbered += numbered;
      edges.set(i, edge);
      above.set(i, k);
      break;
    }
    last.set(Math.round(x1), i);
  }
  const isFull = (i: number, k: number, full: number) =>
    goesOn(lines[k]!, lines[i]!.word, edges.get(i)!.x0, full);
  for (const [i, k] of above)
    if (!isFull(i, k, NARROW_LINE)) edges.get(i)!.isColumn = false;
  for (const [i, k] of above) {
    const edge = edges.get(i)!;
    const isColumn =
      edge.isColumn &&
      edge.lines >= LINES_TO_A_COLUMN &&
      edge.numbered < edge.lines;
    if (!isFull(i, k, isColumn ? NARROW_LINE : FULL_LINE)) continue;
    out[i]!.starts = false;
    out[k]!.wraps = true;
  }
  return out;
}
