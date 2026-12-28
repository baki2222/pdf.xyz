/**
 * A cell of PDF to Excel on a page that reads from the right, drawn as the
 * page draws it (2026-12-28).
 *
 * Excel takes the side of a text from its first letter, so "2027-01-15" before
 * Arabic words made a cell from the left, its words the wrong way about. A
 * cell with `readingOrder="2"` starts at the right, and Excel then draws a
 * number by Unicode's rule (measured in Excel 16). Where the page draws one
 * otherwise, as Word does, hidden marks round that number alone turn it.
 *
 * The side travels through the grid (`../pdf-office-export/layout-grid`) as a
 * mark before the text. No text has one of its own: they are taken out of it
 * (`withoutHiddenMarks`).
 */
import { parseSheetNumber, type ReadCell } from "../ooxml/sheet-cells";
import { drawnNumber, type NumberPart } from "./drawn-numbers";
import {
  ARABIC_LETTERS,
  readsFromRight,
  withoutHiddenMarks,
} from "./reading-letters";

/** Before a text that starts at the right. */
const FROM_RIGHT = "\u2067";
const LEFT_MARK = "\u200e";
const RIGHT_MARK = "\u200f";

/** A word of a cell: how the page draws it, if from the right. */
export interface SheetWord {
  text: string;
  drawn?: string;
  /** A number read before a Latin word that is drawn at its right. */
  leads?: true;
}

const EASTERN_DIGIT = /[\u0660-\u0669]/;
/** Excel does not have these follow an Arabic word, as Unicode would. */
const PERSIAN_DIGIT = /[\u06f0-\u06f9]/;
/**
 * The parts of a number that a program following Unicode puts one after the
 * other from the right: after an Arabic word, or in Arabic digits, all but
 * those with a stop, comma, colon or slash between digits. Elsewhere hyphens
 * and what touches a number go with it, and only a sign beside it does not.
 */
const IN_ARABIC = /\p{Nd}+(?:[.,:/]\p{Nd}+)*|./gu;
const ELSEWHERE =
  /[$€£₪%\u066a#±]{0,3}\p{Nd}+(?:[-+\u2212.,:/]\p{Nd}+)*[$€£₪%\u066a#±]{0,3}|./gu;

const partsByUnicode = (number: string, afterArabic: boolean): string[] => [
  ...(number.match(
    EASTERN_DIGIT.test(number) || (afterArabic && !PERSIAN_DIGIT.test(number))
      ? IN_ARABIC
      : ELSEWHERE,
  ) ?? []),
];
const drawnAs = (parts: readonly string[]) => [...parts].reverse().join("");

function markedNumber(parts: readonly NumberPart[], afterArabic: boolean) {
  const texts = parts.map((part) => part.text);
  const number = texts.join("");
  if (drawnAs(partsByUnicode(number, afterArabic)) === drawnAs(texts))
    return number;
  if (texts.length === 1) return LEFT_MARK + number + LEFT_MARK;
  return parts
    .map(({ text, isNumber }) =>
      isNumber ? text : RIGHT_MARK + text + RIGHT_MARK,
    )
    .join("");
}

/** Before a number that a Latin word follows, after its bracket. */
const LEADS = /(?=[^()[\]{}.,:;])/;

/** The words of one cell as its text, with what Excel needs to draw it so. */
export function markedText(words: readonly SheetWord[]): string {
  const plain = words.map((word) => word.text).join(" ");
  if (!words.some((word) => word.drawn !== undefined)) return plain;
  let hasRight = false;
  let isTurned = words.length === 1 && words[0]!.drawn !== plain;
  /** The last letter before was Arabic. */
  let afterArabic = false;
  const marked = words.map(({ text, drawn, leads }, i) => {
    if (leads) return text.replace(LEADS, LEFT_MARK);
    const found = drawn === undefined ? null : drawnNumber(text, drawn);
    const before = afterArabic;
    for (const letter of text)
      if (/\p{L}/u.test(letter)) {
        afterArabic = ARABIC_LETTERS.test(letter);
        hasRight ||= readsFromRight(letter);
      }
    if (!found) return text;
    isTurned ||= found.parts.length > 1;
    const number = markedNumber(found.parts, before);
    const next = words[i + 1]?.text;
    // What is no word from the right would be drawn on from the marked number,
    // and the grid can put more after the last word.
    const isAlone =
      !number.startsWith(LEFT_MARK) || (!!next && readsFromRight(next));
    if (!isAlone) afterArabic = false;
    return (
      text.slice(0, found.from) +
      number +
      text.slice(found.to) +
      (isAlone ? "" : RIGHT_MARK)
    );
  });
  return hasRight || isTurned || words.length > 1
    ? FROM_RIGHT + marked.join(" ")
    : plain;
}

/** A cell of the grid as the workbook takes it. */
export function readMarkedCell(cell: string): ReadCell {
  const text = cell.replaceAll(FROM_RIGHT, "");
  const plain = withoutHiddenMarks(text);
  const number = parseSheetNumber(plain);
  return {
    text: number ? plain : text,
    number,
    fromRight: text !== cell,
  };
}
