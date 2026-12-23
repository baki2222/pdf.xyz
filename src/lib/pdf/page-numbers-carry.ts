import type { Numeral, NumberStyle } from "./page-numbers";
import type { StampPosition } from "./stamp";

/**
 * Where the next set of files carries on (audit page-numbers#4): kept when
 * someone presses "Number more files" under a finished run, and taken
 * by the editor or the batch the next files open in. In this tab's memory
 * only: a Bates prefix is typed text, and option memory never keeps that.
 */
export interface NumberingCarry {
  style: NumberStyle;
  prefix: string;
  digits: number;
  format: string;
  numeral: Numeral;
  facing: boolean;
  /** "Leave the cover unnumbered", as the run applied it. */
  skipCover: boolean;
  /** "Box behind the number": white and solid, the batch's and the editor's. */
  boxed: boolean;
  position: StampPosition;
  startAt: number;
}

let kept: NumberingCarry | null = null;

export function keepCarry(carry: NumberingCarry | null): void {
  kept = carry;
}

/** What the last run left, if it was asked for. Reading does not clear it. */
export function numberingCarry(): NumberingCarry | null {
  return kept;
}
