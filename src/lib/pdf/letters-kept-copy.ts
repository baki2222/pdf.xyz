/**
 * What a visitor is told of the text in a PDF that Ghostscript rewrote
 * (Compress PDF's Grayscale switch, on the Grayscale PDF page and its guide).
 *
 * Until 2026-12-27 these places said to check that the text can still be
 * selected, because Ghostscript wrote wrong letters into the copy for
 * ligatures and most alphabets but Latin. The worker now puts the original's
 * back (`@/lib/workers/text-layer/restore-letters`) and proves it at start-up (`lettersKept`).
 */
export const TEXT_STAYS_TEXT =
  "so its text stays text you can select, search and copy";
