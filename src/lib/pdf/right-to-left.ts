/**
 * A page of Arabic, Hebrew, Persian or Urdu from pdf.js's items, in the order
 * it is read in (2026-12-27).
 *
 * pdf.js gives a page as pieces, each with its place. The letters of a piece
 * are in reading order; the pieces of a line are not. They come as they were
 * drawn, and where the pen goes to the left between two of them pdf.js sees no
 * space. So "35.50" and "426.00", two cells of a table, were one number, and a
 * sentence with a number in it fell into three parts in the wrong order.
 *
 * Here each line is put back as the page shows it, from left to right, with a
 * space where the page has a gap, and is read by the rules the worker has for
 * poppler's words (`../workers/pdf-text/reading-letters`). What comes out are
 * items again, in reading order, so all that makes text, headings, lists and
 * tables of items stays as it is. Where most of a page reads from the right it
 * is mirrored too: its x counts from its right edge, and the first column is
 * the leftmost, as everything that reads geometry expects. Where a letter is
 * drawn, `ItemPlace` says.
 *
 * A page without a right-to-left letter never gets here (`./text`).
 */
import type { FlowLine, FlowWord } from "@/lib/workers/pdf-text/parse";
import { lamAlefNames } from "@/lib/workers/pdf-text/lam-alef";
import { startsRight } from "@/lib/workers/pdf-text/line-side";
import {
  ARABIC_LETTERS,
  drawnParts,
  facingBrackets,
  kindOf,
  ONLY_MARKS,
  piecesFromLeft,
  piecesFromRight,
  readsFromLeft,
  readsFromRight,
  type DrawnLetter,
  type NamedBy,
} from "@/lib/workers/pdf-text/reading-letters";
import { asDrawn } from "./as-drawn";
import type { ItemPlace, TextItemLike } from "./text";

/** So many letters in one line: more is no line of a page, and stays as it is. */
export const LINE_LETTERS = 20_000;

/** A gap that is a space, in ems: what pdf.js takes for one. */
const SPACE = 0.1;
/**
 * In a file that names its letters each space is a letter too, so where there
 * is none a gap is only one when it is wider than this.
 */
const UNNAMED_SPACE = 0.2;
/** One wider than this parts two cells. */
const CELL = 2;
/** So does one wider than this, on a line whose gaps are not all alike. */
const NARROW_CELL = 1;
/** The gaps of a justified line differ by no more than this. */
const ALIKE = 1.6;
/** Text drawn this near to where it is already is the same ink: bold by hand. */
const SAME_INK = 0.15;
/** An item that starts this far inside another is drawn between its letters. */
const INSIDE = 0.3;
/** What a letter is as wide as, in ems, when pdf.js gives it no width. */
const NO_WIDTH = 0.45;
/** Far from any x of a page: where a line starts that runs against its page. */
const AGAINST = 100_000;
/** What pdf.js puts between two cells of an English line. */
const BETWEEN_CELLS: TextItemLike = { str: " ", dir: "ltr", hasEOL: false };
/** Two of so many words, so many ems apart in height, are of two columns. */
const OTHER_LINE = 0.5;
const PROSE_WORDS = 4;
/** Lines this many of their heights apart are not one paragraph. */
const PARAGRAPH = 1.7;

/** A letter with what it was drawn by. */
interface Drawn extends DrawnLetter {
  item: number;
  /** Its item says that a space stands there. */
  spaceLeft?: boolean;
  spaceRight?: boolean;
  /** The sign it is, while it is kept from joining two numbers. */
  joint?: string;
}

interface Placed {
  index: number;
  /** Its number among the line's items with text, as the file draws them. */
  nth: number;
  /** pdf.js has a space between it and the one drawn before it. */
  afterSpace: boolean;
  x0: number;
  x1: number;
  em: number;
  /** Its text as the page shows it, from left to right. */
  text: string;
}

type ReadItem = TextItemLike & {
  str: string;
  width: number;
  place: ItemPlace;
};

interface Cell {
  letters: Drawn[];
  x0: number;
  x1: number;
}

/** One of pdf.js's lines: its items, and what they draw. */
interface Line {
  start: number;
  end: number;
  /** Null where it stays as it is: turned text, or nothing to read. */
  drawn: Placed[] | null;
  cells: Cell[];
  em: number;
  base: number;
  /** Places without text that are no gap, from left to right. */
  filled: Placed[];
  /** Where pdf.js has a space, from left to right. */
  spaces: Placed[];
  /** The cells with their words, for the side they start at. */
  words: FlowLine[];
}

const finite = (n: unknown): n is number =>
  typeof n === "number" && Number.isFinite(n);

/** Where an upright item is, or null. */
function placeOf(item: TextItemLike, index: number): Placed | null {
  const t = item.transform;
  if (!Array.isArray(t) || !t.slice(0, 6).every(finite)) return null;
  const [a, b, c, d, x] = t as number[];
  if (b !== 0 || c !== 0 || !(a! > 0) || !(d! > 0) || item.dir === "ttb")
    return null;
  const width = finite(item.width) ? Math.max(0, item.width) : 0;
  return {
    index,
    nth: 0,
    afterSpace: false,
    x0: x!,
    x1: x! + width,
    em: d!,
    text: "",
  };
}

const strOf = ({ str }: TextItemLike) => (typeof str === "string" ? str : "");

/** Items that are the same text at the same place, once. */
function withoutCopies(drawn: readonly Placed[]): Placed[] {
  const last = new Map<string, Placed>();
  return drawn.filter((item) => {
    const before = last.get(item.text);
    last.set(item.text, item);
    return !(
      before &&
      item.x1 > item.x0 &&
      item.x0 - before.x0 < SAME_INK * item.em &&
      Math.abs(item.x1 - before.x1) < SAME_INK * item.em
    );
  });
}

/** pdf.js's lines, with the pieces of each from left to right. */
function linesOf(items: readonly TextItemLike[], named: boolean): Line[] {
  const out: Line[] = [];
  let start = 0;
  let drawn: Placed[] | null = [];
  let filled: Placed[] = [];
  let spaces: Placed[] = [];
  let afterSpace = false;
  const byLeft = (a: Placed, b: Placed) => a.x0 - b.x0;
  const end = (at: number) => {
    const sorted = drawn && [...drawn].sort(byLeft);
    out.push({
      start,
      end: at,
      drawn: sorted?.length ? withoutCopies(sorted) : null,
      cells: [],
      em: (sorted ?? []).reduce((em, d) => Math.max(em, d.em), 0),
      base: sorted?.length
        ? Number((items[sorted[0]!.index]!.transform as number[])[5])
        : 0,
      filled: named ? [] : filled.sort(byLeft),
      spaces: spaces.sort(byLeft),
      words: [],
    });
    start = at;
    drawn = [];
    filled = [];
    spaces = [];
    afterSpace = false;
  };
  items.forEach((item, i) => {
    const str = strOf(item);
    if (str.trim() !== "") {
      const place = /[\r\n]/.test(str) ? null : placeOf(item, i);
      if (!place) drawn = null;
      else
        drawn?.push({
          ...place,
          nth: drawn.length,
          afterSpace,
          text: asDrawn(str, item.dir === "rtl"),
        });
      afterSpace = false;
    } else {
      if (str !== "") afterSpace = true;
      const place = placeOf(item, i);
      if (place && place.x1 > place.x0)
        (str === "" ? filled : spaces).push(place);
    }
    if (item.hasEOL === true) end(i + 1);
  });
  if (start < items.length) end(items.length);
  return out;
}

/** The letters of an item side by side over its box; a space at an end is none. */
function lettersOf(place: Placed, names: NamedBy): Drawn[] {
  const { text, index, x0, x1 } = place;
  const parts: string[] = [];
  // A sign that stands by itself has a letter: the gap before that is none.
  const words: string[] = [];
  let before = "";
  for (const word of text.trim().split(/\s+/u)) {
    if (words.length > 0 && ONLY_MARKS.test(names.signsFirst ? before : word))
      words[words.length - 1] += word;
    else words.push(word);
    before = word;
  }
  words.forEach((word, i) => {
    if (i > 0) parts.push(" ");
    // One by one: a word of a crafted file can be too long to spread.
    for (const part of readsFromRight(word) || ONLY_MARKS.test(word)
      ? drawnParts(word, names)
      : word)
      parts.push(part);
  });
  const step = (x1 - x0) / Math.max(1, parts.length);
  return parts.map((part, i) => ({
    text: part,
    x0: x0 + i * step,
    x1: x0 + (i + 1) * step,
    kind: kindOf(part),
    item: index,
  }));
}

/** Each vowel sign that is an item of its own, in the letter it stands on. */
function withMarksOnLetters(letters: Drawn[]): Drawn[] {
  const out: Drawn[] = [];
  /** Signs that stand before the letter at their right. */
  let waiting = "";
  letters.forEach((letter, i) => {
    if (ONLY_MARKS.test(letter.text)) {
      const last = out.at(-1);
      const next = letters[i + 1];
      const onNext = next !== undefined && next.x0 <= letter.x0;
      if (last && last.kind !== "space" && !onNext) last.text += letter.text;
      else waiting += letter.text;
      return;
    }
    if (waiting !== "" && letter.kind !== "space") {
      letter.text += waiting;
      waiting = "";
    }
    out.push(letter);
  });
  if (waiting !== "") {
    const last = out.at(-1);
    if (last) last.text += waiting;
    else return letters;
  }
  return out;
}

/** What closes the words before it, with no space between. */
const CLOSES = /^[.,:;!?)\]}»\u060c\u061b\u061f\u06d4]/;
const OPENS = /^[([{«]$/;

/**
 * An item that is drawn in a gap of another one: a font without a full stop or
 * a bracket leaves its place empty, and the sign comes later, from another
 * font. pdf.js has a space there, and gives no width for each letter, so where
 * in the item the sign stands is known by its nearest gap only.
 */
function putInGap(host: Drawn[], own: Drawn[]): void {
  const middle = (own[0]!.x0 + own.at(-1)!.x1) / 2;
  const away = (l: Drawn) => Math.abs((l.x0 + l.x1) / 2 - middle);
  let at = -1;
  host.forEach((l, i) => {
    if (l.kind === "space" && (at < 0 || away(l) < away(host[at]!))) at = i;
  });
  const gap = host[at];
  if (!gap) return;
  const isEnd = (i: number) =>
    host[i] === undefined || host[i]!.kind === "space";
  // "\u0631.\u0633": letters that stand for words have no space between them.
  const initials =
    own[0]!.text === "." && isEnd(at - 2) && isEnd(at + 2) && !isEnd(at + 1);
  const isWord = own.some((l) => l.kind !== "sign");
  const text = own.map((l) => l.text).join("");
  const parts =
    isWord || initials
      ? own
      : OPENS.test(text)
        ? [...own, { ...gap }]
        : [{ ...gap }, ...own];
  const step = (gap.x1 - gap.x0) / parts.length;
  const { x0 } = gap;
  parts.forEach((part, i) => {
    part.x0 = x0 + i * step;
    part.x1 = x0 + (i + 1) * step;
  });
  host.splice(at, 1, ...parts);
}

/** The items of a line as letters, from left to right. */
function lettersOfItems(line: Line, page: Page): Drawn[] | null {
  const groups: Drawn[][] = [];
  let count = 0;
  let host: Placed | undefined;
  let hosts: Drawn[] = [];
  let nested = false;
  for (const place of line.drawn!) {
    const own = lettersOf(place, page.names);
    count += own.length;
    if (count > LINE_LETTERS) return null;
    if (own.length === 0) continue;
    if (/^\s/u.test(place.text)) own[0]!.spaceLeft = true;
    if (/\s$/u.test(place.text)) own.at(-1)!.spaceRight = true;
    const inside = INSIDE * place.em;
    if (
      host &&
      !own.every((l) => ONLY_MARKS.test(l.text)) &&
      place.x0 > host.x0 + inside &&
      place.x1 < host.x1 - inside &&
      hosts.some((l) => l.kind === "space")
    ) {
      putInGap(hosts, own);
      continue;
    }
    if (host && place.x0 < host.x1 - inside) nested = true;
    if (!host || place.x1 > host.x1) {
      host = place;
      hosts = own;
    }
    groups.push(own);
  }
  const letters = groups.flat();
  if (nested) letters.sort((a, b) => a.x0 - b.x0);
  return withMarksOnLetters(letters);
}

/** The letters of a line from left to right, with a space at each gap. */
function lettersOfLine(line: Line, page: Page): Drawn[] | null {
  const letters = lettersOfItems(line, page);
  if (!letters) return null;
  const out: Drawn[] = [];
  let end = -Infinity;
  let filled = 0;
  let space = 0;
  for (const letter of letters) {
    const last = out.at(-1);
    const place = page.places.get(letter.item)!;
    const { em } = place;
    // An item without text but with a width is no gap: a sign was drawn there.
    for (; (line.filled[filled]?.x0 ?? Infinity) <= letter.x0; filled++)
      if (line.filled[filled]!.x0 <= end + SPACE * em)
        end = Math.max(end, line.filled[filled]!.x1);
    const isGap = () => {
      const before = page.places.get(last!.item)!;
      const gap = letter.x0 - end;
      // From left to right pdf.js sees each space there is.
      if (
        place.nth === before.nth + 1 &&
        !readsFromRight(place.text) &&
        !readsFromRight(before.text)
      )
        return place.afterSpace || !!last!.spaceRight || !!letter.spaceLeft;
      if (gap >= (page.named ? UNNAMED_SPACE : SPACE) * em) return true;
      // Drawn from right to left, with a space of the file's own between.
      if (before.nth === place.nth + 1 && before.afterSpace) return true;
      if (
        page.wideSpaces &&
        (last!.spaceRight || (letter.spaceLeft && !CLOSES.test(last!.text)))
      )
        return true;
      if (gap < SPACE * em) return false;
      while ((line.spaces[space]?.x1 ?? Infinity) <= end) space += 1;
      return (line.spaces[space]?.x0 ?? Infinity) < letter.x0;
    };
    if (
      last &&
      last.kind !== "space" &&
      letter.kind !== "space" &&
      last.item !== letter.item &&
      isGap()
    )
      out.push({
        text: " ",
        x0: end,
        x1: Math.max(end, letter.x0),
        kind: "space",
        item: last.item,
      });
    out.push(letter);
    end = Math.max(
      end,
      // A letter that pdf.js counts no width for has one.
      letter.x1 > letter.x0 ? letter.x1 : letter.x0 + NO_WIDTH * em,
    );
  }
  return out;
}

/** The cells of a line: a wide gap ends one. */
function cellsOf(letters: readonly Drawn[], em: number): Cell[] {
  const gaps = letters
    .filter((l) => l.kind === "space")
    .map((l) => (l.x1 - l.x0) / em);
  let least = Infinity;
  let most = 0;
  for (const gap of gaps) {
    if (gap < least) least = gap;
    if (gap > most) most = gap;
  }
  const alike = gaps.length > 2 && most <= ALIKE * least;
  const wide = (alike ? CELL : NARROW_CELL) * em;
  const cells: Drawn[][] = [[]];
  for (const letter of letters)
    if (letter.kind === "space" && letter.x1 - letter.x0 > wide) cells.push([]);
    else cells.at(-1)!.push(letter);
  return cells
    .filter((cell) => cell.some((l) => l.kind !== "space"))
    .map((cell) => ({
      letters: cell,
      x0: cell[0]!.x0,
      x1: cell.reduce((x, l) => Math.max(x, l.x1), -Infinity),
    }));
}

/** The words of a cell as drawn, in the shape {@link startsRight} reads. */
const asWords = ({ letters }: Cell) =>
  ({
    words: letters
      .map((l) => l.text)
      .join("")
      .split(" ")
      .filter(Boolean)
      .map((text) => ({ text }) as FlowWord),
  }) as FlowLine;

/** How many words read from the right, and how many from the left. */
function countSides(lines: readonly FlowLine[]): [number, number] {
  let right = 0;
  let left = 0;
  for (const { words } of lines)
    for (const { text } of words)
      if (readsFromRight(text)) right += 1;
      else if (readsFromLeft(text)) left += 1;
  return [right, left];
}

/** What is the same for a whole page while its lines are read. */
interface Page {
  /** The file names its letters (`./named-letters`). */
  named: boolean;
  names: NamedBy;
  /** A space at the end of an item is in its box: no gap follows. */
  wideSpaces: boolean;
  places: Map<number, Placed>;
  /**
   * Most of the page reads from the right: a thing drawn from x0 to x1 stands
   * at this less x1. Null on a page whose x is as drawn.
   */
  mirror: number | null;
}

interface Side {
  fromRight: boolean;
  arabic: boolean;
}

function sideOf(lines: readonly FlowLine[], page: Page): Side {
  return {
    fromRight: startsRight(lines, countSides(lines), page.mirror !== null),
    arabic: lines.some(({ words }) =>
      words.some(({ text }) => ARABIC_LETTERS.test(text)),
    ),
  };
}

/**
 * The side each line of one cell starts at: that of its paragraph. The line of
 * a paragraph that is only a web address reads as the rest of it does.
 */
function sidesOf(lines: readonly Line[], page: Page): Map<Line, Side> {
  const out = new Map<Line, Side>();
  let open: Line[] = [];
  const close = () => {
    if (open.length === 0) return;
    const side = sideOf(
      open.flatMap((line) => line.words),
      page,
    );
    for (const line of open) out.set(line, side);
    open = [];
  };
  for (const line of lines) {
    if (line.cells.length !== 1) {
      if (line.cells.length > 1) close();
      continue;
    }
    const last = open.at(-1);
    if (last) {
      const step = last.base - line.base;
      const [a, b] = [last.cells[0]!, line.cells[0]!];
      const em = Math.max(last.em, line.em);
      if (
        !(step > 0 && step <= PARAGRAPH * em) ||
        Math.max(last.em, line.em) > 1.25 * Math.min(last.em, line.em) ||
        Math.min(a.x1, b.x1) <= Math.max(a.x0, b.x0)
      )
        close();
    }
    open.push(line);
  }
  close();
  return out;
}

/** An amount with its sign in front, drawn as it is read: "-1,200.00". */
const SIGNED = /^[-+\u2212][\p{Nd}$€£₪][^\p{L}]*[\p{Nd}%]$/u;
/** One by itself in its cell, its sign at the side the cell starts at. */
const SIGN_AT_START = /^[\p{Nd}$€£₪][^\p{L}]*[-+\u2212]$/u;
/** A sentence's sign that a program drew at the wrong end of its line. */
const SIGN_FIRST = /^[.,:;!?؟۔،]$/u;

/** What joins two parts of a date, and stands for it while a cell is read. */
const JOINS_DATE = /^[/.:-]$/;
const NO_JOINT = "\u0000";

/**
 * "15/01/2027" that a program drew as five pieces, the "15" first and at the
 * right: it reads from the right, though each number in it does not. Word does
 * this. Its page shows "2027/01/15", and what was typed is in the drawn order.
 */
function withDateParts(letters: readonly Drawn[], page: Page): Drawn[] {
  const nth = (l: Drawn | undefined) =>
    l?.kind === "digit" ? page.places.get(l.item)!.nth : -1;
  return letters.map((letter, i) => {
    if (!JOINS_DATE.test(letter.text)) return letter;
    const left = nth(letters[i - 1]);
    const right = nth(letters[i + 1]);
    const own = page.places.get(letter.item)!.nth;
    return right >= 0 && right < own && own < left
      ? { ...letter, text: NO_JOINT, joint: letter.text }
      : letter;
  });
}

const withJoint = (letter: Drawn): Drawn =>
  letter.joint ? { ...letter, text: letter.joint } : letter;

/** The letters of a cell in the order they are read. */
function readCell(
  { letters: drawn }: Cell,
  { fromRight, arabic }: Side,
  page: Page,
): Drawn[] {
  const letters = withDateParts(drawn, page);
  const text = letters.map((l) => l.text).join("");
  if (SIGNED.test(text)) return letters;
  if (!fromRight)
    return piecesFromLeft(letters, arabic).flatMap((p) => p.letters) as Drawn[];
  const read = facingBrackets(
    piecesFromRight(letters, arabic).flatMap((p) => p.letters),
  ).map((l) => withJoint(l as Drawn));
  if (SIGN_AT_START.test(text))
    return [letters.at(-1)!, ...letters.slice(0, -1)];
  const sign = read[0]!;
  if (
    SIGN_FIRST.test(sign.text) &&
    read[1]?.kind === "right" &&
    read.some((l) => l.kind === "space")
  )
    return [...read.slice(1), sign];
  return read;
}

/**
 * The letters of a cell as items: one for each run in one font. They stand one
 * after the other as they are read, from the side the page starts at.
 */
function itemsOf(
  cell: Cell,
  side: Side,
  items: readonly TextItemLike[],
  page: Page,
): TextItemLike[] {
  const { mirror } = page;
  const letters = readCell(cell, side, page);
  const total = letters.reduce((sum, l) => sum + (l.x1 - l.x0), 0);
  const scale = total > 0 ? (cell.x1 - cell.x0) / total : 0;
  let x = mirror === null ? cell.x0 : mirror - cell.x1;
  const place = { left: cell.x0 } as const;
  // Where the line starts, seen from its own side: what an indent goes by.
  const against = side.fromRight !== (mirror !== null) && {
    start: AGAINST + (side.fromRight ? -cell.x1 : cell.x0),
  };
  const out: ReadItem[] = [];
  let last: Drawn | undefined;
  for (const letter of letters) {
    const from = items[letter.item]!;
    const width = (letter.x1 - letter.x0) * scale;
    const same =
      last !== undefined &&
      (last.item === letter.item ||
        letter.kind === "space" ||
        (items[last.item]!.fontName === from.fontName &&
          items[last.item]!.height === from.height));
    let item = out.at(-1);
    if (!item || !same) {
      const [a, b, c, d, , f] = from.transform as number[];
      item = {
        str: "",
        dir: side.fromRight ? "rtl" : "ltr",
        transform: [a, b, c, d, x, f],
        width: 0,
        height: from.height,
        fontName: from.fontName,
        hasEOL: false,
        place: { ...place, ...against, centers: [] },
      };
      out.push(item);
    }
    item.str += letter.text;
    item.width += width;
    for (let k = 0; k < letter.text.length; k++)
      item.place.centers.push((letter.x0 + letter.x1) / 2);
    x += width;
    if (letter.kind !== "space") last = letter;
  }
  return out;
}

/**
 * Does the box of an item hold the space at its end? Chrome's does. Where most
 * have a gap after them all the same, the box ends at the last letter, and one
 * without a gap has no space either.
 */
function hasWideSpaces(lines: readonly Line[]): boolean {
  let wide = 0;
  for (const { drawn } of lines)
    drawn?.forEach((item, i) => {
      const last = drawn[i - 1];
      if (last && (/\s$/u.test(last.text) || /^\s/u.test(item.text)))
        wide += item.x0 - last.x1 < SPACE * item.em ? 1 : -1;
    });
  return wide >= 0;
}

/**
 * Two cells of one of pdf.js's lines that are lines of two columns of text: a
 * row of a table may have its cells at two heights as well, but few words.
 */
function isOtherLine(
  a: Cell,
  b: Cell,
  items: readonly TextItemLike[],
  em: number,
): boolean {
  const base = ({ letters }: Cell) =>
    Number((items[letters[0]!.item]!.transform as number[])[5]);
  const isProse = ({ letters }: Cell) =>
    letters.filter((l) => l.kind === "space").length + 1 >= PROSE_WORDS;
  return (
    Math.abs(base(a) - base(b)) > OTHER_LINE * em && isProse(a) && isProse(b)
  );
}

/**
 * Is a vowel sign drawn before its letter, in the order pdf.js has the letters
 * of most words? They are turned here once more, so this is what is expected.
 */
function namesSignsFirst(lines: readonly Line[]): boolean {
  let first = 0;
  for (const { drawn } of lines)
    for (const { text } of drawn ?? [])
      for (const word of text.split(/\s+/u))
        if (!readsFromRight(word)) continue;
        else if (/^\p{M}+\P{M}/u.test(word)) first += 1;
        else if (/\P{M}\p{M}+$/u.test(word)) first -= 1;
  return first >= 0;
}

/**
 * `items` in reading order, or themselves when nothing upright on the page reads
 * from the right. `named`: the file names its letters (`./named-letters`), so
 * what stands for one shape is known.
 */
export function readingItems(
  items: TextItemLike[],
  named = false,
): TextItemLike[] {
  const lines = linesOf(items, named);
  const places = new Map<number, Placed>();
  let lo = Infinity;
  let hi = -Infinity;
  let some = false;
  for (const place of lines.flatMap((line) => line.drawn ?? [])) {
    places.set(place.index, place);
    lo = Math.min(lo, place.x0);
    hi = Math.max(hi, place.x1);
    some ||= readsFromRight(place.text);
  }
  if (!some) return items;
  const lamAlef = lamAlefNames(
    (function* () {
      for (const { text } of places.values()) yield* text.split(/\s+/u);
    })(),
  );
  const page: Page = {
    named,
    names: {
      signsFirst: namesSignsFirst(lines),
      lamAlef,
    },
    wideSpaces: named || hasWideSpaces(lines),
    places,
    mirror: null,
  };
  for (const line of lines) {
    const letters = line.drawn && lettersOfLine(line, page);
    if (!letters) line.drawn = null;
    else {
      line.cells = cellsOf(letters, line.em);
      line.words = line.cells.map(asWords);
    }
  }
  const [right, left] = countSides(lines.flatMap((line) => line.words));
  if (right > left) page.mirror = lo + hi;

  const sides = sidesOf(lines, page);
  const out: TextItemLike[] = [];
  for (const line of lines) {
    const own = items.slice(line.start, line.end);
    const isAsDrawn =
      page.mirror === null &&
      !line.words.some(({ words }) =>
        words.some((w) => readsFromRight(w.text)),
      );
    if (!line.drawn || isAsDrawn) {
      for (const item of own) out.push(item);
      continue;
    }
    const cells = page.mirror === null ? line.cells : [...line.cells].reverse();
    cells.forEach((cell, i) => {
      const side = sides.get(line) ?? sideOf([asWords(cell)], page);
      const read = itemsOf(cell, side, items, page);
      if (i > 0)
        out.push(
          isOtherLine(cells[i - 1]!, cell, items, line.em)
            ? { ...read[0]!, str: "", width: 0, hasEOL: true }
            : BETWEEN_CELLS,
        );
      for (const item of read) out.push(item);
    });
    const end = own.at(-1)!;
    if (end.hasEOL === true) out.push({ ...end, str: "", width: 0 });
  }
  return out;
}
