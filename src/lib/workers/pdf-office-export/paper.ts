/**
 * What can be seen on what (2026-12-27).
 *
 * A PDF paints its words over anything: a dark heading, a coloured band, a
 * picture. A Word page is white. A word whose colour cannot be seen on white
 * is therefore never written in it unless what it stands on is written too
 * (`./docx-shades`); until this day such a word was there and nobody saw it.
 */

export const PAPER = "FFFFFF";

/**
 * Two colours with less contrast than this look the same: 1 is none at all,
 * and black on white is 21 (WCAG 2.2, "contrast ratio"). On white that is
 * white itself, yellow and cream, and every grey paler than E7E7E7. The greys
 * that people print small print and watermarks in are darker (E6E6E6 is 1.248
 * and D9D9D9 1.41), and keep their colour.
 */
export const UNSEEN_CONTRAST = 1.24;

/**
 * Words with less contrast than this are hard to read (WCAG asks for 4.5, and
 * for 3 in large letters). It counts only for words that were easier to read
 * on what they stood on in the PDF ({@link isWorseOn}): the grey of a dark
 * page or of a footer's band. The same grey on white is written as it is.
 */
export const FAINT_CONTRAST = 2;

/** WCAG's relative luminance of RRGGBB. */
function luminance(color: string): number {
  const part = (at: number) => {
    const v = parseInt(color.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * part(0) + 0.7152 * part(2) + 0.0722 * part(4);
}

/** WCAG's contrast ratio of two RRGGBB colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** Is `color` too close to `ground` to be seen on it? */
export const isUnseen = (color: string, ground = PAPER) =>
  contrast(color, ground) < UNSEEN_CONTRAST;

/** Is `color`, easy to read on `was`, hard to read on `ground`? */
export const isWorseOn = (color: string, was: string, ground = PAPER) =>
  contrast(color, ground) < FAINT_CONTRAST &&
  contrast(color, was) >= FAINT_CONTRAST;
