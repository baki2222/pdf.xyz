/**
 * One line of a right-to-left script, from the order its letters are drawn in
 * to the order they are read in (2026-12-27).
 *
 * `pdftotext -bbox-layout` gives the letters of a word, and the words of a
 * line, from left to right as the page shows them, so an Arabic or Hebrew line
 * arrives back to front. A line that reads from the right is read here in
 * pieces, the last drawn first: each letter is a piece of its own, but a
 * number and a Latin phrase are one piece, whose inside runs left to right.
 *
 * Nothing is added or lost: the letters are put in another order, and a
 * bracket may be written as its other half.
 */

import { type LamAlefNames, lamAlefShapes } from "./lam-alef";

export type LetterKind = "right" | "left" | "digit" | "sign" | "space";

/** A letter with its vowel signs, and from where to where it is drawn. */
export interface DrawnLetter {
  text: string;
  x0: number;
  x1: number;
  kind: LetterKind;
}

/** Letters read together. In a number or a phrase of the other direction. */
export interface Piece {
  letters: DrawnLetter[];
  /** Its inside runs the other way than its line. */
  against: boolean;
}

/** The scripts written from right to left. */
export const RIGHT_TO_LEFT =
  /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
/** Those whose dates and ranges are drawn from the right as well. */
export const ARABIC_LETTERS =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}]/u;
export const ONLY_MARKS = /^\p{M}+$/u;
const LETTER = /\p{L}/u;
const NKO_DIGIT = "\\u07c0-\\u07c9";
const LETTER_OR_NKO_DIGIT = new RegExp(`[\\p{L}${NKO_DIGIT}]`, "u");
const STARTS_IN_DIGIT = new RegExp(`^(?![${NKO_DIGIT}])\\p{Nd}`, "u");

/**
 * Letters that join the one after them. Where two words touch and the second
 * starts in one that is drawn as a word's end, an invisible sign parts them.
 */
export const JOINS_NEXT =
  /[\u0626\u0628\u062a-\u062e\u0633-\u063a\u0641-\u0647\u0649\u064a\u0679-\u0687\u069a-\u06bf\u06c1\u06c2\u06cc\u06be\u06d0\u06d2]$/u;
export const NON_JOINER = "\u200c";

export const readsFromRight = (text: string) =>
  RIGHT_TO_LEFT.test(text) && LETTER_OR_NKO_DIGIT.test(text);
export const readsFromLeft = (text: string) =>
  LETTER.test(text) && !RIGHT_TO_LEFT.test(text);

/** Marks that are never drawn: the reader's own signs of direction, and NUL. */
const HIDDEN = /[\u0000\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g;
/** `text` without them, its letters as they are. */
export const withoutHiddenMarks = (text: string) => text.replace(HIDDEN, "");
/** The shapes a letter takes in a word, which old fonts have a code for. */
const SHAPES = /[\ufb1d-\ufd3d\ufd50-\ufdf9\ufe70-\ufefc]/g;

/** `text` in plain letters: no hidden marks, no shapes of letters. */
export function plainLetters(text: string): string {
  return text.replace(HIDDEN, "").replace(SHAPES, (shape) => {
    const plain = shape.normalize("NFKC");
    // A vowel sign by itself is written over a space there.
    return /^\s?\p{M}+$/u.test(plain) ? plain.trim() : plain;
  });
}

export function kindOf(text: string): LetterKind {
  if (text === " ") return "space";
  if (readsFromRight(text)) return "right";
  if (readsFromLeft(text)) return "left";
  return STARTS_IN_DIGIT.test(text) ? "digit" : "sign";
}

/** The other half of a bracket. */
const OTHER_HALF: Readonly<Record<string, string>> = {
  "(": ")",
  ")": "(",
  "[": "]",
  "]": "[",
  "{": "}",
  "}": "{",
  "«": "»",
  "»": "«",
};
export const isBracket = (sign: string) => sign in OTHER_HALF;
/** Both halves of a bracket as one sign. */
export const bracketPair = (sign: string) =>
  /[)\]}»]/.test(sign) ? OTHER_HALF[sign]! : sign;

/** What people write after its number: "500 USD" and "USD 500" look alike. */
const UNIT =
  /^(?:USD|EUR|GBP|ILS|NIS|SAR|AED|EGP|KWD|QAR|IRR|PKR|INR|JOD|TRY|[KMGT]B|Mbps|km|cm|mm|m|kg|mg|g|ml|kW|kWh|Hz|GHz|MHz|px|pt)$/;
const LONGEST_UNIT = 4;
const JOINS_NUMBER = /^[.,:/\u066b\u066c\u060c\u00a0]$/;
const RANGE = /^[-+\u2010]$/;
const PERCENT = /^[%\u066a]$/;
const MONEY = /^[$€£₪]$/;
const CLOSES_PHRASE = /^[.,:;!?…،؛؟۔]$/;
const HYPHEN = /^[-\u2010]$/;

/** Where the number that starts at `i` ends: "1,250.5", "15/01/2027". */
function numberEnd(
  line: readonly DrawnLetter[],
  i: number,
  arabic: boolean,
): number {
  let end = i;
  for (;;) {
    if (line[end + 1]?.kind === "digit") {
      end += 1;
      continue;
    }
    const sign = line[end + 1]?.text ?? "";
    const joins = JOINS_NUMBER.test(sign) || (!arabic && RANGE.test(sign));
    if (!joins || line[end + 2]?.kind !== "digit") return end;
    end += 2;
  }
}

/** Where the word of measure after a number ends ("5 km"), or -1. */
function unitEnd(line: readonly DrawnLetter[], number: number): number {
  if (line[number + 1]?.kind !== "space") return -1;
  let word = "";
  let end = number + 1;
  while (line[end + 1]?.kind === "left" && word.length <= LONGEST_UNIT)
    word += line[++end]!.text;
  return UNIT.test(word) ? end : -1;
}

/**
 * Where a number stands that was typed before the phrase at its left, or -1:
 * "2024, Google" is drawn "Google ,2024". Its sign touches the number, and the
 * space is on the far side; in "Windows 11, Office" it touches the word.
 */
function numberBefore(
  line: readonly DrawnLetter[],
  from: number,
  end: number,
): number {
  for (let k = from; k < end; k++) {
    if (line[k]!.kind !== "space") continue;
    if (!CLOSES_PHRASE.test(line[k + 1]!.text)) continue;
    let after = k + 2;
    while (line[after]?.kind === "sign") after += 1;
    if (line[after]?.kind === "digit") return k;
    k = after - 1;
  }
  return -1;
}

/** Where the Latin phrase that starts at `i` ends; `from` is known inside. */
function phraseEnd(
  line: readonly DrawnLetter[],
  i: number,
  from: number,
): number {
  let end = from;
  let letter = from;
  for (let k = from; k < line.length && line[k]!.kind !== "right"; k++) {
    if (line[k]!.kind === "left") letter = k;
    if (line[k]!.kind === "left" || line[k]!.kind === "digit") end = k;
  }
  const number = numberBefore(line, letter, end);
  if (number > 0) end = number - 1;
  let word = "";
  let space = i;
  for (; space < end && line[space]!.kind !== "space"; space++)
    if (word.length <= LONGEST_UNIT) word += line[space]!.text;
  if (space >= end || !UNIT.test(word)) return end;
  for (let k = space + 1; k <= end; k++)
    if (line[k]!.kind === "left" || line[k]!.kind === "space") return end;
  return space - 1;
}

/**
 * The signs right after a phrase or a number that belong to it ("Ltd.",
 * "(2027)", "INV-" at a line's end): where they end. A bracket that closes
 * goes with it only if the one that opens does, which `pieces` may still hold.
 */
function withSignsAfter(
  line: readonly DrawnLetter[],
  from: number,
  run: DrawnLetter[],
  pieces: Piece[],
  first: boolean,
): number {
  const count = new Map<string, number>();
  const see = ({ text }: DrawnLetter) =>
    count.set(text, (count.get(text) ?? 0) + 1);
  run.forEach(see);
  const hyphens = first || run.some((l) => l.kind === "left");
  let opener = false;
  let end = from;
  for (; line[end]?.kind === "sign"; end++) {
    const sign = line[end]!.text;
    if (sign === ")" || sign === "]") {
      const opens = OTHER_HALF[sign]!;
      const before = pieces.at(-1)?.letters;
      if ((count.get(opens) ?? 0) <= (count.get(sign) ?? 0)) {
        if (opener || before?.length !== 1 || before[0]!.text !== opens) break;
        opener = true;
      }
    } else if (!CLOSES_PHRASE.test(sign) && !(hyphens && HYPHEN.test(sign)))
      break;
    see(line[end]!);
  }
  if (end === from || (end < line.length && line[end]!.kind !== "space"))
    return from;
  if (opener) run.unshift(pieces.pop()!.letters[0]!);
  for (let k = from; k < end; k++) run.push(line[k]!);
  return end;
}

/** A number with its sign: "20%", and "$500" on the side it is drawn on. */
function numberWithSign(
  line: readonly DrawnLetter[],
  i: number,
  end: number,
  pieces: Piece[],
  arabic: boolean,
): { run: DrawnLetter[]; next: number } {
  const run = line.slice(i, end + 1);
  const isSign = (l: DrawnLetter | undefined) =>
    l !== undefined &&
    (PERCENT.test(l.text) || (!arabic && MONEY.test(l.text)));
  if (isSign(line[end + 1])) {
    run.push(line[end + 1]!);
    return { run, next: end + 2 };
  }
  const before = pieces.at(-1)?.letters;
  if (before?.length === 1 && isSign(before[0])) {
    pieces.pop();
    if (PERCENT.test(before[0]!.text)) run.push(before[0]!);
    else run.unshift(before[0]!);
  }
  return { run, next: end + 1 };
}

/**
 * The pieces of a line that reads from right to left, in reading order; `line`
 * is as drawn. In `arabic` text "5-7" is drawn from the right too, and is
 * read as two numbers.
 */
export function piecesFromRight(
  line: readonly DrawnLetter[],
  arabic: boolean,
): Piece[] {
  const out: Piece[] = [];
  let i = 0;
  while (i < line.length) {
    const letter = line[i]!;
    if (letter.kind !== "digit" && letter.kind !== "left") {
      out.push({ letters: [letter], against: false });
      i += 1;
      continue;
    }
    let from = i;
    if (letter.kind === "digit") {
      const end = numberEnd(line, i, arabic);
      let after = end + 1;
      while (line[after]?.kind === "sign") after += 1;
      if (line[after]?.kind === "left") {
        from = after; // "3D", "10-km"
      } else {
        const unit = unitEnd(line, end);
        if (unit > 0) {
          out.push({ letters: line.slice(i, unit + 1), against: true });
          i = unit + 1;
          continue;
        }
        const { run, next } = numberWithSign(line, i, end, out, arabic);
        const past = withSignsAfter(line, next, run, out, i === 0);
        out.push({ letters: run, against: true });
        i = past;
        continue;
      }
    }
    const end = phraseEnd(line, i, from);
    const run = line.slice(i, end + 1);
    const past = withSignsAfter(line, end + 1, run, out, i === 0);
    out.push({ letters: run, against: true });
    i = past;
  }
  return out.reverse();
}

/**
 * The pieces of a line that reads from left to right: only what it holds of a
 * right-to-left script is turned.
 */
export function piecesFromLeft(
  line: readonly DrawnLetter[],
  arabic: boolean,
): Piece[] {
  const out: Piece[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i]!.kind !== "right") {
      out.push({ letters: [line[i]!], against: false });
      i += 1;
      continue;
    }
    let end = i;
    for (let k = i; k < line.length && line[k]!.kind !== "left"; k++)
      if (line[k]!.kind === "right") end = k;
    const turned = piecesFromRight(line.slice(i, end + 1), arabic);
    out.push({
      letters: facingBrackets(turned.flatMap((p) => p.letters)),
      against: true,
    });
    i = end + 1;
  }
  return out;
}

/** So many brackets inside each other are looked at; text has a few. */
const MAX_DEPTH = 64;
const OPENS = /[([{«]/;

/**
 * `letters`, in reading order, with each bracket the way it opens: a file may
 * hold the sign as it is typed or as it is drawn, and after the turn one of
 * the two is back to front. A label's own bracket ("1)", "a)") is left alone.
 */
export function facingBrackets(letters: readonly DrawnLetter[]): DrawnLetter[] {
  const out = [...letters];
  const last = new Map<string, number>();
  letters.forEach(({ text }, i) => {
    if (isBracket(text)) last.set(text, i);
  });
  if (last.size === 0) return out;
  const isWord = (i: number) => {
    const kind = letters[i]?.kind;
    return kind !== undefined && kind !== "space" && kind !== "sign";
  };
  const open: { text: string; turned: boolean }[] = [];
  const put = (i: number, text: string) => (out[i] = { ...out[i]!, text });
  let word = 0;
  letters.forEach(({ text, kind }, i) => {
    if (kind === "space") word = i + 1;
    if (!isBracket(text)) return;
    const pair = OTHER_HALF[text]!;
    const top = open.at(-1);
    if (OPENS.test(text)) {
      if (top?.turned && top.text === text) {
        // The other half of a pair that is back to front.
        put(i, pair);
        open.pop();
      } else if (!top && isWord(i - 1) && !isWord(i + 1)) put(i, pair);
      else if (open.length < MAX_DEPTH) open.push({ text, turned: false });
      return;
    }
    if (top?.text === pair) {
      open.pop();
      return;
    }
    const label = word === 0 && i > 0 && i <= 3 && !isWord(i + 1);
    if (label) return;
    if (isWord(i + 1) || last.get(pair)! > i) {
      put(i, pair);
      if (open.length < MAX_DEPTH) open.push({ text: pair, turned: true });
    }
  });
  return out;
}

/** The pieces of `cell`, a line as drawn, in reading order. */
export function inReadingOrder(
  cell: readonly DrawnLetter[],
  fromRight: boolean,
  arabic: boolean,
): Piece[] {
  if (!fromRight) return piecesFromLeft(cell, arabic);
  const pieces = piecesFromRight(cell, arabic);
  const facing = facingBrackets(pieces.flatMap((p) => p.letters));
  let k = 0;
  return pieces.map((p) => ({
    ...p,
    letters: p.letters.map(() => facing[k++]!),
  }));
}

/** Words drawn as one shape: riyal (Arabic and Persian yeh), Allah. */
const ONE_SHAPE = [
  "\u0631\u064a\u0627\u0644",
  "\u0631\u06cc\u0627\u0644",
  "\u0627\u0644\u0644\u0647",
];
const baseLetters = (text: string) => text.match(/\p{L}/gu)?.length ?? 0;

const LAM = "\u0644";
/** `parts` with each that starts a shape in one part with the next letter. */
function withShapes(
  parts: readonly string[],
  shapes: ReadonlySet<number>,
): string[] {
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    out.push(shapes.has(i) ? part + parts[++i]! : part);
  }
  return out;
}

/** The parts that make up `shape`, one after the other, as one part. */
function asOneShape(parts: string[], shape: string): string[] {
  const count = [...shape].length;
  for (let i = 0; i + count <= parts.length; i++)
    if (parts.slice(i, i + count).join("") === shape)
      return [...parts.slice(0, i), shape, ...parts.slice(i + count)];
  return parts;
}

/** What a page's file does the same way in all its words. */
export interface NamedBy {
  /** It names a vowel sign before its letter. */
  signsFirst: boolean;
  lamAlef: LamAlefNames;
}

/** A part as {@link lamAlefShapes} takes it: its one letter, or a space. */
const ownLetter = (part: string) =>
  /^(?=\p{L})[\u0600-\u06ff]/u.exec(part)?.[0] ?? " ";

/**
 * The letters of a word as poppler gives it, in the order they are drawn, each
 * with its vowel signs.
 */
export function drawnParts(
  word: string,
  { signsFirst, lamAlef }: NamedBy,
): string[] {
  let parts = signsFirst
    ? (word.match(/\p{M}*\P{M}|\p{M}+$/gu) ?? []).map((part) =>
        [...part].reverse().join(""),
      )
    : (word.match(/^\p{M}+|\P{M}\p{M}*/gu) ?? []);
  parts = parts.map(plainLetters).filter(Boolean);
  if (parts.length < 2) return parts;
  const single = parts.every((p) => (p.match(/\P{M}/gu) ?? []).length <= 1);
  if (single && word.includes(LAM)) {
    const shapes = lamAlefShapes(parts.map(ownLetter), lamAlef);
    if (shapes.size > 0) parts = withShapes(parts, shapes);
  }
  if (!parts.some((p) => baseLetters(p) > 1 && readsFromRight(p)))
    for (const shape of ONE_SHAPE) parts = asOneShape(parts, shape);
  return parts;
}
