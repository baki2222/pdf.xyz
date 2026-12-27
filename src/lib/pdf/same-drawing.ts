/**
 * Letters that share a drawing, and letters whose accent is drawn apart
 * (2026-12-27).
 *
 * A font has one shape for the Latin and the Cyrillic schwa, and may set an
 * accented letter from two shapes. A PDF then names a shape after one letter,
 * and says beside it, in its /ActualText, which one was meant. That is the
 * file's word and not what the page shows, so it is believed only where both
 * would look the same.
 */
import { twinOf } from "./alike-letters";

const LATIN: Readonly<Record<string, string>> = {
  "\u0131": "i",
  "\u0456": "i",
  "\u04d9": "\u0259",
  "\u04d8": "\u018f",
};

/**
 * A text without what two readers of one page may differ in: compatibility
 * forms unfolded (a ligature is its letters), no white space or soft hyphen,
 * no accent, and one letter for those that share a drawing. PDF to Word finds
 * a word of poppler's in pdf.js's by it: its place tells it from one that
 * differs by an accent.
 */
export function bareLetters(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\s\u00ad\u0300-\u036f]+/gu, "")
    .replace(/[\u0131\u0456\u04d9\u04d8]/g, (l) => LATIN[l]!)
    .normalize("NFC");
}

/** The accents that stand over a letter. */
const OVER =
  /[\u0300-\u0315\u033d-\u0344\u0346\u034a-\u034c\u0350-\u0352\u0357\u035b]/u;

/** A letter with its accents, as it is drawn. */
const accented = (unit: string) =>
  /^t/i.test(unit)
    ? // The cedilla of a t is drawn as a comma.
      unit.replace(/\u0327/g, "\u0326")
    : // An i with something over it has no dot, in Latin and in Cyrillic.
      OVER.test(unit)
      ? `\u0131${unit.slice(1)}`
      : unit;

/** What `text` looks like: its letters and its accents. */
const looksOf = (text: string) =>
  text
    .trim()
    .replace(/[\ufb00-\ufb06]/g, (l) => l.normalize("NFKD"))
    .normalize("NFD")
    .replace(/[i\u0456tT]\p{M}+/gu, accented)
    .replace(/\u00b5/g, "\u03bc")
    .replace(/[\u04d9\u04d8]/g, (l) => LATIN[l]!);

/** A shape that the font has no letter for. */
const UNKNOWN = /[\0\ue000-\uefff\uf100-\uf8ff]/u;

/** A letter with its accents, and what it is without them. */
interface Unit {
  accents: readonly string[];
  bare: string;
}

/** The letters of `text`. */
const unitsOf = (text: string) =>
  (looksOf(text).match(/\P{M}\p{M}*/gu) ?? []).map((unit): Unit => ({
    accents: [...unit].slice(1),
    bare: bareLetters(unit),
  }));

/** Is the letter `drawn` in `said`, which may have more accents? */
const isIn = (said: Unit | undefined, drawn: Unit) =>
  said?.bare === drawn.bare &&
  drawn.accents.every((accent) => said.accents.includes(accent));

/**
 * With a shape that has no letter, no longer texts than this are compared: each
 * place in the one is tried for each part of the other. A line has fewer.
 */
const LONGEST = 512;

/**
 * Would `says` look like `drawn`? With a shape in it that has no letter, only
 * the letters beside that shape can be asked: they are in `says`, in their
 * order and with the accents they have, and what is left of it may be that
 * shape.
 */
export function sameDrawing(says: string, drawn: string): boolean {
  const parts = drawn.trim().split(UNKNOWN);
  if (parts.length === 1)
    return !/\s/u.test(says.trim()) && looksOf(says) === looksOf(drawn);
  if (Math.max(says.length, drawn.length) > LONGEST) return false;
  const said = unitsOf(says.trim());
  let at = 0;
  return parts.every((part, i) => {
    const own = unitsOf(part);
    const isAt = (k: number) => own.every((unit, n) => isIn(said[k + n], unit));
    const end = said.length - own.length;
    // The first stands at the start, the last at the end.
    let k = i === parts.length - 1 ? Math.max(at, end) : at;
    if (i > 0) while (k < end && !isAt(k)) k++;
    if (k > end || !isAt(k)) return false;
    at = k + own.length;
    return true;
  });
}

/** A run of letters with their accents. */
const WORD = /[\p{L}\p{M}]+/gu;

/**
 * `text` with the Cyrillic schwa for the Latin one in each word whose other
 * letters are all Cyrillic: no word mixes the two. The same length.
 */
export function cyrillicSchwas(text: string): string {
  return text.replace(WORD, (word) => {
    const others = word.replace(/[\u0259\u018f\p{M}]/gu, "");
    return others !== "" && !/\P{Script=Cyrillic}/u.test(others)
      ? word.replace(/[\u0259\u018f]/g, (l) => twinOf(l)!)
      : word;
  });
}
