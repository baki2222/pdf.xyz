/** Text that pdf.js gives and that is not what stands on the page. */

/** What pdf.js gives for a shape without a letter. */
export const UNNAMED = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\ufffd]/u;

/**
 * A vowel sign that is drawn to the left of its letter and read after it, where
 * it cannot be read: at the start of a word or after another sign. Before it
 * may stand a letter, its nukta, a Burmese medial, or one of the Khmer signs
 * that are written between a letter and its vowel ("ប៉េង").
 */
const MISPLACED =
  /(?:^|[^\p{L}\u093c\u09bc\u0a3c\u0abc\u0b3c\u103b-\u103e\u17c9\u17ca\u17cc\u17cd])[\u093f\u09bf\u09c7\u09c8\u0a3f\u0abf\u0b47\u0b48\u0bc6-\u0bc8\u0d46-\u0d48\u0dd9-\u0ddb\u1031\u17c1-\u17c3]/u;

/** The words of `text` with such a sign where it cannot be read. */
export const misplacedIn = (text: string) =>
  text
    .replace(/\p{Cf}/gu, "")
    .split(/\s+/u)
    .filter((word) => MISPLACED.test(word));
