/**
 * A page of Arabic, Hebrew, Persian or Urdu in the order it is read in
 * (2026-12-27).
 *
 * Poppler gives every page as it is drawn, from left to right. All that makes
 * paragraphs, columns and tables of it (`./flow`, `./ruled-flow`) knows pages
 * that start at the left. So such a page is turned before they see it: the
 * letters of each line are put in reading order (`./reading-letters`), and
 * where most of the page reads from the right, the whole page is mirrored, so
 * that the first column is the leftmost. Each word keeps where and how it is
 * drawn (`FlowWord.drawn`) for its size, colour and place.
 *
 * A page without a right-to-left letter is not touched: it is the same object.
 * So is one whose letters do not come out as they went in, and one that takes
 * more work than a real page does.
 *
 * It goes by the boxes of the words alone. Where poppler gives several letters
 * one box, as with vowel signs, an order can be wrong that the glyphs would
 * show.
 */
import { lamAlefNames } from "./lam-alef";
import { startsRight } from "./line-side";
import { lineText } from "./page-order";
import type {
  DrawnWord,
  FlowBlock,
  FlowLine,
  FlowPage,
  FlowWord,
} from "./parse";
import {
  ARABIC_LETTERS,
  bracketPair,
  drawnParts,
  inReadingOrder,
  JOINS_NEXT,
  kindOf,
  NON_JOINER,
  ONLY_MARKS,
  plainLetters,
  readsFromLeft,
  readsFromRight,
  RIGHT_TO_LEFT,
  type DrawnLetter,
  type NamedBy,
  type Piece,
} from "./reading-letters";
import {
  paragraphPlaces,
  signedAlone,
  withJoint,
  withLastSign,
  withWholeNumbers,
  type NumberSide,
} from "./reading-numbers";
import {
  areLevel,
  heightOf,
  lineOf,
  type LooseLetters,
  mendedLines,
  TooMuchWork,
  wholeLines,
  Work,
} from "./reading-lines";

/** What the file says of the program that drew the page. */
export interface PageProgram {
  /**
   * It draws a number at the start of an Arabic paragraph as Unicode has it
   * (`./reading-numbers`). Unknown, it is read as Word draws it.
   */
  byUnicode?: boolean;
}

export interface ReadPage {
  page: FlowPage;
  /** What x is counted from on a mirrored page: a box at x is drawn at this less x. */
  mirror: number | null;
}

/**
 * Looks at one thing beside another that a page may cost. A page of 60 lines
 * and 5,000 words takes some 10,000.
 */
export const PAGE_LOOKS = 2_000_000;

/** A line's height in letters' own size (poppler's box is that much higher). */
const LINE_EMS = 1.3;
/** A wider gap than this ends a cell. */
const CELL_EMS = 2;
/** A narrower one is inside a word. */
const WORD_GAP_EMS = 0.06;
const TOUCHING_EMS = 0.03;
/** So is one beside a letter with a sign on it, which some printers set wide. */
const MARKED_GAP_EMS = 0.14;

const HAS_MARK = /\p{M}/u;

/** Text written up or down the page: it stays as poppler gives it. */
export function isSideways({ lines }: FlowBlock): boolean {
  return lines.some((line) => {
    const { words } = line;
    const height = heightOf(line);
    const width = line.xMax - line.xMin;
    if (height <= width) return false;
    if (words.length === 1)
      return (
        height > 1.5 * width &&
        (words[0]!.text.match(/\P{M}/gu) ?? []).length > 4
      );
    const first = words[0]!;
    const last = words[words.length - 1]!;
    return first.yMax <= last.yMin || last.yMax <= first.yMin;
  });
}

/** How many words of `lines` read from the right, and how many from the left. */
function countSides(lines: readonly FlowLine[]): [number, number] {
  let right = 0;
  let left = 0;
  for (const { words } of lines)
    for (const { text } of words)
      if (readsFromRight(text)) right += 1;
      else if (readsFromLeft(text)) left += 1;
  return [right, left];
}

/** Does the file name a vowel sign before its letter? Most do not. */
function namesSignsFirst(blocks: readonly FlowBlock[]): boolean {
  let first = 0;
  for (const { lines } of blocks)
    for (const { words } of lines)
      for (const { text } of words)
        if (/^\p{M}+\P{M}/u.test(text)) first += 1;
        else if (/\P{M}\p{M}+$/u.test(text)) first -= 1;
  return first > 0;
}

function* textsOf(lines: readonly FlowLine[]): Generator<string> {
  for (const { words } of lines) for (const { text } of words) yield text;
}

/** What is the same for a whole page while its lines are read. */
interface PageSide {
  loose: LooseLetters;
  names: NamedBy;
  /** The page reads from the right, mirrored at this x. */
  mirror: number | null;
  byUnicode: boolean;
  isAtRightEdge: (block: Extent) => boolean;
}

/** What is the same for a whole block, and where a line stands in it. */
interface BlockSide extends NumberSide {
  fromRight: boolean;
}

const letter = (text: string, x0: number, x1: number): DrawnLetter => ({
  text,
  x0,
  x1,
  kind: kindOf(text),
});

/** The letters of a word side by side over its box. */
function lettersOf(
  word: FlowWord,
  parts: readonly string[],
  loose: readonly FlowWord[],
): DrawnLetter[] {
  const step = (word.xMax - word.xMin) / Math.max(1, parts.length);
  const out = parts.map((text, i) =>
    letter(text, word.xMin + i * step, word.xMin + (i + 1) * step),
  );
  for (const { text, xMin } of loose) {
    const own = plainLetters(text);
    const at = Math.max(
      0,
      out.findIndex((l) => xMin <= l.x1),
    );
    const on = out[at];
    if (!on) out.push(letter(own, word.xMin, word.xMax));
    else if (ONLY_MARKS.test(own)) on.text += own;
    else out[at] = { ...on, text: on.text + own };
  }
  return out;
}

/** The letters of a line as they are drawn, with a space between its words. */
function drawnLine(
  line: FlowLine,
  em: number,
  side: BlockSide,
  { loose, names }: PageSide,
): DrawnLetter[] {
  const right = RIGHT_TO_LEFT.test(lineText(line));
  const out: DrawnLetter[] = [];
  let end = 0;
  line.words.forEach((word, i) => {
    const own = loose.get(word) ?? [];
    const parts = right ? drawnParts(word.text, names) : [...word.text];
    const letters = lettersOf(word, parts, own);
    const gap = word.xMin - end;
    const before = line.words[i - 1];
    const first = letters[0];
    const marked =
      right && before !== undefined && HAS_MARK.test(before.text + word.text);
    // Of the lower of the two: a sign can make a word's box a half higher.
    const inside = marked
      ? (MARKED_GAP_EMS * Math.min(heightOf(before), heightOf(word))) / LINE_EMS
      : WORD_GAP_EMS * em;
    if (before && !((right || side.fromRight) && gap < inside))
      out.push(letter(" ", end, word.xMin));
    else if (
      before &&
      first &&
      Math.abs(gap) < TOUCHING_EMS * em &&
      readsFromRight(out.at(-1)?.text ?? "") &&
      readsFromRight(first.text) &&
      JOINS_NEXT.test(first.text) &&
      own.length === 0 &&
      !loose.has(before) &&
      !HAS_MARK.test(word.text + before.text)
    )
      first.text += NON_JOINER;
    for (const l of letters) out.push(l);
    end = Math.max(end, word.xMax);
  });
  return out;
}

/** The cells of a line: a wide space ends one. */
function cellsOf(line: readonly DrawnLetter[], em: number): DrawnLetter[][] {
  const cells: DrawnLetter[][] = [[]];
  for (const l of line)
    if (l.kind === "space" && l.x1 - l.x0 > CELL_EMS * em) cells.push([]);
    else cells[cells.length - 1]!.push(l);
  return cells.filter((cell) => cell.length > 0);
}

function reach(letters: readonly DrawnLetter[]): [number, number] {
  let x0 = Infinity;
  let x1 = -Infinity;
  for (const l of letters) {
    if (l.x0 < x0) x0 = l.x0;
    if (l.x1 > x1) x1 = l.x1;
  }
  return [x0, x1];
}

/** A word being put together: its place in reading order, and as drawn. */
interface Made {
  letters: DrawnLetter[];
  x0: number;
  x1: number;
}

/**
 * The words of the pieces of a cell, each where it stands when the cell runs
 * from left to right between the same edges.
 */
function wordsOf(pieces: readonly Piece[], fromRight: boolean, sum: number) {
  const out: Made[] = [];
  let open: Made | null = null;
  for (const { letters, against } of pieces) {
    const [a, z] = reach(letters);
    for (const l of letters) {
      if (l.kind === "space") {
        open = null;
        continue;
      }
      // Turned with its line, and once more inside a piece that runs against it.
      let [x0, x1] = fromRight ? [sum - l.x1, sum - l.x0] : [l.x0, l.x1];
      if (against) {
        const both = fromRight ? 2 * sum - a - z : a + z;
        [x0, x1] = [both - x1, both - x0];
      }
      if (!open) out.push((open = { letters: [], x0, x1 }));
      open.letters.push(l);
      open.x0 = Math.min(open.x0, x0);
      open.x1 = Math.max(open.x1, x1);
    }
  }
  return out;
}

const textOf = (letters: readonly DrawnLetter[]) =>
  letters.map((l) => l.text).join("");
/** A sentence's sign that poppler gives before the sentence's first word. */
const SIGN_FIRST = /^([.,:;!?؟۔،]+)(?=[\u0590-\u08ff])/u;

/** The pieces of one cell in reading order. */
function piecesOf(cell: readonly DrawnLetter[], side: BlockSide): Piece[] {
  const { fromRight, arabic } = side;
  if (!fromRight) return inReadingOrder(cell, fromRight, arabic);
  const alone = signedAlone(textOf(cell));
  if (alone === "asDrawn") return [{ letters: [...cell], against: true }];
  if (alone === "signFirst")
    return [
      { letters: [cell.at(-1)!], against: false },
      { letters: cell.slice(0, -1), against: true },
    ];
  const whole = withWholeNumbers(withLastSign(cell, side), side);
  return inReadingOrder(whole, fromRight, arabic).map((piece) => ({
    ...piece,
    letters: piece.letters.map(withJoint),
  }));
}

/**
 * Which words are numbers read before a Latin word at their right. Word draws
 * "USD 500" at the start of an Arabic line with the number at the left, and a
 * browser with the number at the right; both are read "500 USD".
 */
function leadingNumbers(made: readonly Made[], texts: readonly string[]) {
  const out = made.map(() => false);
  for (let i = made.length - 2; i >= 0; i--) {
    const [text, next] = [texts[i]!, texts[i + 1]!];
    if (/\p{L}/u.test(text) || !/\p{Nd}/u.test(text)) continue;
    // "Windows 11, Office" goes on from the word before it.
    if (i > 0 && readsFromLeft(texts[i - 1]!)) continue;
    const isPhrase = out[i + 1] || readsFromLeft(next);
    out[i] =
      isPhrase && made[i + 1]!.letters[0]!.x0 > made[i]!.letters.at(-1)!.x0;
  }
  return out;
}

/** The words of one cell in reading order, `x` counted from the page's side. */
function readCell(
  cell: readonly DrawnLetter[],
  side: BlockSide,
  mirror: number | null,
  line: FlowLine,
): FlowWord[] {
  const { fromRight } = side;
  const [x0, x1] = reach(cell);
  const pieces = piecesOf(cell, side);
  const made = wordsOf(pieces, fromRight, x0 + x1);
  const texts = made.map((m) => textOf(m.letters));
  const sign = fromRight && made.length > 1 ? SIGN_FIRST.exec(texts[0]!) : null;
  if (sign) {
    texts[0] = texts[0]!.slice(sign[1]!.length);
    texts[texts.length - 1] += sign[1]!;
  }
  // The cell keeps its width and its place, seen from the page's side.
  const shift = mirror === null ? 0 : mirror - x1 - x0;
  const { yMin, yMax } = line;
  const leads = fromRight ? leadingNumbers(made, texts) : [];
  return made.map((m, i): FlowWord => {
    const [from, to] = reach(m.letters);
    const drawn: DrawnWord = {
      text: textOf([...m.letters].sort((a, b) => a.x0 - b.x0)),
      box: [from, yMin, to, yMax],
      fromRight,
      ...(leads[i] ? { leads: true as const } : {}),
    };
    return {
      text: texts[i]!.normalize("NFC"),
      xMin: m.x0 + shift,
      xMax: m.x1 + shift,
      yMin,
      yMax,
      drawn,
    };
  });
}

/** One line in reading order. */
function readLine(line: FlowLine, side: BlockSide, page: PageSide): FlowLine {
  const right = RIGHT_TO_LEFT.test(lineText(line));
  const { fromRight } = side;
  // A line of another script on a page that is not mirrored stays as it is.
  if (!right && !fromRight && page.mirror === null) return line;
  const em = heightOf(line) / LINE_EMS;
  const words = cellsOf(drawnLine(line, em, side, page), em).flatMap((cell) =>
    readCell(cell, side, page.mirror, line),
  );
  words.sort((a, b) => a.xMin - b.xMin);
  if (words.length === 0) return line;
  const { yMin, yMax } = line;
  return { ...lineOf(line, words), yMin, yMax, ordered: true };
}

/** Pieces of one printed line, side by side, in reading order. */
function sortLevelPieces(lines: FlowLine[], work: Work): void {
  for (let i = 1; i < lines.length; i++)
    for (let k = i; k > 0; k--) {
      const [a, b] = [lines[k - 1]!, lines[k]!];
      work.spend(1);
      if (!areLevel(a, b) || b.xMin >= a.xMin) break;
      [lines[k - 1], lines[k]] = [b, a];
    }
}

/** A list's number or bullet by itself. */
const LABEL = /^(?:[\p{Nd}\p{L}]{1,3}[.)]|[•●▪·–-])$/u;
/** So many heights from its item, at most. */
const LABEL_GAP = 2.5;

/** The lines with a list's number joined to its item, which a tab cut off. */
function withLabels(lines: readonly FlowLine[]): FlowLine[] {
  const out: FlowLine[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const label = lines[i]!;
    const item = out.at(-1);
    const gap = item ? item.xMin - label.xMax : -1;
    if (
      item &&
      label.words.length === 1 &&
      LABEL.test(label.words[0]!.text) &&
      areLevel(label, item) &&
      gap >= 0 &&
      gap < LABEL_GAP * Math.min(heightOf(label), heightOf(item))
    )
      out[out.length - 1] = lineOf(label, [...label.words, ...item.words]);
    else out.push(label);
  }
  return out.reverse();
}

/** A block whose lines are whole, and the side it starts at. */
interface SidedBlock {
  block: FlowBlock;
  lines: FlowLine[];
  side: BlockSide;
}

/**
 * Where each line that starts at the right stands in its paragraph, which
 * poppler can have in several blocks.
 */
function placesOf(blocks: readonly SidedBlock[], work: Work) {
  const lines = blocks.flatMap((b) => (b.side.fromRight ? b.lines : []));
  const places = paragraphPlaces(
    lines.map((line) => {
      const first = line.words.reduce((a, b) => (b.xMax > a.xMax ? b : a));
      return {
        x0: line.xMin,
        x1: line.xMax,
        base: line.yMax,
        em: heightOf(line) / LINE_EMS,
        word: first.xMax - first.xMin,
        isNumbered: /\p{Nd}/u.test(first.text),
      };
    }),
    (steps) => work.spend(steps),
  );
  return new Map(lines.map((line, i) => [line, places[i]!]));
}

function sidedBlock(block: FlowBlock, page: PageSide, work: Work): SidedBlock {
  const lines = wholeLines(block.lines, work);
  const counts = countSides(lines);
  const side: BlockSide = {
    fromRight:
      startsRight(lines, counts, page.mirror !== null) ||
      (counts[0] > 0 && page.isAtRightEdge(blockReach(lines))),
    arabic: lines.some((l) => ARABIC_LETTERS.test(lineText(l))),
  };
  return { block, lines, side };
}

function readBlock(
  { block, lines, side }: SidedBlock,
  places: ReturnType<typeof placesOf>,
  page: PageSide,
  work: Work,
): FlowBlock {
  const read = lines.map((line) => {
    const place = places.get(line);
    const starts = page.byUnicode && place?.starts === true;
    const wraps = place?.wraps === true;
    return readLine(line, { ...side, starts, wraps }, page);
  });
  if (page.mirror !== null) sortLevelPieces(read, work);
  return { ...block, lines: withLabels(read) };
}

/** A block that is not read, seen from the page's side. */
function mirrored(block: FlowBlock, mirror: number | null): FlowBlock {
  if (mirror === null) return block;
  const turned = <T extends FlowWord | FlowLine>(b: T): T => ({
    ...b,
    xMin: mirror - b.xMax,
    xMax: mirror - b.xMin,
  });
  return {
    ...block,
    lines: block.lines.map((line) => ({
      ...turned(line),
      words: line.words.map((w) => ({
        ...turned(w),
        drawn: {
          text: w.text,
          box: [w.xMin, w.yMin, w.xMax, w.yMax] as const,
          fromRight: false,
        },
      })),
    })),
  };
}

/** A page that is not read, seen from its right side. */
export function mirroredPage(page: FlowPage): FlowPage {
  let lo = Infinity;
  let hi = -Infinity;
  for (const { lines } of page.blocks)
    for (const { xMin, xMax } of lines) {
      lo = Math.min(lo, xMin);
      hi = Math.max(hi, xMax);
    }
  return { ...page, blocks: page.blocks.map((b) => mirrored(b, lo + hi)) };
}

type Extent = Pick<FlowLine, "xMin" | "xMax">;
const blockReach = (lines: readonly FlowLine[]): Extent => ({
  xMin: lines.reduce((x, l) => Math.min(x, l.xMin), Infinity),
  xMax: lines.reduce((x, l) => Math.max(x, l.xMax), -Infinity),
});

/** Two edges this near are one, in points. */
const SAME_EDGE = 2;
/** So many lines that end at one edge make it the side they start at. */
const LINES_AT_EDGE = 3;

/**
 * Does a block start at the right by where it stands? A line with more Latin
 * words than Arabic ones, "Windows 11 ועוד", does where lines that are sure to
 * end at its right edge, and twice as many as start at its left one.
 */
function rightEdges(lines: readonly FlowLine[]): (block: Extent) => boolean {
  const count = (xs: readonly number[]) => {
    const seen = new Map<number, number>();
    for (const x of xs.map(Math.round)) seen.set(x, (seen.get(x) ?? 0) + 1);
    return (x: number) => {
      let n = 0;
      for (let k = -SAME_EDGE; k <= SAME_EDGE; k++)
        n += seen.get(Math.round(x) + k) ?? 0;
      return n;
    };
  };
  const rights = count(lines.map((l) => l.xMax));
  const lefts = count(lines.map((l) => l.xMin));
  const sure = count(
    lines.flatMap((l) => {
      const [right, left] = countSides([l]);
      return right > left ? [l.xMax] : [];
    }),
  );
  return ({ xMin, xMax }) =>
    sure(xMax) > 0 && rights(xMax) >= Math.max(LINES_AT_EDGE, 2 * lefts(xMin));
}

/** The page in reading order; `mend` puts poppler's cut lines together first. */
function readPage(
  page: FlowPage,
  mend: boolean,
  work: Work,
  { byUnicode = false }: PageProgram = {},
): ReadPage {
  const sideways = page.blocks.map(isSideways);
  const upright = page.blocks.map((block, i) =>
    sideways[i] ? { ...block, lines: [] } : block,
  );
  const { blocks, loose } = mend
    ? mendedLines(upright, work)
    : { blocks: upright, loose: new Map<FlowWord, FlowWord[]>() };
  const lines = blocks.flatMap((b) => b.lines);
  let lo = Infinity;
  let hi = -Infinity;
  for (const { xMin, xMax } of lines) {
    lo = Math.min(lo, xMin);
    hi = Math.max(hi, xMax);
  }
  const [right, left] = countSides(lines);
  const side: PageSide = {
    loose,
    names: {
      signsFirst: namesSignsFirst(blocks),
      lamAlef: lamAlefNames(textsOf(lines)),
    },
    mirror: right > left ? lo + hi : null,
    byUnicode,
    isAtRightEdge: right > left ? rightEdges(lines) : () => false,
  };
  const sided = blocks.map((block) => sidedBlock(block, side, work));
  const places = placesOf(sided, work);
  const read = blocks.flatMap((block, i) => {
    if (sideways[i]) return [mirrored(page.blocks[i]!, side.mirror)];
    return block.lines.length > 0
      ? [readBlock(sided[i]!, places, side, work)]
      : [];
  });
  return { page: { ...page, blocks: read }, mirror: side.mirror };
}

const COUNTS = /[\p{L}\p{N}\p{M}\p{P}\p{S}]/u;

/** How often each letter, digit and sign is on the page. */
export function lettersOnPage({ blocks }: FlowPage): Map<string, number> {
  const out = new Map<string, number>();
  for (const { lines } of blocks)
    for (const { words } of lines)
      for (const { text } of words)
        for (const char of plainLetters(text).normalize("NFD")) {
          if (!COUNTS.test(char)) continue;
          const key = bracketPair(char);
          out.set(key, (out.get(key) ?? 0) + 1);
        }
  return out;
}

function sameLetters(a: FlowPage, b: FlowPage): boolean {
  const [before, after] = [lettersOnPage(a), lettersOnPage(b)];
  return (
    before.size === after.size &&
    [...before].every(([char, count]) => after.get(char) === count)
  );
}

/**
 * Is there upright text here that reads from the right? Digits and signs of
 * Arabic in an English page are drawn as they are read.
 */
const needsReading = (page: FlowPage) =>
  page.blocks.some(
    (block) =>
      block.lines.some(({ words }) =>
        words.some(({ text }) => readsFromRight(text)),
      ) && !isSideways(block),
  );

/**
 * `page` in reading order. The same object when nothing on it reads from the
 * right, when a letter would be lost or made by any reading, and when it takes
 * more than `looks` to read. `read` is a test seam.
 */
export function readingPage(
  page: FlowPage,
  looks = PAGE_LOOKS,
  read = readPage,
  program: PageProgram = {},
): ReadPage {
  if (!needsReading(page)) return { page, mirror: null };
  try {
    for (const mend of [true, false]) {
      const made = read(page, mend, new Work(looks), program);
      if (sameLetters(page, made.page)) return made;
    }
  } catch (error) {
    if (!(error instanceof TooMuchWork)) throw error;
  }
  return { page, mirror: null };
}
