/**
 * What Ghostscript 10.00.0's pdfwrite writes for the letters of a glyph.
 *
 * A font's `/ToUnicode` table says which letters each code of a page stands
 * for; copying, searching and reading aloud all use it. pdfwrite reads the
 * original's table and writes its own, and gets the values wrong: Bengali
 * MA (09AE) in a range comes out as 00AF, "fi" (0066 0069) as 6600 6900.
 *
 * The damage is a function of the original value, stated here from the
 * tables of 366 files side by side (2026-12-27: all 9,822 values that
 * have an original are what this says). That is what makes a repair safe: a
 * table whose every value is the damaged form of the original's belongs to
 * that original, and one that is not is left alone
 * (`./restore-letters`).
 */

/** How a table gives a value: for one code, or for the start of a range. */
export type ValueIn = "char" | "range";

const hex = (n: number, digits: number) => n.toString(16).padStart(digits, "0");

/**
 * The letters Ghostscript writes, as the hex of UTF-16BE, for a value of
 * `bytes`; `offset` is the code's place in its range.
 */
export function ghostscriptLetters(
  bytes: readonly number[],
  how: ValueIn,
  offset = 0,
): string {
  // In a range every byte lands on the same place, and the rest counts on.
  if (how === "range")
    return hex((bytes.reduce((a, b) => a | b, 0) + offset) & 0xffff, 4);
  // For one code, each four bytes from the end are added into one number.
  let sum = 0;
  for (let end = bytes.length; end > 0; end -= 4) {
    let part = 0;
    for (const byte of bytes.slice(Math.max(0, end - 4), end))
      part = part * 256 + byte;
    sum = (sum + part) % 2 ** 32;
  }
  if (sum <= 0xffff) return hex(sum, 4);
  // Its bytes are then written again without a leading zero byte, or, when
  // all four are there, with the second in the place of the third.
  if (sum <= 0xffffff) return `${hex(sum, 6)}00`;
  const [a, b, , d] = [24, 16, 8, 0].map((shift) => (sum >>> shift) & 0xff);
  return hex(a!, 2) + hex(b!, 2) + hex(b!, 2) + hex(d!, 2);
}
