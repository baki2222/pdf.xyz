/**
 * The text of one of pdf.js's items as the page shows it, from left to right
 * (2026-12-27).
 *
 * pdf.js puts the letters of an item with Arabic or Hebrew in reading order by
 * the Unicode bidi rules, applied to that item alone. For a line of several
 * items that is one step too early: a full stop or a number at the edge of an
 * item belongs to the line. This takes the step back. `as-drawn.test.ts` holds
 * it against pdf.js's own code: what it gives, pdf.js turns into the same text.
 *
 * (Not where Arabic digits are joined to Latin letters: 14 of 9,000 made-up
 * lines, none of them one that somebody writes.)
 *
 * pdf.js gives one text for some pairs of drawings ("3 km" and "km 3" beside
 * Hebrew). Then this has one of the two.
 */

/** What pdf.js takes a character for. */
type Kind = "right" | "arabic" | "left" | "digit" | "own digit" | "sign";

const ARABIC_DIGIT = /[\u0600-\u0605\u0660-\u0669\u066b\u066c\u06dd]/;
const PERSIAN_DIGIT = /[\u06f0-\u06f9]/;
const DIGIT = /[0-9\u00b2\u00b3\u00b9]/;
const RIGHT = /[\u0590-\u05f4]/;
const ARABIC = /[\u0608\u060b\u060d\u061b-\u08ac\ufb50-\ufdff\ufe70-\ufeff]/;
const MARK =
  /[\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e4\u06e7\u06e8\u06ea-\u06ed]/;
const ARABIC_SIGN =
  /[\u0606\u0607\u0609\u060a\u060c\u060e\u060f\u066a\u06de\u06e9]/;
/** Below U+0100 a sign is one; above it pdf.js takes every one for a letter. */
const LATIN =
  /[A-Za-z\u00aa\u00b5\u00ba\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u00ff]/;
/** Signs that belong to the number beside them, and those inside one. */
const BESIDE = /[#$%\u00a2-\u00a5\u00b0\u00b1\u0609\u060a\u066a]/;
const INSIDE = /[+\-,./:\u00a0\u060c]/;
const INSIDE_OWN = /[,./:\u00a0\u060c]/;

function kindOf(ch: string): Kind {
  if (PERSIAN_DIGIT.test(ch) || DIGIT.test(ch)) return "digit";
  if (ARABIC_DIGIT.test(ch)) return "own digit";
  if (RIGHT.test(ch)) return "right";
  if (ARABIC_SIGN.test(ch)) return "sign";
  if (ARABIC.test(ch)) return "arabic";
  return LATIN.test(ch) || ch > "\u00ff" ? "left" : "sign";
}

/** `text` of a run from the right, with what runs from the left kept whole. */
function turned(chars: readonly string[]): string {
  const kinds = chars.map(kindOf);
  chars.forEach((ch, i) => {
    if (MARK.test(ch)) kinds[i] = i > 0 ? kinds[i - 1]! : "arabic";
  });
  /** Per character: the next letter after it, which is drawn before it. */
  const next: Kind[] = [];
  let letter: Kind = "right";
  for (let i = chars.length - 1; i >= 0; i--) {
    next[i] = letter;
    const kind = kinds[i]!;
    if (kind === "right" || kind === "left" || kind === "arabic") letter = kind;
  }
  const isDigit = (i: number) =>
    kinds[i] === "digit" || kinds[i] === "own digit";
  /** After a number at `i`, where it ends. */
  const numberEnd = (i: number): number => {
    const isOwn = (at: number) =>
      kinds[at] === "own digit" || next[at] === "arabic";
    const own = isOwn(i);
    let end = i;
    for (;;) {
      if (isDigit(end + 1)) end += 1;
      else if (
        isDigit(end + 2) &&
        isOwn(end) === isOwn(end + 2) &&
        (own ? INSIDE_OWN : INSIDE).test(chars[end + 1]!)
      )
        end += 2;
      else break;
    }
    if (!own) while (BESIDE.test(chars[end + 1] ?? "")) end += 1;
    return end;
  };
  const out: string[] = [];
  let i = 0;
  while (i < chars.length) {
    let end = i;
    let from = i;
    if (next[i] !== "arabic") while (BESIDE.test(chars[from] ?? "")) from += 1;
    // A sign is no part of an Arabic number, "٪٥٠".
    if (kinds[from] === "own digit") from = i;
    if (isDigit(from)) end = numberEnd(from);
    else from = i;
    const phrase = isDigit(from) ? end + 1 : from;
    if (kinds[phrase] === "left") {
      end = phrase;
      for (let k = phrase; k < chars.length; k++) {
        const kind = kinds[k]!;
        if (kind === "left" || kind === "digit") end = k;
        else if (kind !== "sign") break;
      }
    }
    out.push(chars.slice(i, end + 1).join(""));
    i = end + 1;
  }
  return out.reverse().join("");
}

/** `text`, one item's as pdf.js gives it, as drawn. `right`: its `dir` is "rtl". */
export function asDrawn(text: string, right: boolean): string {
  const chars = [...text];
  if (right) return turned(chars);
  const kinds = chars.map(kindOf);
  const isRight = (i: number) => kinds[i] === "right" || kinds[i] === "arabic";
  // An Arabic number has a place in the words from the right beside it.
  const isOwn = (i: number) => isRight(i) || kinds[i] === "own digit";
  if (!chars.some((_, k) => isRight(k))) return text;
  let out = "";
  let i = 0;
  while (i < chars.length) {
    if (!isOwn(i)) {
      out += chars[i++]!;
      continue;
    }
    let end = i;
    for (let k = i; k < chars.length && kinds[k] !== "left"; k++)
      if (isOwn(k)) end = k;
    out += turned(chars.slice(i, end + 1));
    i = end + 1;
  }
  return out;
}
