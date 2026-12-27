/**
 * PowerPoint to PDF's handout: what is offered and what it is called (audit
 * powerpoint-to-pdf#3, 2026-12-27). Several slides on each sheet of paper, as
 * PowerPoint's own print dialog makes under "Handouts": 1, 2, 3, 4, 6 or 9 to
 * a sheet, the three beside ruled lines to write on.
 *
 * The worker's job is not touched: the browser lays the finished PDF out
 * (`./deck-handout`). Plain data, so the tool page and the guide quote the
 * same words the panel shows.
 */

/** The slides on one sheet; 3 is the one with lines beside each slide. */
export const HANDOUT_COUNTS = [1, 2, 3, 4, 6, 9] as const;
export type HandoutCount = (typeof HANDOUT_COUNTS)[number];

/** The count whose sheet has ruled lines. */
export const HANDOUT_LINED_COUNT = 3 satisfies HandoutCount;

/** The papers offered, by the sheet maker's ids (`N_UP_SHEETS`). */
export const HANDOUT_PAPERS = ["a4", "letter"] as const;
export type HandoutPaper = (typeof HANDOUT_PAPERS)[number];

export interface DeckHandout {
  perSheet: HandoutCount;
  paper: HandoutPaper;
  /** Fill each row from the right; the lines go to the left of the slides. */
  rtl: boolean;
}

export const HANDOUT_LABEL = "Handout";
export const HANDOUT_NONE_LABEL = "No handout, one slide per page";
export const HANDOUT_PAPER_LABEL = "Handout paper";
export const HANDOUT_RTL_LABEL = "Right to left, for Arabic or Hebrew slides";

export function handoutCountLabel(count: HandoutCount): string {
  const slides = `${count} slide${count === 1 ? "" : "s"} per sheet`;
  return count === HANDOUT_LINED_COUNT
    ? `${slides}, with lines for notes`
    : slides;
}

/** Under the list while no handout is chosen. */
export const HANDOUT_HINT =
  "Puts several slides on each sheet of paper, to print and hand out.";

/** Under the list once one is. */
export const HANDOUT_CHOSEN_HINT =
  "Your browser lays the finished PDF out, with a thin border round each slide. Text stays text, but links do not work on the sheets.";
