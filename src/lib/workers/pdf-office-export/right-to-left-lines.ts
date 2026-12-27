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
  bracketPair,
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
import {
  goesOn,
  signedAlone,
  withJoint,
  withLastSign,
  withWholeNumbers,
  type NumberSide,
} from "../pdf-text/reading-numbers";
import { TooMuchWork, Work } from "../pdf-text/reading-lines";
import { arabicLanguage } from "./docx-direction";
import { markNumbers, withShekels } from "./slide-numbers";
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
/** A sign over the left end of a letter may start this far before it, in ems. */
const LEFT_END_EM = 0.1;
/** A font stretches a letter for its sign by less than this; people by more. */
const STRETCH_EM = 0.12;
/** So many times the usual space, or less, is no space inside a word. */
const NARROW_SPACE = 0.4;
/** Room of so many spaces where one is painted is that of two. */
const TWO_SPACES = [1.8, 2.3] as const;
/** Room between two letters of one word in a script that slopes, in ems. */
const JOINED_GAP_EM = 0.5;
/** One in so many letters of a font that slopes is off the last by so much. */
const LETTERS_TO_A_STEP = 12;
const STEP_EM = 0.1;
/** Small signs beside a line, as in "m2", are off it by less, in ems. */
const RAISED_EM = 0.5;
const SMALLER = 0.9;
/** The reader's lines from one part of a word to the next: one may be empty. */
const WORD_LINES = 2;
/** Pieces of a script that slopes stand this far off the line, in ems. */
const SLOPE_EM = 0.8;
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

/** The stroke that makes a word longer: Unicode has it in no one script. */
const isStretch = (text: string) =>
  text !== "" && text.replaceAll("\u0640", "") === "";
const kindIn = (text: string) =>
  isStretch(text) ? ("right" as const) : kindOf(text);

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

/** The middle of a sign: some fonts give it room. */
const middleOf = (g: PaintedGlyph) => along(g) + g.advance / 2;

/** Is `g` painted inside the room of `letter`, and not at its edge? */
function isWithin<G extends PaintedGlyph>(g: G, letter: Letter<G> | undefined) {
  if (!letter) return false;
  const x = middleOf(g);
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

const LAM_ALEF = /^\u0644[\u0622\u0623\u0625\u0627]$/u;
/** The sign that is written on the alef of the two. */
const ON_ALEF = /\u064b/u;

/**
 * `shape` with its signs, which are from the right: a shape of two letters or
 * more has each on the letter it is drawn on.
 */
function withSigns<G extends PaintedGlyph>(
  shape: Letter<G>,
  signs: readonly { text: string; glyph: G }[],
): string {
  const letters = [...shape.text];
  const all = signs.map((sign) => sign.text).join("");
  if (
    letters.length < 2 ||
    !signs.some((s) => s.text) ||
    HAS_MARK.test(shape.text)
  )
    return shape.text + all;
  if (LAM_ALEF.test(shape.text) && !ON_ALEF.test(all))
    return letters[0]! + all + letters[1]!;
  const at = signs.map(({ glyph }) => middleOf(glyph));
  const width = shape.x1 - shape.x0;
  const isOneEach =
    signs.length === letters.length &&
    at.every((x, i) => i === 0 || at[i - 1]! - x > EDGE * width);
  if (!isOneEach && !signs.every(({ glyph }) => glyph.advance > 0))
    return shape.text + all;
  signs.forEach(({ text }, i) => {
    const part = Math.floor(((shape.x1 - at[i]!) / width) * letters.length);
    const k = isOneEach ? i : Math.max(0, Math.min(letters.length - 1, part));
    letters[k]! += text;
  });
  return letters.join("");
}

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
      // PowerPoint paints a sign from the left end of its letter, or a hair
      // before it, where the letter at the left still is.
      const starts =
        first &&
        !!next &&
        Math.abs(along(sign.glyph) - next.x0) < LEFT_END_EM * sign.glyph.size;
      const isNext = before === after ? first : after || starts;
      return { ...sign, to: (isNext ? next : last) ?? last ?? next };
    });
    // Those of one letter are read from the right, as the shape is.
    if (first) own.reverse();
    for (const letter of new Set(own.map((sign) => sign.to))) {
      if (!letter) continue;
      const signs = own.filter((sign) => sign.to === letter);
      letter.text = withSigns(letter, signs);
      for (const { text, glyph } of signs) {
        letter.signs.push(glyph);
        // Over a scan a sign has room of its own, beside its letter, and so
        // has the stroke that makes a letter longer.
        if (!glyph.mirrored && text !== "") continue;
        letter.x0 = Math.min(letter.x0, along(glyph));
        if (text === "")
          letter.x1 = Math.max(letter.x1, along(glyph) + glyph.advance);
      }
    }
    between = [];
  };
  for (const glyphs of lines) {
    const own: Letter<G>[] = [];
    out.push(own);
    for (const [i, glyph] of glyphs.entries()) {
      if (glyph.isSpace) continue;
      const text = lettersOf(glyph.unicode);
      if (
        isStretch(text) &&
        glyph.advance < STRETCH_EM * glyph.size &&
        ![i - 1, i + 1].some((k) => isStretch(glyphs[k]?.unicode ?? ""))
      ) {
        // Nobody typed it: the font gives a sign room with it.
        between.push({ text: "", glyph });
        continue;
      }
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
  /** The letters painted right after a space, and what is before that. */
  private readonly parted: Followers = new Map();
  /** Those painted right after another, in a font that slopes. */
  private readonly joined: Followers = new Map();

  constructor(lines: readonly (readonly PaintedGlyph[])[]) {
    const all = lines.flatMap((glyphs) =>
      glyphs.flatMap((g, i) =>
        g.isSpace && g.advance > 0
          ? [{ g, before: glyphs[i - 1], after: glyphs[i + 1] }]
          : [],
      ),
    );
    const usual = usualWidths(all.map(({ g }) => g));
    const slopes = slopingFonts(lines);
    for (const glyphs of lines)
      glyphs.forEach((g, i) => {
        const before = glyphs[i - 1];
        if (!before || g.isSpace || before.isSpace) return;
        const { family } = g.run;
        if (usual.has(family) && slopes.has(family)) this.joined.set(g, before);
      });
    for (const { g, before, after } of all) {
      const width = usual.get(g.run.family)! * g.size;
      const isInWord = !!before && readsFromRight(before.unicode);
      const isNarrow =
        isInWord &&
        !!after &&
        readsFromRight(after.unicode) &&
        g.advance < NARROW_SPACE * width;
      const isFiller =
        isNarrow ||
        (isInWord &&
          Math.abs(before.advance - g.advance) < SAME_WIDTH * g.advance &&
          g.advance > WIDE_SPACE * width);
      if (!isFiller && before && after && !before.isSpace && !after.isSpace)
        this.parted.set(after, before);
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

  /**
   * Is a space painted between the two, one after the other? Some letters reach
   * over the space beside them, and leave less room than one.
   */
  isPainted<G extends PaintedGlyph>(before: Placed<G>, after: Letter<G>) {
    return follows(this.parted, before, after);
  }

  /** Is `after` painted right after `before`, where a space would be too? */
  isJoined<G extends PaintedGlyph>(before: Placed<G>, after: Letter<G>) {
    return follows(this.joined, before, after);
  }

  /** Is what stands there no space, but a part of a shape? */
  isFilled(x0: number, x1: number, base: number, reach: number): boolean {
    return this.between(x0, x1, base, reach, this.fillers).length > 0;
  }
}
type Followers = Map<PaintedGlyph, PaintedGlyph>;
/** Does one glyph of `after` follow one of `before` in `all`? */
const follows = <G extends PaintedGlyph>(
  all: Followers,
  before: Placed<G>,
  after: Letter<G>,
): boolean =>
  [after.glyph, ...after.signs].some((glyph) => {
    const own = all.get(glyph);
    return (
      own !== undefined &&
      (own === before.glyph || before.signs!.some((sign) => sign === own))
    );
  });
type SpaceBands = Map<number, { middle: number; width: number }[]>;

/** The fonts whose words come down a slope, as in Nastaliq. */
function slopingFonts(lines: readonly (readonly PaintedGlyph[])[]) {
  const seen = new Map<string, [number, number]>();
  for (const glyphs of lines)
    glyphs.forEach((g, i) => {
      const before = glyphs[i - 1];
      if (!before || !ARABIC_LETTERS.test(g.unicode)) return;
      if (!ARABIC_LETTERS.test(before.unicode)) return;
      if (g.advance === 0 || before.advance === 0) return;
      const own = seen.get(g.run.family) ?? [0, 0];
      seen.set(g.run.family, own);
      own[1] += 1;
      if (Math.abs(across(g) - across(before)) > STEP_EM * g.size) own[0] += 1;
    });
  return new Set(
    [...seen]
      .filter(([, [steps, all]]) => steps * LETTERS_TO_A_STEP > all)
      .map(([family]) => family),
  );
}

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

/**
 * Does `piece` go on the word that `row` ends in, off its line? Letters of
 * scripts such as Nastaliq come down a slope, painted one after the other.
 */
function isSlope<G extends PaintedGlyph>(
  row: Row<G>,
  piece: Piece<G>,
  gap: number,
): boolean {
  const before = row.pieces.at(-1)!;
  return (
    Math.abs(before.from - piece.from) <= WORD_LINES &&
    before.em === piece.em &&
    Math.abs(gap) < TOUCHING_EM * piece.em &&
    ARABIC_LETTERS.test(before.letters.at(-1)!.text) &&
    ARABIC_LETTERS.test(piece.letters[0]!.text)
  );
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
    let isOwn = false;
    const reach = Math.max(2 * BASELINE_EM * BAND, SLOPE_EM * piece.em);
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
        const [small, large] = [Math.min(row.em, piece.em), em];
        const height = isSlope(row, piece, gap)
          ? SLOPE_EM
          : small < SMALLER * large
            ? RAISED_EM
            : BASELINE_EM;
        if (off > height * em || gap < -OVERLAP_EM * em || gap > wide) continue;
        // A shadow is a hair off its line: what is under a piece, and how
        // high it stands, say more than the room beside it.
        const apart = 2 * off + Math.max(gap, -2 * gap);
        // Where two lines are printed over each other, a piece stays in its own.
        const own = row.from.has(piece.from) && row.em === piece.em;
        if (own === isOwn ? apart >= least : isOwn) continue;
        isOwn = own;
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
  /** The room where one was, in its widths. */
  const single = new Map<Placed<G>, number>();
  let end = -Infinity;
  for (const { letters } of pieces)
    letters.forEach((letter, i) => {
      const { glyph, signs, text, x0, x1 } = letter;
      const em = glyph.size;
      const reach = BASELINE_EM * em;
      const gap = spaces.isFilled(end, x0, base, reach) ? 0 : x0 - end;
      const before = out.at(-1);
      const widths =
        gap > PAINTED_SPACE_EM * em ? spaces.between(end, x0, base, reach) : [];
      const isBetween =
        widths.length === 0 &&
        gap > -PAINTED_SPACE_EM * em &&
        !!before?.glyph &&
        spaces.isPainted(before, letter);
      const painted = isBetween ? 1 : widths.length;
      const parts = !!before && besides(before.kind) !== besides(kindIn(text));
      const isJoined =
        before?.kind === "right" &&
        readsFromRight(text) &&
        spaces.isJoined(before, letter);
      const least = parts
        ? PARTED_GAP_EM
        : isJoined
          ? JOINED_GAP_EM
          : SPACE_GAP_EM;
      if (before && (painted > 0 || gap > least * em)) {
        const space = { text: " ", x0: end, x1: x0, kind: "space" as const };
        if (painted > 1) double.add(space);
        else if (painted === 1 && !isBetween)
          single.set(space, gap / widths[0]!);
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
      out.push({ text: own, x0, x1, kind: kindIn(own), glyph, signs });
      end = Math.max(end, x1);
    });
  // One may be painted and the other only be there; not in justified text.
  const least = [...single.values()].reduce((a, b) => Math.min(a, b), 9);
  if (single.size === 1 || least < TWO_SPACES[0])
    for (const [space, room] of single)
      if (room > TWO_SPACES[0] && room < TWO_SPACES[1]) double.add(space);
  // Or the other stands at the line's end, behind a phrase it starts in.
  const last = [...out].reverse().find((l) => besides(l.kind));
  const reach = PIECE_GAP_EM * out.at(-1)!.glyph!.size;
  if (
    last &&
    besides(last.kind) === "left" &&
    spaces.between(end - reach / 4, end + reach, base, reach / 2).length > 0
  ) {
    const space = { text: " ", x0: end, x1: end, kind: "space" as const };
    double.add(space);
    return withLostSpaces([...out, space], double).slice(0, -1);
  }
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

/**
 * PowerPoint also paints the space after a phrase before it where that is the
 * line's start, or beside a sign that no space is beside: "the \u00ab\u05de\u05d9\u05dc\u05d4\u00bb is"
 * comes as "the \u00ab \u00bb\u05de\u05d9\u05dc\u05d4is", and a word with a hyphen before it as
 * "word -". The space goes to the phrase's other side if none is there.
 */
function withMovedSpaces<G>(
  drawn: readonly Placed<G>[],
  fromRight: boolean,
  startsInSpace: boolean,
): readonly Placed<G>[] {
  const out = [...drawn];
  const kind = (i: number) => out[i]?.kind ?? "space";
  const isWord = (i: number, side: string) =>
    kind(i) !== "space" && besides(kind(i)) === side;
  const move = (from: number, to: number) => {
    const [space] = out.splice(from, 1);
    out.splice(to > from ? to - 1 : to, 0, space!);
  };
  for (let i = 0; i < out.length; i++) {
    if (fromRight) {
      // "R" and "Word" touch, and "Word" is followed by " -R".
      const isLate =
        kind(i) === "space" &&
        /^[-\u05be\u2010]$/.test(out[i + 1]?.text ?? "") &&
        kind(i + 2) === "right";
      if (!isLate) continue;
      let start = i;
      while (start > 0 && kind(start - 1) !== "right") start -= 1;
      if (start > 0 && start < i && isWord(start, "left")) move(i, start);
      continue;
    }
    const atStart = i === 0 && startsInSpace;
    const isEarly =
      kind(i) === "space" &&
      i > 0 &&
      OPENS.test(out[i - 1]!.text) &&
      CLOSES.test(out[i + 1]?.text ?? "");
    if (!atStart && !isEarly) continue;
    let end = isEarly ? i + 1 : i;
    while (end < out.length && besides(kind(end)) !== "left") end += 1;
    if (end >= out.length || kind(end - 1) !== "right") continue;
    if (isEarly) move(i, end);
    else {
      const { x0 } = out[end]!;
      out.splice(end, 0, { text: " ", x0, x1: x0, kind: "space" });
    }
  }
  return out;
}

/** A comma or stop after a space and before a letter: it was typed before it. */
const COMMA = /^[.,:;!?\u060c\u061b\u061f\u06d4]$/u;
function withCommasBeforeSpaces<G>(read: Placed<G>[]): Placed<G>[] {
  for (let i = 1; i + 2 < read.length; i++) {
    const [before, space, sign, after] = read.slice(i - 1, i + 3);
    if (
      space!.kind === "space" &&
      before!.kind === "right" &&
      after!.kind === "right" &&
      COMMA.test(sign!.text)
    )
      [read[i], read[i + 1]] = [sign!, space!];
  }
  return read;
}

const OPENS = /^[([{«]$/;
/** Signs that end a word's letters: "C++", "C#". */
const OF_NAME = /^[+#]$/;
const CLOSES = /^[)\]}»]$/;
const AFTER_WORD = /^[.,:;!?\u060c\u061b\u061f]$/u;

/** Is the word that ends in `drawn[end]` a web address? */
function isAddress(drawn: readonly DrawnLetter[], end: number): boolean {
  let start = end;
  while (start > 0 && drawn[start - 1]!.kind !== "space") start -= 1;
  return /^(?:https?:|www\.)/i.test(textOf(drawn.slice(start, end + 1)));
}

/**
 * PowerPoint draws the signs of a run by the run's language, not by the line's
 * side: "(AI)." behind Arabic words as "AI).(", and a name with its comma on an
 * English line as ",name". No line has a sign at such a place of its own, so
 * there it goes with the letters it was typed with.
 */
function withOwnSigns<G>(
  drawn: readonly Placed<G>[],
  fromRight: boolean,
): readonly Placed<G>[] {
  const out = [...drawn];
  const kind = (i: number) => out[i]?.kind ?? "space";
  const sign = (i: number) => (kind(i) === "sign" ? out[i]!.text : "");
  const own = (from: number, to: number, side: "right" | "left") => {
    for (let i = from; i < to; i++) out[i] = { ...out[i]!, kind: side };
  };
  for (let i = 0; i < out.length; i++) {
    if (fromRight && (kind(i) === "left" || kind(i) === "digit")) {
      let end = i + 1;
      if (kind(i) === "left") while (OF_NAME.test(sign(end))) end += 1;
      if (sign(end) === "/" && kind(end + 1) === "space" && isAddress(out, i))
        end += 1;
      if (sign(end) === ")") {
        let after = end + 1;
        while (AFTER_WORD.test(sign(after))) after += 1;
        if (sign(after) === "(" && kind(after + 1) === "space") end = after;
      }
      if (end > i + 1 && (kind(end) === "space" || sign(end) === "("))
        own(i + 1, end, "left");
    } else if (
      !fromRight &&
      sign(i) &&
      (kind(i - 1) === "space" || OPENS.test(sign(i - 1)))
    ) {
      let end = i;
      while (AFTER_WORD.test(sign(end)) || CLOSES.test(sign(end))) end += 1;
      if (end > i && kind(end) === "right") own(i, end, "right");
      else if (
        sign(i) === "(" &&
        kind(i + 1) === "space" &&
        kind(i + 2) === "right"
      )
        own(i, i + 1, "right");
    }
  }
  return out;
}

const textOf = (letters: readonly DrawnLetter[]) =>
  letters.map((l) => l.text).join("");

/** Where two scripts touch a word ends: programmes lose a space there. */
const wordsOf = (text: string): string[] =>
  text
    .split(" ")
    .filter(Boolean)
    .flatMap((word) =>
      readsFromRight(word) && /[A-Za-z]/.test(word) ? byScript(word) : [word],
    );
/** `word` in parts of one script each. */
function byScript(word: string): string[] {
  const out: string[] = [];
  let side: DrawnLetter["kind"] | undefined;
  for (const letter of word) {
    const kind = kindIn(letter);
    const isLetter = kind === "right" || kind === "left";
    if (out.length === 0 || (isLetter && side && side !== kind))
      out.push(letter);
    else out[out.length - 1] += letter;
    if (isLetter) side = kind;
  }
  return out;
}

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
  const words = wordsOf(text);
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
/** And a number with its sign at its right: "500-", "234 11 966+". */
const SIGN_FROM_RIGHT = /^[\p{Nd}$€£₪][\p{Nd}.,:/$€£₪% -]*[-+\u2212]$/u;
/** Lines of one paragraph are no further apart than this, in ems. */
const NEXT_LINE_EM = 2.2;
/** Two lines end at one edge, in ems. */
const SAME_EDGE_EM = 0.3;

/** A row that is to be read, and where it stands. */
interface Reading<G> extends Omit<NumberSide, "arabic"> {
  drawn: Placed<G>[];
  text: string;
  base: number;
  em: number;
  fromRight: boolean;
  /** A space is painted before its first letter. */
  startsInSpace: boolean;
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

/**
 * Which lines start a paragraph and which go on below, for the lines that
 * start at the right (`../pdf-text/reading-numbers`). Lines one below the
 * other that start at one edge are one paragraph or several.
 */
function paragraphLines<G>(
  readings: readonly Reading<G>[],
  byUnicode: boolean,
  work: Work,
): void {
  const down = readings
    .filter((line) => line.fromRight)
    .sort((a, b) => a.base - b.base);
  const above = new Map<Reading<G>, Reading<G>>();
  const edges = new Map<Reading<G>, { x0: number }>();
  down.forEach((line, i) => {
    const x0 = line.drawn[0]!.x0;
    for (let k = i - 1; k >= 0; k--) {
      work.spend(1);
      const other = down[k]!;
      if (line.base - other.base > NEXT_LINE_EM * line.em) break;
      const apart = Math.abs(other.drawn.at(-1)!.x1 - line.drawn.at(-1)!.x1);
      if (
        line.base - other.base < line.em / 2 ||
        apart > SAME_EDGE_EM * line.em ||
        other.em !== line.em
      )
        continue;
      const edge = edges.get(other)!;
      edge.x0 = Math.min(edge.x0, x0);
      edges.set(line, edge);
      above.set(line, other);
      break;
    }
    if (!edges.has(line)) edges.set(line, { x0 });
  });
  for (const line of down) {
    const other = above.get(line);
    const { drawn, em } = line;
    let from = drawn.length - 1;
    while (from > 0 && drawn[from - 1]!.kind !== "space") from -= 1;
    const goes =
      other !== undefined &&
      goesOn(
        { x0: other.drawn[0]!.x0, x1: other.drawn.at(-1)!.x1, em },
        drawn.at(-1)!.x1 - drawn[from]!.x0,
        edges.get(line)!.x0,
      );
    line.starts = byUnicode && !goes;
    if (goes) other.wraps = true;
  }
}

/** The letters of `line` in reading order. */
function lettersRead<G>(
  { drawn, text, startsInSpace, starts, wraps }: Reading<G>,
  fromRight: boolean,
): Placed<G>[] {
  if (fromRight && signedAlone(text) === "signFirst")
    return [drawn.at(-1)!, ...drawn.slice(0, -1)];
  const arabic = ARABIC_LETTERS.test(text);
  let line = withMovedSpaces(drawn, fromRight, startsInSpace);
  if (fromRight) {
    const side = { arabic, starts: !!starts, wraps: !!wraps };
    line = withWholeNumbers(withLastSign(line, side), side);
  }
  return withCommasBeforeSpaces(
    inReadingOrder(withOwnSigns(line, fromRight), fromRight, arabic).flatMap(
      (piece) => piece.letters.map(withJoint) as Placed<G>[],
    ),
  );
}

/** Is each bracket one of a pair, and does it touch what is in it? */
function bracketsFit(text: string): boolean {
  const open: string[] = [];
  const signs = [...text];
  return (
    signs.every((sign, i) => {
      if (!isBracket(sign)) return true;
      if (OPENS.test(sign)) {
        open.push(sign);
        return /\S/.test(signs[i + 1] ?? " ");
      }
      return open.pop() === bracketPair(sign) && signs[i - 1] !== " ";
    }) && open.length === 0
  );
}

/** Lines that start or end together do so within this, in ems and points. */
const SAME_SIDE_EM = 0.25;
const MOST_ROOM = 8;

/**
 * A line in two scripts that the words alone put on the wrong side: its
 * brackets fit only when it is read from the other, or twice as many lines end
 * where it does as start where it does. The other way about only on a page
 * that starts at the left: a signature can stand at the left of any.
 */
function lookAgain<G>(
  readings: readonly Reading<G>[],
  rows: readonly Pick<Reading<G>, "drawn">[],
  page: boolean,
): void {
  const count = (edges: readonly number[]) => {
    const seen = new Map<number, number>();
    for (const x of edges.map(Math.round)) seen.set(x, (seen.get(x) ?? 0) + 1);
    return (x: number, room: number) => {
      let n = 0;
      const [from, to] = [Math.round(x - room), Math.round(x + room)];
      for (let at = from; at <= to; at++) n += seen.get(at) ?? 0;
      return n;
    };
  };
  const [x0, x1] = [
    (line: Pick<Reading<G>, "drawn">) => line.drawn[0]!.x0,
    (line: Pick<Reading<G>, "drawn">) => line.drawn.at(-1)!.x1,
  ];
  const rights = count(rows.map(x1));
  const lefts = count(rows.map(x0));
  const known = count(readings.filter((l) => l.fromRight).map(x1));
  for (const line of readings) {
    if (!line.drawn.some((l) => l.kind === "left")) continue;
    if (line.drawn.some((l) => isBracket(l.text))) {
      const fits = (side: boolean) =>
        bracketsFit(textOf(lettersRead(line, side)));
      if (!fits(line.fromRight) && fits(!line.fromRight)) {
        line.fromRight = !line.fromRight;
        continue;
      }
    }
    const room = Math.min(MOST_ROOM, SAME_SIDE_EM * line.em);
    // Its own two ends are among them.
    const [left, right] = [lefts(x0(line), room), rights(x1(line), room)];
    if (right > 2 && right >= 2 * left && known(x1(line), room) > 0)
      line.fromRight = true;
    else if (left > 2 && left >= 2 * right && !page) line.fromRight = false;
  }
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
  read: readonly Placed<G>[],
  drawn: readonly Placed<G>[],
  fromRight: boolean,
  keyOf: (style: Style) => string,
  language: string,
): ScannedRun[] {
  const extra = roomAfter(drawn);
  const letters = fromRight ? withShekels(read) : read;
  const left = drawnFromLeft(letters, fromRight);
  if (fromRight) markNumbers(letters, left, language);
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
 * apart. `byUnicode`: see `drawsByUnicode`.
 */
export function rightToLeftLines<G extends PaintedGlyph>(
  lines: readonly (readonly G[])[],
  keyOf: (style: Style) => string,
  looks = PAGE_LOOKS,
  byUnicode = false,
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
      const { base, em } = row;
      const { x0 } = drawn[0]!;
      const reach = PIECE_GAP_EM * em;
      const startsInSpace =
        spaces.between(x0 - reach, x0, base, reach / 2).length > 0;
      return { drawn, text: textOf(drawn), base, em, startsInSpace };
    });
    const words = rows.flatMap(({ text }) => wordsOf(text));
    const [right, left] = countSides(words);
    const page = right > left;
    // PowerPoint puts the signs of a run in English the other way about, so
    // letters that show no language are said to be Arabic.
    arabic = arabicLanguage(words.join(" ")) ?? "ar-SA";
    for (const row of rows)
      if (row.drawn.some((l) => l.kind === "right"))
        readings.push({ ...row, fromRight: isFromRight(row.text, page) });
      else if (
        page &&
        (NUMBER_FROM_RIGHT.test(row.text) || SIGN_FROM_RIGHT.test(row.text))
      )
        readings.push({ ...row, fromRight: true });
    followLineAbove(readings, work);
    lookAgain(readings, rows, page);
    paragraphLines(readings, byUnicode, work);
  } catch (error) {
    if (error instanceof TooMuchWork) return null;
    throw error;
  }
  const taken = new Set<G>();
  const out: ReadLine<G>[] = [];
  for (const line of readings) {
    const { drawn, text, fromRight } = line;
    const isArabic = ARABIC_LETTERS.test(text);
    const read = lettersRead(line, fromRight);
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
