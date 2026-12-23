/**
 * PDF to TIFF's Black & white: did a coloured or shaded AREA turn black?
 * Dark text on such an area is gone, black on black, and a page less than
 * half black says nothing else about it (review of lane w7-tiff,
 * 2026-12-23: turquoise, bright green, pink and orange highlighter all fell
 * below the cut and took their text with them, with no note).
 *
 * The page is read in squares of {@link CELL_PT}. A square counts when it is
 * black all over after the cut and mostly was not dark before it. Grey text
 * and thin rules never fill one: their squares keep some white paper.
 */

/** A square's side in points: a 12 pt line's highlight always holds one. */
const CELL_PT = 6;

/**
 * Below this brightness an area is dark already: black text on it was hard
 * to read before the cut (dark blue, a black header).
 */
const DARK = 100;

/**
 * How many squares: a highlight 12 pt high and an inch (72 pt) wide. A small
 * coloured icon stays unmentioned.
 */
const MIN_CELLS = 12;

export function areaTurnedBlack(
  plane: Uint8Array,
  width: number,
  height: number,
  cut: number,
  dpi: number,
): boolean {
  const cell = Math.max(2, Math.round((CELL_PT * dpi) / 72));
  const enough = (cell * cell) / 2;
  let found = 0;
  for (let top = 0; top + cell <= height; top += cell)
    next: for (let left = 0; left + cell <= width; left += cell) {
      let mid = 0;
      for (let y = top; y < top + cell; y++) {
        const row = y * width;
        for (let p = row + left; p < row + left + cell; p++) {
          const v = plane[p]!;
          if (v >= cut) continue next;
          if (v >= DARK) mid++;
        }
      }
      if (mid > enough && ++found >= MIN_CELLS) return true;
    }
  return false;
}
