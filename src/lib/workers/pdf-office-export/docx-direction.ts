/**
 * Which way the text of a Word file runs, on the pages that were put in
 * reading order (`../pdf-text/reading-flow`, 2026-12-27).
 *
 * Word needs to be told three things. A paragraph that starts at the right has
 * `w:bidi`: its text stands at the right, and what somebody adds to it goes on
 * at the left. A table whose first column is the rightmost has
 * `w:bidiVisual`. And a run of Arabic or Hebrew letters has `w:rtl`, with the
 * language of the letters where they show it, for Word's spelling and fonts.
 *
 * In a paragraph from the right, numbers and signs are in such runs too. Two
 * things are not: a Latin phrase, and a number with a slash in it. Word turns
 * a date round at its slashes in a run from the right.
 *
 * "Left" in a paragraph from the right means the side it starts at, so what
 * the layout calls left and right is right for it as it is. Only a paragraph
 * that runs against its table is told the other side ({@link alignIn}).
 */
import { drawnNumber } from "../pdf-text/drawn-numbers";
import type { FlowPiece } from "../pdf-text/flow";
import type { DocxStyledRun } from "./docx-layout";

/** How a page that was put in reading order reads. */
export interface PageReading {
  /** Most of it reads from the right: so do its tables, and its numbers. */
  fromRight: boolean;
  /** The language its Arabic letters show, if one ({@link arabicLanguage}). */
  arabic?: string;
}

const RIGHT =
  "\\p{Script=Arabic}\\p{Script=Hebrew}\\p{Script=Syriac}\\p{Script=Thaana}\\p{Script=Nko}";
const HAS_RIGHT = new RegExp(`(?=\\p{L})[${RIGHT}]`, "u");
const HAS_LEFT = new RegExp(`(?![${RIGHT}])\\p{L}`, "u");
const LEFT = `(?:(?![${RIGHT}])\\p{L})`;
/** A number that touches the Latin word after it: "5G", "1.5kg". */
const TOUCHING = "(?<![.,])[0-9]+(?:[.,][0-9]+)*";
/** A Latin phrase ("Smart City 2030"), or a number with a slash in it. */
const AGAINST = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${TOUCHING})?${LEFT}[^${RIGHT}\\t\\n]*(?:${LEFT}|[\\p{N})])|(?<!\\p{N})${TOUCHING}${LEFT}|${LEFT}|(?<!\\p{Nd})\\p{Nd}+(?:/\\p{Nd}+)+`,
  "gu",
);
/** Words from the right in a line that runs from the left. */
const FROM_RIGHT = new RegExp(
  `[${RIGHT}](?:(?:(?!${LEFT})[^\\t\\n])*[${RIGHT}])?`,
  "gu",
);

const ARABIC = /\p{Script=Arabic}/u;
const HEBREW = /\p{Script=Hebrew}/u;
const URDU = /[ٹڈڑںے]/;
const PERSIAN = /[پچژگ]/;
const ONLY_ARABIC = /[ةإأ]/;
/** Kurdish, Pashto, Sindhi, Uyghur: not one of the three. */
const OTHER_ARABIC = /[ێۆڕڤەڵټډړښځڅېڄڀڻڦۇۈۋ]/;

/**
 * The language of a page's Arabic letters, or undefined. Only a letter that
 * the others do not write shows it. The Persian yeh shows none: some fonts
 * name it in Arabic text.
 */
export function arabicLanguage(text: string): string | undefined {
  if (OTHER_ARABIC.test(text)) return undefined;
  if (URDU.test(text)) return "ur-PK";
  if (PERSIAN.test(text)) return "fa-IR";
  return ONLY_ARABIC.test(text) ? "ar-SA" : undefined;
}

/** Does a paragraph read from the right? The side with more words has it. */
export function startsAtRight(text: string, page: PageReading): boolean {
  let right = 0;
  let left = 0;
  for (const word of text.split(/\s+/u))
    if (HAS_RIGHT.test(word)) right += 1;
    else if (HAS_LEFT.test(word)) left += 1;
  return right === left ? page.fromRight : right > left;
}

/** Where in `text` runs from the right are, as from and to. */
function rightParts(text: string, fromRight: boolean): [number, number][] {
  const out: [number, number][] = [];
  if (!fromRight) {
    for (const { 0: part, index } of text.matchAll(FROM_RIGHT))
      for (const [from, to] of rightParts(part, true))
        out.push([index + from, index + to]);
    return out;
  }
  let at = 0;
  for (const { 0: found, index } of text.matchAll(AGAINST)) {
    // "(USD 500)": the phrase does not hold the bracket that opens.
    let end = found.length;
    let unopened = found.split(")").length - found.split("(").length;
    for (; unopened > 0 && found[end - 1] === ")"; unopened -= 1) end -= 1;
    if (index > at) out.push([at, index]);
    at = index + end;
  }
  if (at < text.length) out.push([at, text.length]);
  return out;
}

/**
 * A word of a page as runs. A number with signs is cut where the page draws
 * its parts from the right (`../pdf-text/drawn-numbers`): Word draws a run
 * from the left as its letters stand, and one from the right by the signs in
 * it, the language and the place in the line (measured in Word 16).
 */
export function numberRuns(
  { text, drawn }: FlowPiece,
  style: DocxStyledRun["style"],
  before?: FlowPiece,
): DocxStyledRun[] {
  // "500 USD" that the page draws so is one phrase from the left.
  if (before?.drawn?.leads) return [{ text, style, way: "left" }];
  if (drawn?.leads) {
    const at = text.search(/[^\s()[\]{}.,:;]/u);
    return [
      { text: text.slice(0, at), style },
      { text: text.slice(at), style, way: "left" as const },
    ].filter((run) => run.text !== "");
  }
  const found = drawn?.fromRight ? drawnNumber(text, drawn.text) : null;
  if (!found) return [{ text, style }];
  const out: DocxStyledRun[] = [{ text: text.slice(0, found.from), style }];
  for (const part of found.parts)
    out.push({ text: part.text, style, way: part.isNumber ? "left" : "right" });
  out.push({ text: text.slice(found.to), style });
  return out.filter((run) => run.text !== "");
}

/** Word's "no language": numbers are then drawn as in a text without letters. */
const NO_LANGUAGE = "x-none";

/** The language that the letters of `text` show, and null without any. */
function lettersLanguage(
  text: string,
  page: PageReading,
): string | undefined | null {
  if (ARABIC.test(text)) return page.arabic;
  if (HEBREW.test(text)) return "he-IL";
  return HAS_RIGHT.test(text) ? undefined : null;
}

/**
 * The language of a run from the right in a paragraph that shows `paragraph`
 * (it can have thousands of runs). A run of digits has its paragraph's, for Word draws signs between digits by it: "03-1234567" is
 * "1234567-03" in Arabic text and not in Hebrew, nor in a cell of its own.
 * Without a language Word takes Arabic.
 */
function languageOf(
  text: string,
  paragraph: string | undefined | null,
  page: PageReading,
): string | undefined {
  const own = HAS_RIGHT.test(text) ? lettersLanguage(text, page) : paragraph;
  return own === null ? NO_LANGUAGE : own;
}

/**
 * The runs of one paragraph with each part from the right in a run of its
 * own. Their texts still concatenate to the paragraph's, exactly.
 */
export function runsBySide(
  runs: readonly DocxStyledRun[],
  fromRight: boolean,
  page: PageReading,
): DocxStyledRun[] {
  const paragraph = runs.map((r) => r.text).join("");
  const parts = rightParts(paragraph, fromRight);
  const shown = lettersLanguage(paragraph, page);
  const out: DocxStyledRun[] = [];
  let start = 0;
  let k = 0;
  for (const run of runs) {
    const end = start + run.text.length;
    if (start === end) out.push(run);
    let at = start;
    while (at < end) {
      while (k < parts.length && parts[k]![1] <= at) k += 1;
      const [from, to] = parts[k] ?? [Infinity, Infinity];
      const right = from <= at && !(fromRight && run.way === "left");
      const next = Math.min(end, from <= at ? to : from);
      const text = run.text.slice(at - start, next - start);
      const language = right ? languageOf(text, shown, page) : undefined;
      out.push({
        ...run,
        text,
        ...(right ? { fromRight: true as const } : {}),
        ...(language ? { language } : {}),
      });
      at = next;
    }
    start = end;
  }
  return out;
}

export type Align = "left" | "center" | "right" | "both";

/**
 * What `align` is for a paragraph in a table. The layout says it from the side
 * the table starts at, and Word reads it from the side the paragraph does.
 */
export function alignIn(
  align: Align | undefined,
  tableFromRight: boolean,
  fromRight: boolean,
): Align | undefined {
  if (tableFromRight === fromRight) return align;
  if (align === "right") return undefined;
  return align === undefined || align === "left" ? "right" : align;
}
