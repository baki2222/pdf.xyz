/**
 * The printed lines of a right-to-left page, put together again from the
 * pieces poppler cuts them into (2026-12-27).
 *
 * In these scripts a letter can be drawn with no width, inside the letter it
 * joins, or higher than its line, and a vowel sign can lift a word. Poppler
 * then takes the letter for a word, or the word for a line, of its own. Such
 * a piece goes back only where its place is found: one that has none stays as
 * it is, so no letter is lost.
 *
 * Neighbours are looked for in level bands of the page, and every look is
 * counted ({@link Work}): a page made of thousands of pieces in one place
 * costs a bounded amount, and is then left as it was.
 */
import { lineText } from "./page-order";
import type { FlowBlock, FlowLine, FlowWord } from "./parse";
import { ONLY_MARKS, readsFromRight, RIGHT_TO_LEFT } from "./reading-letters";

/** Thrown when a page takes more looking at than any real page does. */
export class TooMuchWork extends Error {}

export class Work {
  constructor(private left: number) {}
  spend(steps: number): void {
    this.left -= steps;
    if (this.left < 0) throw new TooMuchWork();
  }
}

type Extent = Pick<FlowWord, "xMin" | "yMin" | "xMax" | "yMax">;
export const heightOf = (b: Extent) => b.yMax - b.yMin;
const widthOf = (b: Extent) => b.xMax - b.xMin;
const middle = (b: Extent) => (b.yMin + b.yMax) / 2;

/** Two boxes on one level: their middles are this share of a height apart. */
const LEVEL = 0.35;
export const areLevel = (a: Extent, b: Extent) =>
  Math.abs(middle(a) - middle(b)) < LEVEL * Math.min(heightOf(a), heightOf(b));

const BAND_POINTS = 16;
/** A box over more bands than this is looked at from everywhere. */
const TALL_BANDS = 32;

/** Things on a page, found by the height they stand at, in their own order. */
class Bands<T extends object> {
  private readonly bands = new Map<number, Set<T>>();
  private readonly tall = new Set<T>();
  private readonly order = new Map<T, number>();
  constructor(private readonly work: Work) {}

  add(item: T, top: number, bottom: number): void {
    if (!this.order.has(item)) this.order.set(item, this.order.size);
    const from = Math.floor(top / BAND_POINTS);
    const to = Math.floor(bottom / BAND_POINTS);
    if (!(to - from < TALL_BANDS)) {
      this.tall.add(item);
      return;
    }
    // Counted, not `k <= to`: a place no page has can be too far off to add 1 to.
    for (let i = 0; i <= to - from; i++) {
      const band = this.bands.get(from + i);
      if (band) band.add(item);
      else this.bands.set(from + i, new Set([item]));
    }
  }

  /** All that may stand between `top` and `bottom`. */
  near(top: number, bottom: number): T[] {
    const found = new Set(this.tall);
    const from = Math.floor(top / BAND_POINTS);
    const to = Math.floor(bottom / BAND_POINTS);
    if (to - from < 2 * TALL_BANDS) {
      for (let i = 0; i <= to - from; i++)
        for (const item of this.bands.get(from + i) ?? []) found.add(item);
    } else for (const item of this.order.keys()) found.add(item);
    this.work.spend(found.size + 1);
    return [...found].sort((a, b) => this.order.get(a)! - this.order.get(b)!);
  }
}

const byLeft = (a: FlowWord, b: FlowWord) => a.xMin - b.xMin;

/** `line` with `words` in place of its own, as wide and as high as they are. */
export function lineOf(line: FlowLine, words: FlowWord[]): FlowLine {
  const out = {
    ...line,
    words,
    xMin: Infinity,
    xMax: -Infinity,
    yMin: Infinity,
    yMax: -Infinity,
  };
  for (const w of words) {
    out.xMin = Math.min(out.xMin, w.xMin);
    out.xMax = Math.max(out.xMax, w.xMax);
    out.yMin = Math.min(out.yMin, w.yMin);
    out.yMax = Math.max(out.yMax, w.yMax);
  }
  return out;
}

/** `letter` stands inside the box of `word`, as a joined letter can. */
function isInside(letter: FlowWord, word: FlowWord): boolean {
  return (
    letter.xMin >= word.xMin - 0.5 &&
    letter.xMax <= word.xMax &&
    widthOf(letter) < 0.7 * Math.min(widthOf(word), heightOf(word)) &&
    Math.abs(middle(word) - middle(letter)) < LEVEL * heightOf(word)
  );
}

/** Narrower than this is drawn with no width of its own. */
const NO_WIDTH = 0.05;

/** The letters that belong to a word beside or around them, by that word. */
export type LooseLetters = ReadonlyMap<FlowWord, readonly FlowWord[]>;

function looseLetters(
  words: readonly FlowWord[],
  work: Work,
): Map<FlowWord, FlowWord[]> {
  const right = words.filter((w) => readsFromRight(w.text));
  const loose = new Set(right.filter((w) => widthOf(w) < NO_WIDTH));
  // A vowel sign by itself, in the letter it is written on.
  if (right.length > 0)
    for (const w of words) if (ONLY_MARKS.test(w.text)) loose.add(w);
  const wide = right.filter((w) => !loose.has(w));
  const bands = new Bands<FlowWord>(work);
  // A little higher and lower than they are: a loose letter may be, too.
  for (const w of wide) {
    const more = 0.3 * heightOf(w);
    bands.add(w, w.yMin - more, w.yMax + more);
  }
  for (const w of wide) {
    if (w.text.length > 2 || [...w.text].length !== 1) continue;
    const around = bands.near(middle(w), middle(w));
    if (around.some((h) => h !== w && !loose.has(h) && isInside(w, h)))
      loose.add(w);
  }
  const homes = new Map<FlowWord, FlowWord[]>();
  for (const w of loose) {
    let home: FlowWord | null = null;
    let least = Infinity;
    for (const h of bands.near(middle(w), middle(w))) {
      if (loose.has(h) || w.xMin < h.xMin - 1 || w.xMin > h.xMax + 1) continue;
      const apart = Math.abs(middle(h) - middle(w));
      if (apart >= least) continue;
      least = apart;
      home = h;
    }
    if (!home || least >= 0.8 * heightOf(home)) continue;
    const known = homes.get(home);
    if (known) known.push(w);
    else homes.set(home, [w]);
  }
  return homes;
}

/** A page's lines while they are put together. */
interface Lines {
  blocks: FlowBlock[];
  bands: Bands<FlowLine>;
  /** Lines that have gone into another one. */
  gone: Set<FlowLine>;
  loose: Map<FlowWord, FlowWord[]>;
  work: Work;
}

/** Put `word` into `line`, from `yMin` to `yMax`, with its loose letters. */
function addWord(
  { loose, work }: Lines,
  line: FlowLine,
  word: FlowWord,
  [yMin, yMax]: readonly [number, number],
): void {
  work.spend(line.words.length);
  const moved = { ...word, yMin, yMax };
  line.words = [...line.words, moved].sort(byLeft);
  const own = loose.get(word);
  if (own) loose.set(moved, own);
}

/** The one word of a line that is a short one, or null. */
function shortWord(line: FlowLine, letters: number): FlowWord | null {
  const [word, more] = line.words;
  if (!word || more || word.text.length > 2 * letters) return null;
  return [...word.text].length <= letters ? word : null;
}

/**
 * A short word with a vowel sign, a little higher or lower than its line, goes
 * back into the line it stands beside.
 */
function takeBackMarkedWords(lines: Lines): void {
  const { blocks, bands, gone, work } = lines;
  for (const block of blocks)
    for (const line of block.lines) {
      const word = shortWord(line, 5);
      if (!word || !/\p{M}/u.test(word.text)) continue;
      const height = heightOf(word);
      const home = bands.near(word.yMin, word.yMax).find((other) => {
        if (other === line || gone.has(other)) return false;
        const shared =
          Math.min(other.yMax, word.yMax) - Math.max(other.yMin, word.yMin);
        if (shared < 0.45 * height) return false;
        work.spend(other.words.length);
        return other.words.some(
          (w) =>
            readsFromRight(w.text) &&
            word.xMin < w.xMax + 0.1 * height &&
            word.xMax > w.xMin - 0.1 * height,
        );
      });
      if (!home) continue;
      gone.add(line);
      addWord(lines, home, word, [home.yMin, home.yMax]);
      home.xMin = Math.min(home.xMin, word.xMin);
      home.xMax = Math.max(home.xMax, word.xMax);
    }
}

/** Where most words of a line stand. */
function footOf({ words }: FlowLine): number {
  const feet = words.map((w) => w.yMax).sort((a, b) => a - b);
  return feet[feet.length >> 1]!;
}

/** No word of one stands over a word of the other: they can be one line. */
function haveRoom(a: FlowLine, b: FlowLine, work: Work): boolean {
  work.spend(a.words.length * b.words.length);
  return !a.words.some((p) =>
    b.words.some(
      (q) =>
        Math.min(p.xMax, q.xMax) - Math.max(p.xMin, q.xMin) >
        0.4 * Math.min(widthOf(p), widthOf(q)),
    ),
  );
}

/** A word's end may be drawn this share of its height over its line. */
const RAISED = 0.65;

/**
 * The last letters of a word drawn higher than the rest, as Urdu fonts do, go
 * to the line under them that has room there. Not to the nearest line: the
 * one above is often nearer, and has a word in that place.
 */
function takeBackRaisedEnds(lines: Lines): void {
  const { blocks, bands, gone, work } = lines;
  for (const block of blocks)
    for (const line of block.lines) {
      const word = gone.has(line) ? null : shortWord(line, 4);
      if (!word || !readsFromRight(word.text)) continue;
      const height = heightOf(word);
      const [top, bottom] = [
        word.yMax - 0.1 * height,
        word.yMax + RAISED * height,
      ];
      let home: FlowLine | null = null;
      let least = RAISED * height;
      for (const other of bands.near(top, bottom)) {
        if (other === line || gone.has(other) || other.words.length < 2)
          continue;
        if (word.xMin < other.xMin || word.xMax > other.xMax) continue;
        work.spend(other.words.length);
        const up = footOf(other) - word.yMax;
        if (up < -0.1 * height || Math.abs(up) >= least) continue;
        if (!haveRoom(line, other, work)) continue;
        least = Math.abs(up);
        home = other;
      }
      if (!home) continue;
      gone.add(line);
      const foot = footOf(home);
      addWord(lines, home, word, [foot - height, foot]);
    }
}

/**
 * One printed line cut into blocks that stand over each other: the pieces of
 * the other blocks go into the first.
 */
function joinCutLines({ blocks, bands, gone, work }: Lines): void {
  const blockOf = new Map<FlowLine, FlowBlock>();
  for (const block of blocks)
    for (const line of block.lines) blockOf.set(line, block);
  for (const block of blocks)
    for (const line of block.lines) {
      if (gone.has(line) || !RIGHT_TO_LEFT.test(lineText(line))) continue;
      for (const other of bands.near(line.yMin, line.yMax)) {
        if (gone.has(other) || blockOf.get(other) === block) continue;
        if (!areLevel(line, other) || !RIGHT_TO_LEFT.test(lineText(other)))
          continue;
        const shared =
          Math.min(line.xMax, other.xMax) - Math.max(line.xMin, other.xMin);
        const small = Math.min(heightOf(line), heightOf(other));
        if (shared < 0.05 * small || !haveRoom(line, other, work)) continue;
        gone.add(other);
        line.words = [...line.words, ...other.words].sort(byLeft);
        line.xMin = Math.min(line.xMin, other.xMin);
        line.xMax = Math.max(line.xMax, other.xMax);
      }
    }
}

export interface MendedPage {
  /** Beside the blocks that were given; one can have lost all its lines. */
  blocks: FlowBlock[];
  loose: LooseLetters;
}

/** `blocks` with every piece that was cut off in its place again. */
export function mendedLines(
  blocks: readonly FlowBlock[],
  work: Work,
): MendedPage {
  const loose = looseLetters(
    blocks.flatMap((b) => b.lines.flatMap((l) => l.words)),
    work,
  );
  const away = new Set([...loose.values()].flat());
  const bands = new Bands<FlowLine>(work);
  const own = blocks.map((block) => ({
    ...block,
    lines: block.lines.flatMap((line) => {
      const words = line.words.filter((w) => !away.has(w));
      if (words.length === 0) return [];
      const mine =
        words.length < line.words.length ? lineOf(line, words) : { ...line };
      bands.add(mine, mine.yMin, mine.yMax);
      return [mine];
    }),
  }));
  const lines: Lines = { blocks: own, bands, gone: new Set(), loose, work };
  takeBackMarkedWords(lines);
  takeBackRaisedEnds(lines);
  joinCutLines(lines);
  return {
    blocks: own.map((block) => ({
      ...block,
      lines: block.lines.filter((line) => !lines.gone.has(line)),
    })),
    loose,
  };
}

/**
 * The lines of a block with those joined that stand side by side with hardly
 * a gap: poppler cuts a line at a vowel sign or a raised letter.
 */
export function wholeLines(lines: readonly FlowLine[], work: Work): FlowLine[] {
  const out: { line: FlowLine; right: boolean; joined: boolean }[] = [];
  const bands = new Bands<(typeof out)[number]>(work);
  for (const line of lines) {
    const right = RIGHT_TO_LEFT.test(lineText(line));
    const home = bands.near(line.yMin, line.yMax).find((own) => {
      const gap = Math.max(
        line.xMin - own.line.xMax,
        own.line.xMin - line.xMax,
      );
      const small = Math.min(heightOf(own.line), heightOf(line));
      return (
        (own.right || right) && areLevel(own.line, line) && gap < 0.6 * small
      );
    });
    if (!home) {
      const own = { line: { ...line }, right, joined: false };
      out.push(own);
      bands.add(own, line.yMin, line.yMax);
      continue;
    }
    const known = home.line;
    if (!home.joined) known.words = [...known.words];
    for (const word of line.words) known.words.push(word);
    known.xMin = Math.min(known.xMin, line.xMin);
    known.xMax = Math.max(known.xMax, line.xMax);
    known.yMin = Math.min(known.yMin, line.yMin);
    known.yMax = Math.max(known.yMax, line.yMax);
    home.right ||= right;
    home.joined = true;
    bands.add(home, known.yMin, known.yMax);
  }
  for (const own of out) if (own.joined) own.line.words.sort(byLeft);
  return out.map((own) => own.line);
}
