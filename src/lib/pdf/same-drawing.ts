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

/** The Latin schwa and the Cyrillic one, either way round. */
const SCHWA: Readonly<Record<string, string>> = {
  "\u0259": "\u04d9",
  "\u018f": "\u04d8",
  "\u04d9": "\u0259",
  "\u04d8": "\u018f",
};

/** The letter that is drawn like `letter`, or nothing. */
export const twinOf = (letter: string): string | undefined => SCHWA[letter];

/** Letters that {@link sameDrawing} takes for each other, one for one. */
const ALIKE = [
  "\u0259\u04d9",
  "\u018f\u04d8",
  "\u00b5\u03bc",
  "\u0163\u021b",
  "\u0162\u021a",
];

/**
 * A pattern for `letter` as a page may spell it. Whoever looks for a word finds
 * it by the letters the file means, and by those that the page has for them.
 */
export const spellingsOf = (letter: string): string | undefined => {
  const same = ALIKE.find((letters) => letters.includes(letter));
  return same && `[${same}]`;
};

/** `text` with one letter for those that look the same: the same length. */
export const oneSpelling = (text: string) =>
  text.replace(
    /[\u04d9\u04d8\u03bc\u021b\u021a]/g,
    (l) => ALIKE.find((letters) => letters[1] === l)![0]!,
  );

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

/** An i with something over it has no dot, in Latin and in Cyrillic. */
const DOTLESS =
  /[i\u0456](?=\p{M}*[\u0300-\u0315\u033d-\u0344\u0346\u034a-\u034c\u0350-\u0352\u0357\u035b])/gu;

/** What `text` looks like: its letters and its accents. */
const looksOf = (text: string) =>
  text
    .trim()
    .replace(/[\ufb00-\ufb06]/g, (l) => l.normalize("NFKD"))
    .normalize("NFD")
    .replace(DOTLESS, "\u0131")
    // The cedilla of a t is drawn as a comma.
    .replace(/(?<=t\p{M}*)\u0327/giu, "\u0326")
    .replace(/\u00b5/g, "\u03bc")
    .replace(/[\u04d9\u04d8]/g, (l) => LATIN[l]!);

/** A shape that the font has no letter for. */
const UNKNOWN = /[\0\ue000-\uefff\uf100-\uf8ff]+/u;

/** The letters of `text`, each with its accents. */
const unitsOf = (text: string) => looksOf(text).match(/\P{M}\p{M}*/gu) ?? [];

/** Is the letter `drawn` in `said`, which may have more accents? */
const isIn = (said: string, drawn: string) =>
  bareLetters(said) === bareLetters(drawn) &&
  [...drawn.slice(1)].every((accent) => said.includes(accent));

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
  const said = unitsOf(says.trim());
  let at = 0;
  return parts.every((part, i) => {
    const own = unitsOf(part);
    const isAt = (k: number) =>
      own.every((unit, n) => isIn(said[k + n] ?? "", unit));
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
    return others !== "" && /^\p{Script=Cyrillic}+$/u.test(others)
      ? word.replace(/[\u0259\u018f]/g, (l) => SCHWA[l]!)
      : word;
  });
}
