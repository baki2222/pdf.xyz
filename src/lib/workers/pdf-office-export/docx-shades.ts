/**
 * What stands behind the words of a Word file (2026-12-27).
 *
 * THE RULE: a colour that cannot be seen on what is written behind it is never
 * written (`./paper`). The words are always there. In order:
 *
 *  1. THE GROUND COMES WITH THEM. In a drawn table that is the cell's own
 *     colour. In a table found by its words, a cell whose words all stand on
 *     one colour is shaded with it, and so are the cells of its row that are
 *     empty or whose words were not matched on the page. A paragraph on a band
 *     across the page is shaded whole, and so is a row of a table that is
 *     written as text with tabs.
 *     Words that stand on something smaller, a label's box or a marked word,
 *     are shaded alone.
 *  2. ELSE THEY ARE WRITTEN IN WORD'S OWN COLOUR, which is black on white and
 *     white on a dark shading. That is for words on a picture or a gradient,
 *     on a page that is dark all over, and for words nobody could see in the
 *     PDF either: white on white. Those are most often a mistake or a
 *     leftover, sometimes something hidden on purpose; a person who edits the
 *     file is best served by seeing all that is in it, and until this day they
 *     were in it unseen.
 *
 * The same is done for words that are hard to read on white and were not where
 * they stood, such as light grey on a dark band or a dark page. All others are
 * written as before, on white, unless they share the paragraph or the table
 * row of such words.
 */
import { coalesce, type DocxStyledRun } from "./docx-layout";
import type { DocxRunStyle } from "./docx-run-style";
import { contrast, FAINT_CONTRAST, isUnseen, isWorseOn, PAPER } from "./paper";

type Runs = readonly DocxStyledRun[];

/** Would a word in `ink` be lost, or harder to read than it was? */
const isLostOn = (style: DocxRunStyle, ink: string, behind: string) =>
  isUnseen(ink, behind) ||
  (style.pale === true && contrast(ink, behind) < FAINT_CONTRAST) ||
  (style.ground !== undefined && isWorseOn(ink, style.ground, behind));

const isLost = ({ text, style }: DocxStyledRun) =>
  style?.color !== undefined &&
  text.trim() !== "" &&
  isLostOn(style, style.color, PAPER);

/** What a word is drawn in, black where the PDF's colour is not known. */
const inkOf = (style: DocxRunStyle | null) => style?.color ?? "000000";

/** `style` for a word written on `behind`, null being what is not known. */
function writtenOn(
  style: DocxRunStyle | null,
  behind: string | null,
): DocxRunStyle | null {
  if (!style) return style;
  const { ground, band: _, pale: _p, ...plain } = style;
  const { color, ...uncoloured } = plain;
  if (!isLostOn(style, inkOf(style), behind ?? PAPER)) return plain;
  if (ground && ground !== behind && !isUnseen(inkOf(style), ground))
    return { ...plain, ground };
  return color ? uncoloured : plain;
}

function written(runs: Runs, behind: string | null): DocxStyledRun[] {
  const out = runs.map((r) => ({ ...r, style: writtenOn(r.style, behind) }));
  // Two words are one run again when only their ground told them apart.
  return runs.some((r) => r.style?.ground || r.style?.pale)
    ? coalesce(out)
    : out;
}

/**
 * The one colour all the words of `runs` stand on, when each can be seen on
 * it. A word our reader did not match has no colour of its own, so Word picks
 * one that is seen there. `band`: only one that goes on beside them.
 */
function oneGround(runs: Runs, band = false): string | undefined {
  let color: string | undefined;
  for (const { text, style } of runs) {
    if (!style || text.trim() === "") continue;
    const { ground } = style;
    if (!ground || (band && !style.band)) return undefined;
    if (color !== undefined && ground !== color) return undefined;
    if (isUnseen(inkOf(style), ground)) return undefined;
    color = ground;
  }
  return color;
}

/**
 * Words on many colours, most of them on no one colour: a gradient that is
 * drawn in strips. Shading the few that fit in one strip leaves patches.
 */
function isPatchy(runs: Runs): boolean {
  const lost = runs.filter(isLost);
  const grounds = new Set(lost.flatMap((r) => r.style?.ground ?? []));
  if (grounds.size < 2) return false;
  const letters = (of: Runs) => of.reduce((n, r) => n + r.text.length, 0);
  const without = lost.filter((r) => !r.style?.ground);
  return 2 * letters(without) > letters(lost);
}

const groundless = (run: DocxStyledRun): DocxStyledRun => {
  if (!run.style?.ground) return run;
  const { ground: _, ...style } = run.style;
  // Hard to read on white is still what it is.
  return { ...run, style: { ...style, ...(isLost(run) && { pale: true }) } };
};

/** The runs of a drawn table's cell; `fill` null: filled in no one colour. */
export const cellRuns = (
  runs: Runs,
  fill: string | null | undefined,
): DocxStyledRun[] => written(runs, fill === undefined ? PAPER : fill);

/** A paragraph's runs, cell by cell, and the band they stand on. */
export function shadedText(cells: readonly Runs[]): {
  runs: DocxStyledRun[][];
  shade?: string;
} {
  const runs = isPatchy(cells.flat())
    ? cells.map((cell) => cell.map(groundless))
    : cells;
  const all = runs.flat();
  // The heading of a table that is written as lines of text: one colour under
  // all of its cells is the row's.
  const isRow = runs.length > 1;
  const shade = all.some(isLost) ? oneGround(all, !isRow) : undefined;
  return {
    runs: runs.map((cell) => written(cell, shade ?? PAPER)),
    ...(shade ? { shade } : {}),
  };
}

/** A row of a table found by its words: each slot's runs, and its shading. */
export function shadedRow(slots: readonly (readonly Runs[] | null)[]): {
  slots: (DocxStyledRun[][] | null)[];
  fills?: (string | undefined)[];
} {
  const lost = slots.some((slot) => slot?.some((cell) => cell.some(isLost)));
  const own = slots.map((slot) =>
    lost && slot ? oneGround(slot.flat()) : undefined,
  );
  // Empty, or none of its words was matched on the page: it says nothing.
  const isSilent = slots.map((slot) =>
    (slot?.flat() ?? []).every((r) => !r.style || r.text.trim() === ""),
  );
  const filled = new Set(own.filter((_, k) => !isSilent[k]));
  const [only] = filled;
  const fills = own.map((fill, k) =>
    !isSilent[k] || filled.size > 1 ? fill : only,
  );
  return {
    slots: slots.map(
      (slot, k) =>
        slot?.map((cell) => written(cell, fills[k] ?? PAPER)) ?? null,
    ),
    ...(fills.some(Boolean) ? { fills } : {}),
  };
}
