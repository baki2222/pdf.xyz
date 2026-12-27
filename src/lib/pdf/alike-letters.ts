/**
 * Letters that most fonts draw the same, for whoever looks for a word: found by
 * the one a page has and by the one that was meant (2026-12-27). A module of its
 * own, for the search in PDF Viewer and Compare PDF loads no more than this.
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

/** Letters that `./same-drawing` takes for each other, one for one. */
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
