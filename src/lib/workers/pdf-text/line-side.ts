/**
 * Does a paragraph with words of both directions start at the right?
 * (2026-12-27)
 *
 * The side with more words is right for most, and wrong for a short line that
 * names something in the other script: "\u0627\u0644\u0628\u0631\u0646\u0627\u0645\u062c: Microsoft Word". The page
 * shows more. A sign between two scripts, or at a line's end, is drawn on the
 * side its paragraph runs to: the colon of that line stands at the left of its
 * Arabic word, and that of "Company: \u0634\u0631\u0643\u0629" at the right of the Latin one.
 * A line whose first and last words are of one script starts in it.
 */
import type { FlowLine } from "./parse";
import { readsFromLeft, readsFromRight } from "./reading-letters";

const SIGN = "[.,:;!?\\u060c\\u061b\\u061f\\u06d4]";
const SIGN_LEFT = new RegExp(`^${SIGN}+(?=.)`, "u");
const SIGN_RIGHT = new RegExp(`.${SIGN}$`, "u");
/** A full stop ends a sentence typed in either script: it tells no side. */
const STOP = /^\.|\.$/;
/** One word in the other script among more than this shows nothing. */
const FEW = 12;
/** Signs that may be drawn with their word outweigh so many times the words. */
const CLOSE = 3;

type Side = "right" | "left";
const sideOf = (text: string): Side | null =>
  readsFromRight(text) ? "right" : readsFromLeft(text) ? "left" : null;

/**
 * What the signs of one drawn line show: above 0 for a start at the right,
 * below for the left. `sure` counts signs that stand before their word as it is
 * read, which only the paragraph's side can do. A sign after its word may be
 * there because it was typed with it.
 */
function signsOf({ words }: FlowLine) {
  const sides = words.map(({ text }) => sideOf(text));
  let [sure, likely] = [0, 0];
  words.forEach(({ text }, i) => {
    const own = sides[i];
    if (!own) return;
    // Beside a number the sign may be the number's.
    const parts = (beside: number) =>
      sides[beside] === undefined ||
      (sides[beside] !== null && sides[beside] !== own);
    if (SIGN_LEFT.test(text) && parts(i - 1))
      if (own === "left") sure += 1;
      else if (!STOP.test(text)) likely += 1;
    if (SIGN_RIGHT.test(text) && parts(i + 1))
      if (own === "right") sure -= 1;
      else if (!STOP.test(text)) likely -= 1;
  });
  return { sure, likely };
}

/** The scripts of a line's words, from left to right. */
const scriptsOf = ({ words }: FlowLine) =>
  words.map(({ text }) => sideOf(text)).filter((side) => side !== null);

/**
 * The side of `lines`, which are one paragraph as it is drawn, with `right` and
 * `left` words of each direction. `page`: most of the page starts at the right.
 */
export function startsRight(
  lines: readonly FlowLine[],
  [right, left]: readonly [number, number],
  page: boolean,
): boolean {
  const most = right === left ? page : right > left;
  const [more, less] = [Math.max(right, left), Math.min(right, left)];
  if (less === 0 || more > FEW * less) return most;
  const signs = lines.map(signsOf);
  const sure = signs.reduce((sum, s) => sum + s.sure, 0);
  if (sure !== 0) return sure > 0;
  if (more > CLOSE * less) return most;
  // A line that starts and ends in one script starts in it; one that a
  // paragraph goes on from may end in any.
  const only = lines.length === 1 ? scriptsOf(lines[0]!) : [];
  if (only.length > 0 && only[0] === only.at(-1)) return only[0] === "right";
  const likely = signs.reduce((sum, s) => sum + s.likely, 0);
  if (likely !== 0) return likely > 0;
  // "\u0646\u0638\u0627\u0645 Windows 11 Pro": it starts in the script of the page.
  if (page && lines[0] && scriptsOf(lines[0]).at(-1) === "right") return true;
  return most;
}
