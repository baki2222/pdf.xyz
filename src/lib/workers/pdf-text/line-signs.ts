/**
 * What a line of text shows by itself, or beside the one above it, of whether
 * it starts something new: a list's item, a form's line, a speaker's name
 * (2026-12-26). Read by `./wide-lines`, where the only other thing known of
 * two lines is that the next word had no room, and that is true by chance of
 * any few lines of much the same length: links, a table's cells, a title page.
 */
import { endsArabicSentence, lineHeight, lineText } from "./page-order";
import type { FlowLine } from "./parse";

/** Letters that cannot tell a new sentence from the next word have no case. */
export type LetterCase = "cased" | "capitals" | "caseless" | "none";

export function letterCase(text: string): LetterCase {
  const without = text.match(/\p{Lo}/gu)?.length ?? 0;
  const small = text.match(/\p{Ll}/gu)?.length ?? 0;
  const capital = text.match(/\p{Lu}/gu)?.length ?? 0;
  if (without > small + capital) return "caseless";
  if (small > 0) return "cased";
  return capital > 0 ? "capitals" : "none";
}

export const STARTS_LOWER = /^["'“‘«(]*\p{Ll}/u;
const ENDS_SENTENCE = /[.!?:।॥。؟]["'”’»)\]]*$/u;
/** A sentence that ends inside a line, which only running text has. */
const SENTENCE_INSIDE =
  /(?<!\p{L})\p{Ll}{3,}[.!?؟]["'”’»)\]]*\s+["'“‘«(]*\p{Lu}|[।॥]\s*\p{L}|[。！？]["'”’»」』）]*\p{L}/u;

/** The same in a line of Arabic or Hebrew that is in reading order. */
const ORDERED_SENTENCE_INSIDE =
  /\S{3}[.!?؟۔]["'”’»)\]]*\s+["'“‘«(]*[\p{Script=Arabic}\p{Script=Hebrew}]/u;

const SYMBOL = "[•◦▪▫‣⁃∙·●○■□*–—\\p{So}\\p{Co}-]";
const NUMBER = "[([]?(?:\\p{N}{1,3}|\\p{L}|[ivx]{1,4})[.)\\]]";
/** A list's item, or a clause: "2. The", "(b) a", "• Fast"; "2.1 The". */
const ITEM = new RegExp(`^(?:${SYMBOL}|${NUMBER})\\s+\\S`, "u");
export const CLAUSE = /^\p{N}{1,3}(?:\.\p{N}{1,3})+[.)]?\s+\p{Lu}/u;
const MARKER = new RegExp(
  `^(?:${SYMBOL}|${NUMBER}|\\p{N}{1,3}(?:\\.\\p{N}{1,3})+[.)]?)$`,
  "u",
);

/** One word with a dot or an at sign inside it, or a web address. */
const ADDRESS = /^(?:\p{L}+:\/\/\S+|[^\s.@]+[.@]\S*[^\s.,;:!?])$/u;
/** So many marks in a row are drawn, not written. */
const MIN_FILL = 5;
const FILL = "_.…·";
/** So much of a line's end is enough to see that; a line may be very long. */
const TAIL = 40;
const STARTS_FILLED = /^(?:[_.…·]\s?){5}/u;
/** "MINA. The ferry", "Mrs Berg: I came", "INTERVIEWER: Was". */
const SPEAKER =
  /^(?:\p{Lu}[\p{Lu}'’-]+(?: \p{Lu}[\p{Lu}.'’-]*){0,3}\.|\p{Lu}[\p{L}.'’-]*(?: \p{Lu}[\p{L}.'’-]*){0,3}:)\s+\S/u;
/** A clause of a contract or a law: "...; and". */
const ENDS_CLAUSE = /;(?:\s\p{L}{1,3})?$/u;

export interface LineSigns {
  text: string;
  letters: LetterCase;
  /** Starts in a small letter: it continues the line above it, if any. */
  small: boolean;
  /** Its first word is a list's marker, or the line starts an item. */
  marker: boolean;
  item: boolean;
  filled: boolean;
  /** Its last word ends a sentence. */
  ends: boolean;
}

/** Drawn to an edge: "Name ______", "The market ..... 12". */
function isFilled(text: string): boolean {
  const end = text
    .slice(-TAIL)
    .replace(/[,;:]$/u, "")
    .replace(/(?:\p{N}{1,4}|[ivxlc]{1,7})$/iu, "");
  let marks = 0;
  for (let i = end.length - 1; i >= 0 && marks < MIN_FILL; i--) {
    if (FILL.includes(end[i]!)) marks += 1;
    else if (end[i] !== " " || end[i - 1] === " ") break;
  }
  return marks === MIN_FILL;
}

/** The lines whose first word is Word's bullet of the second level, an "o". */
function roundBullets(lines: readonly FlowLine[]): Set<FlowLine> {
  const out = new Set<FlowLine>();
  const bare: FlowLine[] = [];
  let word = false;
  for (const line of lines) {
    const { words } = line;
    // "o" is a word in Portuguese, Italian or Czech: there it is met inside
    // lines as well.
    if (words.some((w, i) => i > 0 && w.text === "o")) word = true;
    if (words[0]?.text !== "o" || !words[1]) continue;
    bare.push(line);
    let widest = 0;
    for (let i = 2; i < words.length; i++)
      widest = Math.max(widest, words[i]!.xMin - words[i - 1]!.xMax);
    const gap = words[1].xMin - words[0].xMax;
    if (gap > Math.max(1.5 * widest, 0.5 * lineHeight(line))) out.add(line);
  }
  if (!word && bare.length > 1) for (const line of bare) out.add(line);
  return out;
}

export function lineSigns(
  lines: readonly FlowLine[],
): ReadonlyMap<FlowLine, LineSigns> {
  const round = roundBullets(lines);
  return new Map(
    lines.map((line) => {
      const text = lineText(line);
      const bullet = round.has(line);
      const marker = bullet || MARKER.test(line.words[0]?.text ?? "");
      return [
        line,
        {
          text,
          letters: letterCase(text),
          small: !bullet && STARTS_LOWER.test(text),
          marker,
          item: bullet || ITEM.test(text) || MARKER.test(text),
          filled: isFilled(text),
          ends: ENDS_SENTENCE.test(text) || endsArabicSentence(line, text),
        },
      ] as const;
    }),
  );
}

export function hasSentenceInside(text: string, ordered?: true): boolean {
  return (
    SENTENCE_INSIDE.test(text) ||
    (ordered === true && ORDERED_SENTENCE_INSIDE.test(text))
  );
}

/** Does `b`, under `a`, start something new whatever room `a` had? */
export function startsAnew(
  a: LineSigns,
  aLine: FlowLine,
  b: LineSigns,
  bLine: FlowLine,
): boolean {
  if (b.item) return true;
  // A line drawn to the edge is full by drawing, not by its words.
  if (a.filled || STARTS_FILLED.test(b.text) || (b.filled && !b.small))
    return true;
  const [first, second] = [aLine.words, bLine.words];
  if (ADDRESS.test(first[0]!.text) && ADDRESS.test(second[0]!.text))
    return true;
  if (b.small) return false;
  if (ENDS_CLAUSE.test(a.text) && b.letters !== "caseless") return true;
  if (!a.ends) {
    return a.letters === "capitals" && b.letters === "cased";
  }
  return (
    SPEAKER.test(b.text) ||
    CLAUSE.test(b.text) ||
    b.letters === "none" ||
    (b.letters === "capitals" && a.letters === "cased" && second.length > 1)
  );
}
