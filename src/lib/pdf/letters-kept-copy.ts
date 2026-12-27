/**
 * What a visitor is told of the text in a PDF that Ghostscript rewrote
 * (Compress PDF's Grayscale switch, on the Grayscale PDF page and its guide).
 *
 * Ghostscript writes wrong letters into the copy for ligatures and most
 * alphabets but Latin. Since 2026-12-27 the worker puts the original's back
 * (`@/lib/workers/text-layer/restore-letters`) and proves it at start-up
 * (`lettersKept`). The advice to try a few words stays, for what that does not
 * reach: a font it cannot be certain of keeps Ghostscript's letters, and the
 * notes a browser's print leaves for Indic text (`/ActualText`) are dropped,
 * so that some readers give another order of vowel signs.
 */
export const TEXT_STAYS_SELECTABLE =
  "so text you could select in the original stays selectable. If you need to search or copy it, try a few words in the gray copy first, above all in Bengali, Hindi and other Indic scripts";
