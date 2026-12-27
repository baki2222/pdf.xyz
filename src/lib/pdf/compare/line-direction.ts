/**
 * The side each line of a comparison starts from, for the list of changes and
 * the HTML download (2026-12-28). Each line has its own: the side that more of
 * its words are written from, and for a line of numbers the side of the text
 * it is in. The same rule as `readsFromTheRight` (`../reflow-direction`), and
 * `line-direction.test.ts` holds the two to one answer; it is written again
 * because that module brings the runs of PDF to Word with it.
 */
const RIGHT =
  "\\p{Script=Hebrew}\\p{Script=Arabic}\\p{Script=Syriac}\\p{Script=Thaana}\\p{Script=Nko}";
const FROM_RIGHT = new RegExp(`(?=\\p{L})[${RIGHT}]`, "u");
const FROM_LEFT = new RegExp(`(?![${RIGHT}])\\p{L}`, "u");
const NOT_RIGHT = new RegExp(`(?!\\p{L})[^]|[^${RIGHT}]`, "gu");
const NOT_LETTER = /\P{L}/gu;
/** Where all of those scripts are: a file without them is not read twice. */
const MAYBE_RIGHT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

export interface LineSides {
  /** Is most of the text written from the right? */
  mostly: boolean;
  /** Does this line start at the right? */
  starts(line: string): boolean;
}

export function linesFromTheRight(lines: readonly string[]): LineSides {
  // Nothing in it is from the right, so no line has to be looked at.
  if (!lines.some((line) => MAYBE_RIGHT.test(line)))
    return { mostly: false, starts: () => false };
  let right = 0;
  let letters = 0;
  for (const line of lines) {
    letters += line.replace(NOT_LETTER, "").length;
    if (MAYBE_RIGHT.test(line)) right += line.replace(NOT_RIGHT, "").length;
  }
  const mostly = right * 2 > letters;
  return {
    mostly,
    starts(line) {
      let more = 0;
      for (const word of line.split(/\s+/u))
        if (FROM_RIGHT.test(word)) more += 1;
        else if (FROM_LEFT.test(word)) more -= 1;
      return more === 0 ? mostly : more > 0;
    },
  };
}
