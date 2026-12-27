/**
 * The letters of one cell of a line, from as they are drawn to as they are
 * read, on a page of `./right-to-left` (2026-12-27).
 *
 * The rules are the worker's (`../workers/pdf-text/reading-letters`), which
 * knows only what the page shows. Here the file also says which piece was
 * drawn first, and that settles some lines that look the same either way.
 */
import {
  facingBrackets,
  piecesFromLeft,
  piecesFromRight,
  type DrawnLetter,
} from "@/lib/workers/pdf-text/reading-letters";

/** A letter with what it was drawn by. */
export interface Drawn extends DrawnLetter {
  item: number;
  /** When its item was drawn, among those of its line. */
  nth: number;
  /** Its item says that a space stands there. */
  spaceLeft?: boolean;
  spaceRight?: boolean;
  /** The sign it is, while it is kept from joining two numbers. */
  joint?: string;
}

/** The side a cell starts at, and whether its line has Arabic letters. */
export interface Side {
  fromRight: boolean;
  arabic: boolean;
  /** Its first word starts a paragraph: no line above goes on into it. */
  starts?: boolean;
  /** Its paragraph goes on in the line below. */
  wraps?: boolean;
}

/** An amount with its sign in front, drawn as it is read: "-1,200.00". */
const SIGNED = /^[-+\u2212][\p{Nd}$€£₪][^\p{L}]*[\p{Nd}%]$/u;
/** One by itself in its cell, its sign at the side the cell starts at. */
const SIGN_AT_START = /^[\p{Nd}$€£₪][^\p{L}\s]*[-+\u2212]$/u;
/** A sentence's sign that a program drew at the wrong end of its line. */
const SIGN_FIRST = /^[.,:;!?؟۔،]$/u;

/** So many letters are a word, and no letter that counts a list. */
const WORD = 3;
/**
 * Two numbers in Persian digits by themselves in a cell, "\u06f1\u06f3\u06f9\u06f8-\u06f1\u06f4\u06f0\u06f3": they stand
 * from left to right. After a word in the same cell they do not.
 */
const PERSIAN_ALONE = /^[-+]?[\u06f0-\u06f9]+(?:[-:/][\u06f0-\u06f9]+)+$/;

/** What joins two parts of a date, and stands for it while a cell is read. */
const JOINS_DATE = /^[/.:-]$/;
const MONEY = /^[$€£₪]$/;
const PERCENT_FIRST = /^\u066a$/;
const ARABIC_DIGIT = /^[\u0660-\u0669]$/;
const LEADER = /^[.…·]$/;
/** So many of these in a row lead from a title to its page. */
const LEADERS = 4;
const NO_JOINT = "\u0000";
const apart = (letter: Drawn): Drawn => ({
  ...letter,
  text: NO_JOINT,
  joint: letter.text,
});

/**
 * `letters` with the signs that belong to no number kept from joining one.
 *
 *  - "15/01/2027" that a program drew as five pieces, the "15" first and at
 *    the right: it reads from the right, though each number in it does not.
 *    Word does this. Its page shows "2027/01/15", and what was typed is in the
 *    drawn order.
 *  - "$199" that it drew as "$", and then the number at its left.
 *  - The percent sign at the right of Arabic digits: it was typed first. One
 *    that was typed after them stands at their left.
 *  - The dots that lead from a title to the number of its page.
 *
 * Where each digit was drawn by itself from the right, the order says nothing.
 */
function withSignsApart(letters: readonly Drawn[]): Drawn[] {
  const nth = (l: Drawn | undefined) => (l?.kind === "digit" ? l.nth : -1);
  const isTurned = letters.some((l, i) => {
    const next = nth(letters[i + 1]);
    return next >= 0 && next < nth(l);
  });
  const out = [...letters];
  let leaders = 0;
  letters.forEach((letter, i) => {
    leaders = LEADER.test(letter.text) ? leaders + 1 : 0;
    if (leaders === LEADERS)
      for (let k = i - leaders + 1; k < i; k++) out[k] = apart(letters[k]!);
    if (leaders >= LEADERS) out[i] = apart(letter);
    if (
      PERCENT_FIRST.test(letter.text) &&
      ARABIC_DIGIT.test(letters[i - 1]?.text ?? "")
    )
      out[i] = apart(letter);
    if (isTurned) return;
    const left = nth(letters[i - 1]);
    const right = nth(letters[i + 1]);
    const joins =
      JOINS_DATE.test(letter.text) && right >= 0 && right < letter.nth
        ? letter.nth < left
        : MONEY.test(letter.text) && letter.nth + 1 === left;
    if (joins) out[i] = apart(letter);
  });
  return out;
}

/** The digits that a browser draws as European ones: Persian ones are too. */
const PLAIN_DIGIT = /^[0-9\u06f0-\u06f9]$/;
/** What goes with a number that it touches, on either side. */
const WITH_NUMBER = /^[$€£₪%\u066a#±]$/;
const IN_NUMBER = /^[-+.,:/]$/;
const NUMBER_ALONE = /^[-+\u2212.,:/$€£₪%\u066a#±0-9\u06f0-\u06f9]+$/;

/**
 * `letters` with the signs that one number has in it read as digits: they stay
 * where they are drawn. At the start of an Arabic paragraph those are all the
 * signs between two digits, so "2027-01-15" there is no "15-01-2027"; after an
 * Arabic word, and where a line goes on from the one above, a hyphen parts the
 * two. In Hebrew only "#45" and "±5" need it: the rest is one number anyway.
 */
function withWholeNumbers(
  letters: readonly Drawn[],
  { arabic, starts }: Side,
): Drawn[] {
  const isDigit = (l: Drawn | undefined) => PLAIN_DIGIT.test(l?.text ?? "");
  const out = [...letters];
  const take = (i: number) => (out[i] = { ...letters[i]!, kind: "digit" });
  if (!arabic) {
    letters.forEach((l, i) => {
      if (/^[#±]$/.test(l.text) && isDigit(letters[i + 1])) take(i);
    });
    return out;
  }
  let from = letters.length;
  while (from > 0 && letters[from - 1]!.kind !== "space") from -= 1;
  const word = letters.slice(from);
  if (!starts || !NUMBER_ALONE.test(word.map((l) => l.text).join("")))
    return out;
  let first = letters.length;
  let last = -1;
  for (let i = from; i < letters.length; i++) {
    if (!isDigit(letters[i])) continue;
    first = Math.min(first, i);
    last = i;
  }
  if (last < 0) return out;
  while (first > from && WITH_NUMBER.test(letters[first - 1]!.text)) first -= 1;
  while (WITH_NUMBER.test(letters[last + 1]?.text ?? "")) last += 1;
  for (let i = first; i <= last; i++)
    if (WITH_NUMBER.test(letters[i]!.text) || IN_NUMBER.test(letters[i]!.text))
      take(i);
  return out;
}

/** "500-" at the left end of a line, and what comes after it. */
const SIGNED_AT_END = /^[$€£₪]?\p{Nd}[\p{Nd}.,:/]*[%$€£₪]?[-+\u2212](?= )/u;

/**
 * The sign at the right of the last number of a line was typed before it: one
 * typed after it is drawn at its left. Only a Hebrew line that broke at a
 * hyphen, "03-" and the rest below, is drawn so too.
 */
function withLastSign(
  letters: readonly Drawn[],
  { arabic, wraps }: Side,
): readonly Drawn[] {
  if (!arabic && wraps) return letters;
  const text = letters.map((l) => (l.text.length === 1 ? l.text : "x"));
  const sign = (SIGNED_AT_END.exec(text.join(""))?.[0].length ?? 0) - 1;
  return sign < 0
    ? letters
    : letters.map((l, i) => (i === sign ? apart(l) : l));
}

/** "37.5\u00b0" as the page shows it: the sign goes with its number. */
function withDegrees(letters: readonly Drawn[]): Drawn[] {
  const out: Drawn[] = [];
  for (const letter of letters) {
    const last = out.at(-1);
    if (letter.text === "\u00b0" && last?.kind === "digit")
      out[out.length - 1] = {
        ...last,
        text: last.text + letter.text,
        x1: letter.x1,
      };
    else out.push(letter);
  }
  return out;
}

const withJoint = (letter: Drawn): Drawn =>
  letter.joint ? { ...letter, text: letter.joint } : letter;

/** "<" and ">" that open and close the wrong way round. */
function facingAngles(letters: Drawn[]): Drawn[] {
  const first = letters.findIndex(({ text }) => text === "<" || text === ">");
  if (first < 0 || letters[first]!.text !== ">") return letters;
  const turned: Record<string, string> = { "<": ">", ">": "<" };
  if (!letters.some(({ text }) => text === "<")) return letters;
  return letters.map((l) =>
    l.text in turned ? { ...l, text: turned[l.text]! } : l,
  );
}

/** "5-7%).": the end of a bracket that the line before opened, turned round. */
function closingBracket(letters: Drawn[]): Drawn[] {
  const at = letters.findIndex(({ text }) => text === "(" || text === ")");
  if (at < 1 || letters[at]!.text !== "(") return letters;
  if (letters[at - 1]!.kind === "space") return letters;
  if (!letters.slice(at + 1).every((l) => /^[^()\p{L}\p{N}\s]$/u.test(l.text)))
    return letters;
  return letters.map((l, i) => (i === at ? { ...l, text: ")" } : l));
}

/** What is no sign at the start of a word: ".NET" is a name. */
const SIGN_THEN_WORD = /^(?:[:;,!?]\p{L}|\.\p{Lu}(?!ET\b))/u;
const FILE_KIND =
  /^\.(?:pdf|docx?|xlsx?|pptx?|odt|rtf|txt|csv|zip|epub|md|html?|png|jpe?g|svg|js|json|xml|com|net|org)(?!\p{L})/u;
const SIGN_THEN_NUMBER = /^[.(-]\p{Nd}{1,3}$/u;

const readRight = (letters: readonly Drawn[], arabic: boolean): Drawn[] =>
  facingBrackets(
    piecesFromRight(letters, arabic).flatMap((p) => p.letters),
  ) as Drawn[];

/**
 * Where a line of Latin letters was typed on a page from the right, its signs
 * show it: the full stop is drawn before its first word, and the number of an
 * entry after its last, ".Ports of the Gulf .3". Null where they do not.
 */
function latinFromRight(letters: readonly Drawn[]): Drawn[] | null {
  const text = letters
    .map((l) => (l.text.length === 1 ? l.text : "x"))
    .join("");
  const words = [...text.matchAll(/\S+/gu)];
  /** Where a part starts whose sign is drawn before it. */
  const starts = words
    .filter(({ 0: word }, i) => {
      if (SIGN_THEN_WORD.test(word)) return true;
      // The number of an entry, at the end.
      if (i === words.length - 1) return SIGN_THEN_NUMBER.test(word);
      // ".pdf" and ".15" may be typed so: more words show a sentence.
      if (i > 0 || words.length < 3) return false;
      return (
        (/^\.\p{Ll}/u.test(word) && !FILE_KIND.test(word)) ||
        (/^\.\p{Nd}+$/u.test(word) && /^\p{Ll}/u.test(words[1]![0]))
      );
    })
    .map(({ index }) => index);
  if (starts.length === 0) return null;
  const out: Drawn[] = [];
  let end = letters.length;
  for (const start of [...starts].reverse()) {
    const sign = letters[start]!;
    out.push(...letters.slice(start + 1, end));
    out.push(sign.text === "(" ? { ...sign, text: ")" } : sign);
    end = start;
    if (letters[end - 1]?.kind === "space") out.push(letters[--end]!);
  }
  out.push(...letters.slice(0, end));
  return out;
}

/**
 * The letters of a cell that starts at the left. An amount at the left of a
 * name in Arabic letters may have been typed after it: "Due to X: 1,250.00 USD"
 * is drawn "Due to 1,250.00 :X USD". The colon shows it, or the drawn order.
 */
function readFromLeft(letters: readonly Drawn[], arabic: boolean): Drawn[] {
  const plain = (part: readonly Drawn[]) =>
    piecesFromLeft(part, arabic).flatMap((p) => p.letters) as Drawn[];
  const out: Drawn[] = [];
  let done = 0;
  for (let i = 0; i < letters.length; i++) {
    if (letters[i]!.kind !== "digit") continue;
    const from = i;
    while (/^[\p{Nd}.,:/%-]$/u.test(letters[i + 1]?.text ?? "")) i += 1;
    if (from > 0 && letters[from - 1]!.kind !== "space") continue;
    if (letters[i + 1]?.kind !== "space") continue;
    const next = letters[i + 2];
    const colon = /^[:;،؛]$/.test(next?.text ?? "");
    const name = letters[i + (colon ? 3 : 2)];
    if (name?.kind !== "right") continue;
    if (!colon && !(letters[from]!.nth > name.nth)) continue;
    let end = i + 2;
    for (let k = end; k < letters.length && letters[k]!.kind !== "left"; k++)
      if (letters[k]!.kind === "right") end = k;
    out.push(...plain(letters.slice(done, from)));
    out.push(...readRight(letters.slice(from, end + 1), arabic));
    done = i = end + 1;
  }
  return [...out, ...plain(letters.slice(done))];
}

/** The letters of a cell in the order they are read. */
export function readCell(
  drawn: readonly Drawn[],
  side: Side,
  /** Most of its page reads from the right. */
  pageFromRight: boolean,
): Drawn[] {
  const { fromRight, arabic } = side;
  const text = drawn.map((l) => l.text).join("");
  if (SIGNED.test(text)) return [...drawn];
  if (
    PERSIAN_ALONE.test(text) &&
    drawn.every((l, i) => i === 0 || drawn[i - 1]!.nth <= l.nth)
  )
    return [...drawn];
  const has = (kind: Drawn["kind"]) => drawn.some((l) => l.kind === kind);
  if (pageFromRight && has("left") && !has("right")) {
    const read = latinFromRight(drawn);
    if (read) return read;
  }
  const letters = withSignsApart(withDegrees(drawn));
  if (!fromRight) return readFromLeft(letters, arabic).map(withJoint);
  if (SIGN_AT_START.test(text) && letters.every((l) => !l.joint))
    return [drawn.at(-1)!, ...drawn.slice(0, -1)];
  const whole = withWholeNumbers(withLastSign(letters, side), side);
  const read = closingBracket(
    facingAngles(readRight(whole, arabic).map(withJoint)),
  );
  const sign = read[0]!;
  if (
    SIGN_FIRST.test(sign.text) &&
    read[1]?.kind === "right" &&
    (read.some((l) => l.kind === "space") ||
      read.filter((l) => l.kind === "right").length >= WORD)
  )
    return [...read.slice(1), sign];
  return read;
}
