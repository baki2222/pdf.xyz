/**
 * The lines of a slide in Arabic, Hebrew, Persian or Urdu, in the order they
 * are read in (2026-12-27).
 *
 * The page reader (`./page-scan`) has a line's letters as they are painted,
 * from left to right, and wrote them so. PowerPoint turns such a line round by
 * itself, so every word stood on the slide back to front. Here the letters of
 * each line with such a script are put in reading order by the rules PDF to
 * Word reads by (`../pdf-text/reading-letters`), each with its own size, colour
 * and link.
 *
 * Word and LibreOffice paint such a line in pieces, the rightmost first, and a
 * vowel sign higher or lower than its letter. So the pieces of a line are put
 * together first, by where they stand.
 *
 * A page without a letter of these scripts is not touched, and neither is one
 * that takes more looking at than a real page does.
 */
import { startsRight } from "../pdf-text/line-side";
import type { FlowLine } from "../pdf-text/parse";
import {
  ARABIC_LETTERS,
  inReadingOrder,
  JOINS_NEXT,
  isBracket,
  kindOf,
  NON_JOINER,
  ONLY_MARKS,
  plainLetters,
  readsFromLeft,
  readsFromRight,
  type DrawnLetter,
} from "../pdf-text/reading-letters";
import { TooMuchWork, Work } from "../pdf-text/reading-lines";
import { arabicLanguage } from "./docx-direction";
import type { ScannedRun } from "./page-scan";

type Style = Omit<ScannedRun, "text">;

/** What is needed of a painted glyph, in points of the page. */
export interface PaintedGlyph {
  op: number;
  ox: number;
  oy: number;
  /** The way its line runs, as a unit vector. */
  dx: number;
  dy: number;
  advance: number;
  size: number;
  unicode: string;
  isSpace: boolean;
  /** Painted in the order it is read in, over a scan. */
  mirrored?: true;
  run: Style;
}

/** One line in reading order. */
export interface ReadLine<G> {
  /** Its letters as painted, from left to right, without spaces. */
  painted: G[];
  runs: ScannedRun[];
  /** It starts at the right. */
  fromRight: boolean;
}

export interface ReadLines<G> {
  lines: ReadLine<G>[];
  /**
   * The other lines: the number of one that stays as it was given, or what is
   * left of one that did not go whole into those above.
   */
  others: (number | G[])[];
}

/** The vowel signs of these scripts. */
const SIGNS = /^[\u0590-\u08ff\ufe20-\ufe2f]+$/u;
/** Is it drawn on the letter beside it: a sign, or a part of a joined shape? */
const isOnLetter = (g: PaintedGlyph, text: string) =>
  ONLY_MARKS.test(text)
    ? SIGNS.test(text)
    : g.advance < 0.01 * g.size && readsFromRight(text);

/** Looks at one piece beside another that a page may cost. */
const PAGE_LOOKS = 2_000_000;
/** Off the baseline by more than this many ems: another line. */
const BASELINE_EM = 0.35;
/**
 * Where two scripts meet PowerPoint leaves the room of a space and does not
 * paint it: two pieces of a line stand this near there, in ems.
 */
const PIECE_GAP_EM = 0.6;
/** And elsewhere this, beside the space: more is what two cells have. */
const BARE_GAP_EM = 0.34;
/** The letters of one piece, as the page reader has them, up to this. */
const LINE_GAP_EM = 1.6;
const OVERLAP_EM = 0.3;
/** Without a painted space, a wider gap than this is one. */
const SPACE_GAP_EM = 0.18;
/** With one, a gap need only be there. */
const PAINTED_SPACE_EM = 0.05;
/** A piece starts anew where its letters go back by more than this. */
const BACK_EM = 0.1;
/** And after room that a letter of another piece could stand in. */
const ROOM_EM = 0.12;
/** A sign this near a letter's edge, in its widths, may be the next one's. */
const EDGE = 0.1;
/** Two letters nearer than this touch. */
const TOUCHING_EM = 0.03;
/** Pieces that touch are few if there are so many letters to each. */
const LETTERS_TO_A_STOP = 5;
/** Beside another script or a sign less room is a space. */
const PARTED_GAP_EM = 0.09;
/** Two widths that are one, but for rounding. */
const SAME_WIDTH = 0.01;
/** So many times the usual space is no space. */
const WIDE_SPACE = 1.4;
/** Points of page height that are looked through together. */
const BAND = 16;
/** A letter at a word's end is so many times as wide as where it joins. */
const WORD_END = 1.5;
const HAS_MARK = /\p{M}/u;
/** What the reader takes an unpainted space to be, in ems. */
const SPACE_EM = 0.25;

/** A letter with its signs, and where it stands along its line. */
interface Letter<G> {
  glyph: G;
  /** The glyphs of its signs. */
  signs: G[];
  text: string;
  x0: number;
  x1: number;
}
interface Piece<G> {
  /** Which of the lines that were given it is from. */
  from: number;
  letters: Letter<G>[];
  x0: number;
  x1: number;
  /** The widest space in the line it is from. */
  gap: number;
  /** Where its baseline is, across the line. */
  base: number;
  em: number;
}
interface Row<G> {
  pieces: Piece<G>[];
  /** The lines its pieces are from. */
  from: Set<number>;
  x1: number;
  base: number;
  em: number;
  /** The widest space in it. */
  gap: number;
}

const ALEF_LAM = /^([\u0622\u0623\u0625\u0627])\u0644$/u;
/** A glyph's letters as they are read: some files name lam-alef as painted. */
function lettersOf(unicode: string): string {
  const plain = plainLetters(unicode);
  return ALEF_LAM.test(plain) ? [...plain].reverse().join("") : plain;
}

const along = (g: PaintedGlyph) => g.ox * g.dx + g.oy * g.dy;
const across = (g: PaintedGlyph) => g.oy * g.dx - g.ox * g.dy;

/**
 * Do the marks of this page come before their letters, in the order it is
 * painted? A programme that paints a word from its left end does that.
 */
function marksComeFirst(lines: readonly (readonly PaintedGlyph[])[]): boolean {
  let first = 0;
  for (const glyphs of lines)
    glyphs.forEach((g, i) => {
      if (!isOnLetter(g, g.unicode)) return;
      const letter = (other: PaintedGlyph | undefined) =>
        !!other && !other.isSpace;
      const [before, after] = [letter(glyphs[i - 1]), letter(glyphs[i + 1])];
      if (g.mirrored) first -= 1;
      else if (after && !before) first += 1;
      else if (before && !after) first -= 1;
    });
  return first >= 0;
}

/** Is `g` painted inside the room of `letter`, and not at its edge? */
function isWithin<G extends PaintedGlyph>(g: G, letter: Letter<G> | undefined) {
  if (!letter) return false;
  const x = along(g);
  const edge = EDGE * (letter.x1 - letter.x0);
  return (
    x > letter.x0 + edge &&
    x < letter.x1 - edge &&
    Math.abs(across(g) - across(letter.glyph)) < letter.glyph.size
  );
}

/** Is `part` painted where the wider `shape` is: two letters as one shape? */
const isPartOf = <G extends PaintedGlyph>(part: Letter<G>, shape: Letter<G>) =>
  part.x0 >= shape.x0 &&
  part.x1 < shape.x1 - EDGE * (shape.x1 - shape.x0) &&
  readsFromRight(part.text) &&
  readsFromRight(shape.text) &&
  Math.abs(across(part.glyph) - across(shape.glyph)) < shape.glyph.size / 2;

/** The letters of the page, each with its signs, by the line they are from. */
function lettersWithSigns<G extends PaintedGlyph>(
  lines: readonly (readonly G[])[],
): Letter<G>[][] {
  const first = marksComeFirst(lines);
  const out: Letter<G>[][] = [];
  /** Glyphs drawn on a letter, between two letters as they are painted. */
  let between: { text: string; glyph: G }[] = [];
  let last: Letter<G> | undefined;
  let home: Letter<G>[] = [];
  const share = (next: Letter<G> | undefined) => {
    const own = between.map((sign) => {
      const [before, after] = [
        isWithin(sign.glyph, last),
        isWithin(sign.glyph, next),
      ];
      const isNext = before === after ? first : after;
      return { ...sign, to: (isNext ? next : last) ?? last ?? next };
    });
    // Those of one letter are read from the right, as the shape is.
    if (first) own.reverse();
    for (const { text, glyph, to } of own) {
      if (!to) continue;
      to.text += text;
      to.signs.push(glyph);
      // Over a scan a sign has room of its own, beside its letter.
      if (glyph.mirrored) to.x0 = Math.min(to.x0, along(glyph));
    }
    between = [];
  };
  for (const glyphs of lines) {
    const own: Letter<G>[] = [];
    out.push(own);
    for (const glyph of glyphs) {
      if (glyph.isSpace) continue;
      const text = lettersOf(glyph.unicode);
      if (isOnLetter(glyph, text)) {
        between.push({ text, glyph });
        continue;
      }
      const x0 = along(glyph);
      const next: Letter<G> = {
        glyph,
        signs: [],
        text,
        x0,
        x1: x0 + glyph.advance,
      };
      share(next);
      if (last && isPartOf(last, next)) {
        home.pop();
        next.text += last.text;
        next.signs.push(last.glyph, ...last.signs);
      }
      last = next;
      home = own;
      own.push(next);
    }
  }
  share(undefined);
  return out;
}

function piecesOf<G extends PaintedGlyph>(
  letters: readonly Letter<G>[],
  from: number,
): Piece<G>[] {
  const out: Piece<G>[] = [];
  let open: Piece<G> | undefined;
  let widest = 0;
  for (const letter of letters) {
    const { size } = letter.glyph;
    const base = across(letter.glyph);
    const before = open?.letters.at(-1);
    const back = !!before && letter.x0 < before.x0 - BACK_EM * size;
    const room = open ? letter.x0 - open.x1 : 0;
    if (!back && room < LINE_GAP_EM * size) widest = Math.max(widest, room);
    if (!open || back || room > ROOM_EM * size) {
      open = {
        from,
        letters: [],
        x0: letter.x0,
        x1: letter.x1,
        gap: 0,
        base,
        em: size,
      };
      out.push(open);
    }
    open.letters.push(letter);
    open.x0 = Math.min(open.x0, letter.x0);
    open.x1 = Math.max(open.x1, letter.x1);
    if (size > open.em) [open.em, open.base] = [size, base];
  }
  for (const piece of out) piece.gap = widest;
  return out;
}

const bandOf = (base: number) => Math.floor(base / BAND);

/**
 * The painted spaces of a page, found by where they stand.
 *
 * Word and PowerPoint write a shape of two letters as wide as it is ("\u0636\u064a"
 * at a word's end) as the two and a space between, all three of one width. That
 * space is none.
 */
class Spaces {
  private readonly spaces: SpaceBands = new Map();
  private readonly fillers: SpaceBands = new Map();

  constructor(lines: readonly (readonly PaintedGlyph[])[]) {
    const all = lines.flatMap((glyphs) =>
      glyphs.flatMap((g, i) =>
        g.isSpace && g.advance > 0 ? [{ g, before: glyphs[i - 1] }] : [],
      ),
    );
    const usual = usualWidths(all.map(({ g }) => g));
    for (const { g, before } of all) {
      const isFiller =
        before !== undefined &&
        readsFromRight(before.unicode) &&
        Math.abs(before.advance - g.advance) < SAME_WIDTH * g.advance &&
        g.advance > WIDE_SPACE * usual.get(g.run.family)! * g.size;
      const bands = isFiller ? this.fillers : this.spaces;
      const at = bandOf(across(g));
      const space = { middle: along(g) + g.advance / 2, width: g.advance };
      const band = bands.get(at);
      if (band) band.push(space);
      else bands.set(at, [space]);
    }
    for (const bands of [this.spaces, this.fillers])
      for (const band of bands.values())
        band.sort((a, b) => a.middle - b.middle);
  }

  /** The widths of those between `x0` and `x1` at `base`: two at most. */
  between(
    x0: number,
    x1: number,
    base: number,
    reach: number,
    bands = this.spaces,
  ): number[] {
    const out: number[] = [];
    for (let at = bandOf(base - reach); at <= bandOf(base + reach); at++) {
      const band = bands.get(at) ?? [];
      let [lo, hi] = [0, band.length];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (band[mid]!.middle < x0) lo = mid + 1;
        else hi = mid;
      }
      for (; lo < band.length && band[lo]!.middle <= x1 && out.length < 2; lo++)
        out.push(band[lo]!.width);
    }
    return out;
  }

  /** Is what stands there no space, but a part of a shape? */
  isFilled(x0: number, x1: number, base: number, reach: number): boolean {
    return this.between(x0, x1, base, reach, this.fillers).length > 0;
  }
}
type SpaceBands = Map<number, { middle: number; width: number }[]>;

/** How wide the most of a font's spaces are, in ems. */
function usualWidths(spaces: readonly PaintedGlyph[]): Map<string, number> {
  const counts = new Map<string, Map<number, number>>();
  for (const { advance, size, run } of spaces) {
    const width = Math.round((advance / size) * 100) / 100;
    const own = counts.get(run.family) ?? new Map<number, number>();
    counts.set(run.family, own.set(width, (own.get(width) ?? 0) + 1));
  }
  return new Map(
    [...counts].map(([family, own]) => [
      family,
      [...own].reduce((a, b) => (b[1] > a[1] ? b : a))[0],
    ]),
  );
}

/** Are the letters on both sides of the room between them of two scripts? */
function meets<G>(row: Row<G>, piece: Piece<G>): boolean {
  const before = row.pieces.at(-1)?.letters.at(-1);
  const [a, b] = [before?.text ?? "", piece.letters[0]!.text];
  const isWord = (text: string) => /[\p{L}\p{N}]/u.test(text);
  return isWord(a) && isWord(b) && readsFromRight(a) !== readsFromRight(b);
}

/** How far `piece` may stand from the end of `row` and be of its line. */
function roomFor<G extends PaintedGlyph>(
  row: Row<G>,
  piece: Piece<G>,
  em: number,
  spaces: Spaces,
): number {
  // Words over a scan stand where the scan has them, as in English.
  if (piece.letters[0]!.glyph.mirrored) return LINE_GAP_EM * em;
  if (meets(row, piece)) return PIECE_GAP_EM * em;
  const [width] = spaces.between(
    row.x1,
    piece.x0,
    piece.base,
    BASELINE_EM * em,
  );
  if (width === undefined) return BARE_GAP_EM * em;
  // Justified text has wide spaces in all of the line.
  return Math.max(width + BARE_GAP_EM * em, 1.2 * Math.max(row.gap, piece.gap));
}

/** The pieces that stand side by side on one line, from left to right. */
function rowsOf<G extends PaintedGlyph>(
  pieces: readonly Piece<G>[],
  spaces: Spaces,
  work: Work,
): Row<G>[] {
  const rows: Row<G>[] = [];
  const bands = new Map<number, Set<Row<G>>>();
  const put = (row: Row<G>) => {
    const at = bandOf(row.base);
    const band = bands.get(at);
    if (band) band.add(row);
    else bands.set(at, new Set([row]));
  };
  for (const piece of [...pieces].sort((a, b) => a.x0 - b.x0)) {
    let home: Row<G> | undefined;
    let least = Infinity;
    const reach = BASELINE_EM * Math.max(piece.em, 2 * BAND);
    for (
      let at = bandOf(piece.base - reach);
      at <= bandOf(piece.base + reach);
      at++
    )
      for (const row of bands.get(at) ?? []) {
        work.spend(1);
        const em = Math.max(row.em, piece.em);
        const gap = piece.x0 - row.x1;
        if (gap > LINE_GAP_EM * em) {
          // Pieces come from left to right: nothing more will stand beside it.
          if (piece.em <= row.em) bands.get(at)!.delete(row);
          continue;
        }
        const off = Math.abs(piece.base - row.base);
        const wide = row.from.has(piece.from)
          ? LINE_GAP_EM * em
          : roomFor(row, piece, em, spaces);
        if (off > BASELINE_EM * em || gap < -OVERLAP_EM * em || gap > wide)
          continue;
        const apart = off + Math.abs(gap);
        if (apart >= least) continue;
        least = apart;
        home = row;
      }
    if (!home) {
      home = {
        pieces: [],
        from: new Set(),
        x1: piece.x1,
        base: piece.base,
        em: piece.em,
        gap: 0,
      };
      rows.push(home);
      put(home);
    }
    home.pieces.push(piece);
    home.from.add(piece.from);
    home.x1 = Math.max(home.x1, piece.x1);
    home.gap = Math.max(home.gap, piece.gap);
    if (piece.em > home.em) {
      bands.get(bandOf(home.base))?.delete(home);
      [home.em, home.base] = [piece.em, piece.base];
      put(home);
    }
  }
  return rows;
}

/** A letter of the rules, with the glyph it is; a space has none. */
interface Placed<G> extends DrawnLetter {
  glyph?: G;
  signs?: readonly G[];
}

/** Does a page show Persian, by its own letters or its kaf and yeh? */
function isPersian(letters: readonly string[]): boolean {
  const text = letters.join("");
  const language = arabicLanguage(text);
  if (language) return language === "fa-IR";
  return /\u06a9/u.test(text) && !/[\u0643\u064a\u0629]/u.test(text);
}

/**
 * Which letters of a Persian page are drawn as a word's end where another
 * letter touches them: between the two is a non-joiner, which Persian writes
 * often ("\u0645\u06cc\u200c\u0634\u0648\u062f") and Word does not paint. A letter that
 * ends a word is as wide as the same one at the end of other words, and not as
 * wide as where it joins the next. Letters that are alike in both are left.
 *
 * Where the page has no such pair, Word still paints a word in two where a
 * non-joiner is. But it does so for reasons of its own as well, so that counts
 * only where few pieces touch.
 */
class WordEnds {
  /** By letter and width: how often it ends a word, less how often it joins. */
  private readonly seen = new Map<string, Map<number, number>>();
  private readonly few: boolean;

  constructor(rows: readonly Row<PaintedGlyph>[]) {
    let [touching, all] = [0, 0];
    for (const { pieces } of rows) {
      let end = -Infinity;
      let beside: string | undefined;
      for (const { letters } of pieces)
        letters.forEach((letter, i) => {
          const room = (letter.x0 - end) / letter.glyph.size;
          const touches = Math.abs(room) < TOUCHING_EM;
          all += 1;
          if (i === 0 && touches) touching += 1;
          if (room > SPACE_GAP_EM || (touches && kindOf(beside!) === "sign"))
            this.see(letter, 1);
          else if (i > 0 && readsFromRight(beside!)) this.see(letter, -1);
          end = Math.max(end, letter.x1);
          beside = letter.text;
        });
    }
    this.few = touching * LETTERS_TO_A_STOP < all;
  }

  private widthsOf({ glyph, text }: Letter<PaintedGlyph>) {
    const key = `${text}|${glyph.run.family}|${glyph.run.bold}`;
    const own = this.seen.get(key) ?? new Map<number, number>();
    this.seen.set(key, own);
    return { own, width: Math.round((glyph.advance / glyph.size) * 50) };
  }

  private see(letter: Letter<PaintedGlyph>, by: 1 | -1): void {
    const { own, width } = this.widthsOf(letter);
    own.set(width, (own.get(width) ?? 0) + by);
  }

  /** `starts`: it is the first of a piece, whose left neighbour touches it. */
  has(letter: Letter<PaintedGlyph>, starts: boolean): boolean {
    const { own, width } = this.widthsOf(letter);
    const count = own.get(width) ?? 0;
    const joining = [...own].filter(([, n]) => n < 0).map(([w]) => w);
    if (count > 0 && joining.some((w) => width > WORD_END * w))
      return joining.every((w) => width > WORD_END * w);
    return starts && this.few && count >= 0;
  }
}

/** A row's letters as painted, with a space where there is one. */
function drawnRow<G extends PaintedGlyph>(
  { pieces, base }: Row<G>,
  spaces: Spaces,
  ends: WordEnds | null,
): Placed<G>[] {
  const out: Placed<G>[] = [];
  /** Where two spaces were painted together. */
  const double = new Set<Placed<G>>();
  let end = -Infinity;
  for (const { letters } of pieces)
    letters.forEach((letter, i) => {
      const { glyph, signs, text, x0, x1 } = letter;
      const em = glyph.size;
      const reach = BASELINE_EM * em;
      const gap = spaces.isFilled(end, x0, base, reach) ? 0 : x0 - end;
      const before = out.at(-1);
      const painted =
        gap > PAINTED_SPACE_EM * em
          ? spaces.between(end, x0, base, reach).length
          : 0;
      const parts = !!before && besides(before.kind) !== besides(kindOf(text));
      if (
        before &&
        (painted > 0 || gap > (parts ? PARTED_GAP_EM : SPACE_GAP_EM) * em)
      ) {
        const space = { text: " ", x0: end, x1: x0, kind: "space" as const };
        if (painted > 1) double.add(space);
        out.push(space);
      }
      const cut =
        ends !== null &&
        Math.abs(gap) < TOUCHING_EM * em &&
        before?.kind === "right" &&
        JOINS_NEXT.test(text) &&
        !HAS_MARK.test(text + before.text) &&
        before.glyph!.size === em &&
        before.glyph!.run.color === glyph.run.color &&
        before.glyph!.run.family === glyph.run.family &&
        before.glyph!.run.bold === glyph.run.bold &&
        ends.has(letter, i === 0);
      const own = cut ? text + NON_JOINER : text;
      out.push({ text: own, x0, x1, kind: kindOf(own), glyph, signs });
      end = Math.max(end, x1);
    });
  return double.size > 0 ? withLostSpaces(out, double) : out;
}

/** Of a script that runs to the left, or of anything else but a sign. */
const besides = (kind: DrawnLetter["kind"]) =>
  kind === "right" ? "right" : kind === "sign" ? undefined : "left";

/**
 * PowerPoint paints the space after a phrase in the other script before it: two
 * stand there, and none where the scripts meet.
 */
function withLostSpaces<G>(
  drawn: readonly Placed<G>[],
  double: ReadonlySet<Placed<G>>,
): Placed<G>[] {
  const lost = new Set<number>();
  /** Where the last two spaces are with one phrase since, or -1. */
  let [from, side]: [number, string | undefined] = [-1, undefined];
  const look = (i: number, step: 1 | -1) => {
    const letter = drawn[i]!;
    if (double.has(letter)) {
      [from, side] = [i, undefined];
      return;
    }
    const own = besides(letter.kind);
    if (from < 0 || letter.kind === "space" || !own) return;
    side ??= own;
    if (own === side) return;
    const { kind } = drawn[i - step]!;
    if (kind !== "space" && besides(kind) === side)
      lost.add(step === 1 ? i : i + 1);
    from = -1;
  };
  for (let i = 0; i < drawn.length; i++) look(i, 1);
  from = -1;
  for (let i = drawn.length - 1; i >= 0; i--) look(i, -1);
  return drawn.flatMap((letter, i) =>
    lost.has(i)
      ? [
          { text: " ", x0: letter.x0, x1: letter.x0, kind: "space" as const },
          letter,
        ]
      : [letter],
  );
}

const textOf = (letters: readonly DrawnLetter[]) =>
  letters.map((l) => l.text).join("");

/** How many of `words` read from the right, and how many from the left. */
function countSides(words: readonly string[]): [number, number] {
  let right = 0;
  let left = 0;
  for (const word of words)
    if (readsFromRight(word)) right += 1;
    else if (readsFromLeft(word)) left += 1;
  return [right, left];
}

/** No line that is read from the right starts in one of these. */
const ENDS_IN_SIGN = /[^\d\p{Nd}][.,:;!?\u060c\u061b\u061f\u06d4]$/u;

/**
 * Does the line drawn as `text` start at the right? One of Arabic words alone
 * with its full stop at the right was typed in a paragraph that starts at the
 * left.
 */
function isFromRight(text: string, page: boolean): boolean {
  const words = text.split(" ").filter(Boolean);
  const [right, left] = countSides(words);
  if (left === 0 && ENDS_IN_SIGN.test(text) && ![...text].some(isBracket))
    return false;
  return startsRight([flowLine(words)], [right, left], page);
}

/** `line` as {@link startsRight} takes it: it goes by the words alone. */
const flowLine = (words: readonly string[]) =>
  ({ words: words.map((text) => ({ text })) }) as unknown as FlowLine;

/**
 * A number with the signs after it as a page that starts at the right has it:
 * ".1" in a list, ".2027" where a line ends.
 */
const NUMBER_FROM_RIGHT = /^[.,:;!?()[\]]+\p{Nd}+(?:[.,:/-]\p{Nd}+)*$/u;
/** Lines of one paragraph are no further apart than this, in ems. */
const NEXT_LINE_EM = 2.2;
/** Two lines end at one edge, in ems. */
const SAME_EDGE_EM = 0.3;

/** A row that is to be read, and where it stands. */
interface Reading<G> {
  drawn: Placed<G>[];
  text: string;
  base: number;
  em: number;
  fromRight: boolean;
}

/**
 * The last line of a paragraph can hold more words of the other script. It
 * goes on from the line above it: one that starts at the right, and stands at
 * the same right edge with room at the left.
 */
function followLineAbove<G>(readings: Reading<G>[], work: Work): void {
  const down = [...readings].sort((a, b) => a.base - b.base);
  const near = (a: number, b: number, em: number) =>
    Math.abs(a - b) < SAME_EDGE_EM * em;
  down.forEach((line, i) => {
    if (line.fromRight) return;
    const [x0, x1] = [line.drawn[0]!.x0, line.drawn.at(-1)!.x1];
    for (let k = i - 1; k >= 0; k--) {
      work.spend(1);
      const above = down[k]!;
      if (line.base - above.base > NEXT_LINE_EM * line.em) return;
      if (
        above.fromRight &&
        line.base - above.base > line.em / 2 &&
        near(above.drawn.at(-1)!.x1, x1, line.em) &&
        x0 > above.drawn[0]!.x0 + line.em
      ) {
        line.fromRight = true;
        return;
      }
    }
  });
}

/** A number alone: every programme draws it from the left. */
const NUMBER = /^\p{Nd}+(?:[.,\u066b\u066c]\p{Nd}+)*$/u;
/**
 * And a date or percentage in Arabic or Persian digits: PowerPoint draws that
 * from the left in a run in Arabic, and only there.
 */
const EASTERN = "[\\u0660-\\u0669\\u06f0-\\u06f9]+";
const EASTERN_NUMBER = new RegExp(
  `^${EASTERN}(?:[/:.]${EASTERN})*[%\\u066a]?$`,
  "u",
);

/** PowerPoint draws it left of a number in English only, if the two part. */
const PERCENT = /^[%\u066a]$/u;

/**
 * Which letters of a line, in reading order, are drawn from the left: those of
 * a phrase or number whose letters stand from left to right as they are read.
 * Its language tells PowerPoint. In a run in Arabic it draws "INV-204" as
 * "204INV-", and in one in English the colon after an Arabic word goes with
 * the number behind it (PowerPoint 16, 2026-12-27).
 */
function drawnFromLeft(
  letters: readonly DrawnLetter[],
  fromRight: boolean,
): boolean[] {
  const out = letters.map(() => false);
  /** The nearest letter of a script, from `i` on in steps of `step`. */
  const sides = (step: 1 | -1) => {
    const near: (string | undefined)[] = [];
    let side: string | undefined;
    for (
      let i = step === 1 ? 0 : letters.length - 1;
      i >= 0 && i < letters.length;
      i += step
    ) {
      const { kind } = letters[i]!;
      if (kind === "right" || kind === "left") side = kind;
      near[i] = side;
    }
    return near;
  };
  const [before, after] = [sides(1), sides(-1)];
  for (let start = 0; start < letters.length;) {
    let end = start + 1;
    while (
      end < letters.length &&
      letters[end - 1]!.kind !== "right" &&
      letters[end]!.kind !== "right" &&
      letters[end]!.x0 > letters[end - 1]!.x0
    )
      end += 1;
    const chain = letters.slice(start, end);
    const text = textOf(chain);
    const inRight =
      fromRight || (before[start] === "right" && after[end - 1] === "right");
    const isPhrase =
      chain.some((l) => l.kind === "left") ||
      (chain.some((l) => l.kind === "digit") &&
        !NUMBER.test(text) &&
        !EASTERN_NUMBER.test(text));
    const sign = letters[end];
    const isBeforePercent =
      chain[0]!.kind === "digit" &&
      !!sign &&
      PERCENT.test(sign.text) &&
      sign.x0 < chain[0]!.x0;
    if (chain[0]!.kind !== "right" && (isPhrase || !inRight || isBeforePercent))
      out.fill(true, start, end);
    start = end;
  }
  return out;
}

/** The room after each letter as it is drawn, beyond its own width. */
function roomAfter<G>(drawn: readonly Placed<G>[]): Map<G, number> {
  const out = new Map<G, number>();
  drawn.forEach(({ x1, glyph }, i) => {
    const next = drawn[i + 1];
    if (glyph && next?.glyph) out.set(glyph, next.x0 - x1);
  });
  return out;
}

/** The runs of a line in reading order. */
function runsOf<G extends PaintedGlyph>(
  letters: readonly Placed<G>[],
  drawn: readonly Placed<G>[],
  fromRight: boolean,
  keyOf: (style: Style) => string,
  language: string,
): ScannedRun[] {
  const extra = roomAfter(drawn);
  const left = drawnFromLeft(letters, fromRight);
  const runs: ScannedRun[] = [];
  const added: number[] = [];
  let open = "";
  letters.forEach(({ text, glyph, x0, x1 }, i) => {
    let style: Style | undefined = glyph?.run;
    let room = glyph ? (extra.get(glyph) ?? 0) : 0;
    if (!glyph) {
      // A space is in the style of a word beside it that runs the same way,
      // and not a part of a link that ends or starts there.
      const beside = [i - 1, i + 1].filter((k) => letters[k]?.glyph);
      const own = beside.filter((k) => left[k] === left[i]);
      const [nearest] = own.length > 0 ? own : beside;
      if (nearest === undefined) return;
      style = letters[nearest]!.glyph!.run;
      const all = beside.map((k) => letters[k]!.glyph!.run.href);
      if (style.href && (all.length < 2 || all[0] !== all[1])) {
        const { href: _, ...rest } = style;
        style = rest;
      }
      // What is over a usual space is spacing.
      room = x1 > x0 ? x1 - x0 - SPACE_EM * style.size : 0;
    }
    const key = `${keyOf(style!)}|${left[i]}`;
    if (key === open) {
      runs.at(-1)!.text += text;
      added[added.length - 1]! += room;
    } else {
      runs.push({
        ...style!,
        text,
        ...(left[i] ? {} : { language }),
      });
      added.push(room);
      open = key;
    }
  });
  runs.forEach((run, i) => {
    run.text = run.text.normalize("NFC");
    const each = added[i]! / Math.max(1, [...run.text].length);
    // Room between letters that join would tear them apart.
    run.spacing = ARABIC_LETTERS.test(run.text)
      ? 0
      : Math.max(-0.2 * run.size, Math.min(0.2 * run.size, each));
  });
  return runs;
}

/**
 * The lines of a page that hold letters of a right-to-left script, each in
 * reading order; null when there is none, and when the page takes more than
 * `looks` to read: it then stays as the page reader has it. `lines` are the
 * page reader's, in the order they are painted; `keyOf` tells two styles
 * apart.
 */
export function rightToLeftLines<G extends PaintedGlyph>(
  lines: readonly (readonly G[])[],
  keyOf: (style: Style) => string,
  looks = PAGE_LOOKS,
): ReadLines<G> | null {
  if (!lines.some((glyphs) => glyphs.some((g) => readsFromRight(g.unicode))))
    return null;
  const letters = lettersWithSigns(lines);
  /** Lines that run one way, and are seen or not, can be pieces of one. */
  const kinds = new Map<string, Piece<G>[]>();
  letters.forEach((own, from) => {
    if (own.length === 0) return;
    const { dx, dy, run } = own[0]!.glyph;
    const kind = `${dx.toFixed(2)} ${dy.toFixed(2)} ${run.invisible}`;
    const pieces = piecesOf(own, from);
    const known = kinds.get(kind);
    if (known) for (const p of pieces) known.push(p);
    else kinds.set(kind, pieces);
  });
  const spaces = new Spaces(lines);
  const work = new Work(looks);
  const readings: Reading<G>[] = [];
  let arabic: string;
  try {
    const found = [...kinds.values()].flatMap((own) =>
      rowsOf(own, spaces, work),
    );
    const ends = isPersian(lines.flat().map((g) => g.unicode))
      ? new WordEnds(found)
      : null;
    const rows = found.map((row) => {
      const drawn = drawnRow(row, spaces, ends);
      return { drawn, text: textOf(drawn), base: row.base, em: row.em };
    });
    const words = rows.flatMap(({ text }) => text.split(" ").filter(Boolean));
    const [right, left] = countSides(words);
    const page = right > left;
    // PowerPoint puts the signs of a run in English the other way about, so
    // letters that show no language are said to be Arabic.
    arabic = arabicLanguage(words.join(" ")) ?? "ar-SA";
    for (const row of rows)
      if (row.drawn.some((l) => l.kind === "right"))
        readings.push({ ...row, fromRight: isFromRight(row.text, page) });
      else if (page && NUMBER_FROM_RIGHT.test(row.text))
        readings.push({ ...row, fromRight: true });
    followLineAbove(readings, work);
  } catch (error) {
    if (error instanceof TooMuchWork) return null;
    throw error;
  }
  const taken = new Set<G>();
  const out: ReadLine<G>[] = [];
  for (const { drawn, text, fromRight } of readings) {
    const isArabic = ARABIC_LETTERS.test(text);
    const read = inReadingOrder(drawn, fromRight, isArabic).flatMap(
      (piece) => piece.letters as Placed<G>[],
    );
    const painted = drawn.flatMap((l) => (l.glyph ? [l.glyph] : []));
    if (read.filter((l) => l.glyph).length !== painted.length) continue;
    for (const { glyph, signs } of drawn)
      if (glyph) for (const g of [glyph, ...signs!]) taken.add(g);
    out.push({
      painted,
      runs: runsOf(read, drawn, fromRight, keyOf, isArabic ? arabic : "he-IL"),
      fromRight,
    });
  }
  const others = lines.flatMap((glyphs, i): (number | G[])[] => {
    if (!glyphs.some((g) => taken.has(g))) return [i];
    const rest = glyphs.filter((g) => !g.isSpace && !taken.has(g));
    return rest.length > 0 ? [rest] : [];
  });
  return { lines: out, others };
}
