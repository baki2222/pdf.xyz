/**
 * What the page reader (`./page-scan`) writes for the glyphs of a page in an
 * Indian script (2026-12-27).
 *
 * pdf.js gives each glyph the letter its FONT names. Chrome and LibreOffice
 * draw a joined letter as shapes that have none, or a wrong one, and write what
 * it is beside them (/ActualText). Word calls such a shape a space. So a slide
 * had "\u0000" in its words, and most of them were cut in two.
 *
 * The rules are those of `@/lib/pdf/drawn-spaces` and `@/lib/pdf/named-letters`,
 * which the browser's tools read by. What they need, pdf.js does not keep, so
 * the page is read a second time with pdf-lib and the two readings are put
 * together: mark by mark, and code by code. Where they differ in one glyph the
 * page keeps pdf.js's letters. A page without a letter from U+0900 to U+0DFF is
 * not read again.
 *
 * A slide in Arabic, Hebrew, Persian or Urdu is read so as well (`leftward`):
 * Chrome gives a glyph the letter of any script that is drawn alike, a Persian
 * yeh in an Arabic word, and says beside it which one it is.
 *
 * So is a page with a letter whose accent is drawn apart, or that has the
 * drawing of another (`@/lib/pdf/same-drawing`): "и" and a shape without a
 * letter is "й", and the Latin schwa in "әрбір" is the Cyrillic one.
 */
import type { PDFDocument } from "pdf-lib";
import {
  drawnSpaces,
  INDIC,
  isCalledSpace,
  level,
  type Glyph,
} from "@/lib/pdf/drawn-spaces";
import { analyzePage } from "@/lib/pdf/editor/page-content";
import { stretchesOf, usable, type Stretch } from "@/lib/pdf/marked-stretches";
import {
  indicName,
  isOfAnotherScript,
  PAGE_BUDGET,
  spokenName,
} from "@/lib/pdf/named-letters";
import { cyrillicSchwas } from "@/lib/pdf/same-drawing";
import { plainLetters } from "../pdf-text/reading-letters";
import type { NodePdfjs } from "./pdfjs-node";

/** What is written for a glyph in place of pdf.js's letter. */
export interface ScanWord {
  /** "" for one that the glyph before it, or no letter, stands for. */
  text?: string;
  /** A space that is drawn ahead of the pen: it stands between no two words. */
  skip?: true;
  /** A sign without a width: no word and no line begins with it. */
  hangs?: true;
  /** The file's own text has a space before it. */
  spaced?: true;
  /** The first of its text object: two cells of a table are never one. */
  begins?: true;
}
/** Per operator that draws text: one entry for each of its glyphs. */
export type ScanWords = ReadonlyMap<number, readonly ScanWord[]>;

interface OpList {
  fnArray: readonly number[];
  argsArray: readonly (readonly unknown[] | null)[];
}
interface GlyphLike {
  unicode?: unknown;
  width?: number;
  originalCharCode?: number;
}

/** A letter of a script that runs to the left, which is written as painted. */
const LEFTWARD = /[\p{Script=Hebrew}\p{Script=Arabic}]/u;
/** A shape without a letter, or a letter that a name may tell better. */
const APART = /[\0\u0300-\u036f\u0162\u0163\u0259\u018f\u00b5]/;
/** Ahead of the pen by more than this, in ems. */
const AHEAD = 0.1;
/** What a blank glyph keeps free before the next one is a space: ems. */
const ROOM = 0.18;

/** Does it paint nothing? A space does not, and neither do some letters. */
const isBlank = ({ show, glyph }: Glyph) =>
  !!show.font?.drawsNothing(glyph.code);

const letterOf = (g: GlyphLike) =>
  typeof g.unicode === "string" ? g.unicode : "";

/** The glyphs an operator draws; null when it draws no text. */
function glyphsOf(
  OPS: NodePdfjs["OPS"],
  { fnArray, argsArray }: OpList,
  i: number,
): GlyphLike[] | null {
  const at: Record<number, number> = {
    [OPS.showText]: 0,
    [OPS.showSpacedText]: 0,
    [OPS.nextLineShowText]: 0,
    [OPS.nextLineSetSpacingShowText]: 2,
  };
  const arg = at[fnArray[i]!];
  if (arg === undefined) return null;
  const list = argsArray[i]?.[arg];
  return Array.isArray(list)
    ? list.filter((g): g is GlyphLike => typeof g === "object" && g !== null)
    : [];
}

/** A sign that is written on its letter. */
const ONLY_SIGNS = /^\p{M}+$/u;

/** One glyph as both readers have it. */
interface Both {
  g: Glyph;
  /** pdf.js's letter. */
  letter: string;
  word: ScanWord;
}

/** The two readings side by side, per stretch; null when they differ. */
function matched(
  OPS: NodePdfjs["OPS"],
  ol: OpList,
  stretches: readonly Stretch[],
): { both: Both[][]; words: Map<number, ScanWord[]> } | null {
  const marks = new Map<number, Stretch["mark"]>([
    [OPS.beginMarkedContent, "begin"],
    [OPS.beginMarkedContentProps, "beginProps"],
    [OPS.endMarkedContent, "end"],
  ]);
  const words = new Map<number, ScanWord[]>();
  const both: Both[][] = [[]];
  let inAnnotation = false;
  let begins = false;
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i]!;
    // The page's own content has no annotation in it.
    if (fn === OPS.beginAnnotation) inAnnotation = true;
    else if (fn === OPS.endAnnotation) inAnnotation = false;
    if (inAnnotation) continue;
    if (fn === OPS.beginText) begins = true;
    const mark = marks.get(fn);
    if (mark) {
      if (stretches[both.length]?.mark !== mark) return null;
      both.push([]);
      continue;
    }
    const glyphs = glyphsOf(OPS, ol, i);
    if (!glyphs) continue;
    const own = both.at(-1)!;
    const { glyphs: read } = stretches[both.length - 1]!;
    words.set(
      i,
      glyphs.map((glyph) => {
        const g = read[own.length];
        const word: ScanWord = begins ? { begins } : {};
        begins = false;
        // One that is not there is caught by the count below.
        if (g?.glyph.code === glyph.originalCharCode)
          own.push({ g: g!, letter: letterOf(glyph), word });
        return word;
      }),
    );
  }
  const drawn = [...words.values()].reduce((n, list) => n + list.length, 0);
  const same =
    both.length === stretches.length &&
    both.every((own, s) => own.length === stretches[s]!.glyphs.length) &&
    drawn === both.reduce((n, own) => n + own.length, 0);
  return same ? { both, words } : null;
}

/** The text the file names for a stretch that is one cluster, spaces and all. */
function nameOf(
  stretch: Stretch,
  next: Stretch | undefined,
  letters: string,
): string | null {
  const { says, glyphs } = stretch;
  if (!says || glyphs.length === 0 || next?.mark !== "end") return null;
  const name = usable(says(glyphs.length));
  if (name === null || LEFTWARD.test(name)) return null;
  return indicName(stretch) !== null ? name : spokenName(name, letters);
}

/**
 * What the file says a letter with its signs is, on a page that runs to the
 * left. Of a stretch with one shape that takes room, the others being drawn on
 * it. A longer name does not say which of its letters stands where, but where
 * the file has letters for all shapes but some side by side, theirs is the rest
 * of it: Chrome draws a sheen as two shapes that have none.
 */
function leftwardNames(both: readonly Both[][], stretches: readonly Stretch[]) {
  both.forEach((own, s) => {
    const { says } = stretches[s]!;
    if (!says || stretches[s + 1]?.mark !== "end") return;
    const letters = own.filter(
      ({ g, letter }) => g.glyph.tx !== 0 && !ONLY_SIGNS.test(letter),
    );
    const plain = letters.map(({ letter }) => plainLetters(letter));
    const from = plain.indexOf("");
    if (letters.length !== 1 && from < 0) return;
    const name = letters.length > 0 ? says(own.length) : null;
    if (!name?.trim() || /[\p{Cc}\ufffd]/u.test(name)) return;
    if (letters.length > 1) {
      const to = plain.lastIndexOf("") + 1;
      const read = (part: string[]) => part.reverse().join("");
      const [before, after] = [
        read(plain.slice(to)),
        read(plain.slice(0, from)),
      ];
      const signs = own.filter((at) => !letters.includes(at));
      if (
        plain.slice(from, to).join("") === "" &&
        signs.every(({ letter }) => plainLetters(letter) === "") &&
        name.length > before.length + after.length &&
        name.startsWith(before) &&
        name.endsWith(after)
      )
        letters[from]!.word.text = name.slice(
          before.length,
          name.length - after.length,
        );
      return;
    }
    for (const at of own)
      if (at === letters[0]) at.word.text = name;
      else at.word.skip = true;
  });
}

/** Writes `name` for a cluster, whose shapes are one word however far apart. */
function writeName(own: readonly Both[], name: string): void {
  own.forEach(({ word }, k) => {
    word.text = k === 0 ? name.trim() : "";
    if (k > 0) word.hangs = true;
  });
  if (name.startsWith(" ")) own[0]!.word.spaced = true;
}

/** Between two text objects more than this is two cells of a table: ems. */
const CELLS = 0.12;

/**
 * The names of clusters whose accent is apart, or that look like another. An
 * accent has a width of its own, which goes far over the letter it stands on:
 * the next cell of a narrow table is measured from the end of that letter.
 */
function apartNames(both: readonly Both[][], stretches: readonly Stretch[]) {
  const { onLine } = drawnSpaces([]);
  const isSpaced = (letter: Both, next: Both | undefined) => {
    if (!next?.word.begins) return false;
    const [end, start] = [onLine(letter.g), onLine(next.g)];
    return level(end, start) && start.from - end.to > CELLS * start.em;
  };
  both.forEach((own, s) => {
    const letters = own.map(({ letter }) => letter).join("");
    if (!APART.test(letters)) return;
    const name = nameOf(stretches[s]!, stretches[s + 1], letters);
    if (name === null || isOfAnotherScript(name, letters)) return;
    writeName(own, name);
    const next = both.slice(s + 1, s + 4).find((glyphs) => glyphs.length > 0);
    if (own.length > 1 && isSpaced(own[0]!, next?.[0]))
      next![0]!.word.spaced = true;
  });
}

/** An accent of Word's: a shape without a width that it calls a space. */
const isAccent = (glyph: GlyphLike) =>
  glyph.width === 0 && /^\s$/u.test(letterOf(glyph));
/** What it is drawn on, and has in its own letter already. */
const ACCENTED = /[^\p{ASCII}\P{L}]$/u;

/**
 * What needs no second reading: Cyrillic schwas, and the accents that Word
 * calls spaces. Returns `known`, or the words of a page that has none yet.
 */
function plainWords(
  OPS: NodePdfjs["OPS"],
  ol: OpList,
  known: ReadonlyMap<number, ScanWord[]> | null,
): ReadonlyMap<number, ScanWord[]> | null {
  const words = new Map<number, ScanWord[]>(known ?? []);
  const all: { glyph: GlyphLike; word: ScanWord }[] = [];
  ol.fnArray.forEach((_, i) => {
    const glyphs = glyphsOf(OPS, ol, i);
    if (!glyphs) return;
    let own = words.get(i);
    if (!own) words.set(i, (own = glyphs.map(() => ({}))));
    glyphs.forEach((glyph, k) => all.push({ glyph, word: own![k]! }));
  });
  let changed = known !== null;
  let last = "";
  for (const { glyph, word } of all) {
    if (isAccent(glyph) && ACCENTED.test(last)) {
      word.skip = changed = true;
      continue;
    }
    last = word.text ?? letterOf(glyph);
  }
  const texts = all.map(({ glyph, word }) =>
    word.skip ? "" : (word.text ?? letterOf(glyph)),
  );
  const spelled = cyrillicSchwas(texts.join(""));
  let at = 0;
  texts.forEach((text, k) => {
    const own = spelled.slice(at, (at += text.length));
    if (own === text) return;
    all[k]!.word.text = own;
    changed = true;
  });
  return changed ? words : null;
}

/**
 * The words of page `pageNumber` of `doc`, for the operators pdf.js paints it
 * by; null where the page stays as pdf.js reads it. `load` is asked only for a
 * page with a letter of an Indian script, of a right-to-left one where
 * `leftward` ones are wanted, or of {@link APART} on a page with marks.
 */
export async function scanWords(
  load: () => Promise<PDFDocument | null>,
  pageNumber: number,
  ol: OpList,
  OPS: NodePdfjs["OPS"],
  leftward = false,
): Promise<ScanWords | null> {
  const has = (letters: RegExp) =>
    ol.fnArray.some((_, i) =>
      glyphsOf(OPS, ol, i)?.some((g) => letters.test(letterOf(g))),
    );
  const isIndic = has(INDIC);
  const isLeftward = leftward && has(LEFTWARD);
  const isApart =
    ol.fnArray.includes(OPS.beginMarkedContentProps) && has(APART);
  /** The page as it is without a second reading. */
  const plain = () => (isIndic ? null : plainWords(OPS, ol, null));
  const doc = isIndic || isLeftward || isApart ? await load() : null;
  // An encrypted file is still encrypted in pdf-lib's hands.
  if (!doc || doc.isEncrypted) return plain();
  const lib = await import("pdf-lib");
  let stretches: Stretch[];
  try {
    const page = doc.getPages()[pageNumber - 1];
    if (!page) return plain();
    stretches = stretchesOf(lib, analyzePage(lib, page, { left: PAGE_BUDGET }));
  } catch {
    return plain();
  }
  const read = matched(OPS, ol, stretches);
  if (!read) return plain();
  if (!isIndic) {
    if (isLeftward) leftwardNames(read.both, stretches);
    if (isApart) apartNames(read.both, stretches);
    // Of the words of an Indian page only what is said of a glyph is wanted.
    for (const { word } of read.both.flat()) delete word.begins;
    const said = read.both
      .flat()
      .some(({ word }) => word.text !== undefined || word.skip);
    return isLeftward || said ? plainWords(OPS, ol, read.words) : plain();
  }
  const all = read.both.flat();
  const spaces = drawnSpaces(all.map(({ g }) => g));
  if (!spaces.indic) return null;

  /** Per glyph: the next one that is not called a space. */
  const after = new Map<Both, Both | undefined>();
  let next: Both | undefined;
  for (let i = all.length - 1; i >= 0; i--) {
    after.set(all[i]!, next);
    if (!isCalledSpace(all[i]!.g)) next = all[i];
  }

  read.both.forEach((own, s) => {
    const letters = own.map(({ letter }) => letter).join("");
    const name = nameOf(stretches[s]!, stretches[s + 1], letters);
    if (name === null) return;
    writeName(own, name);
    const follower = after.get(own.at(-1)!);
    if (name.endsWith(" ") && follower) follower.word.spaced = true;
  });

  if (isLeftward) leftwardNames(read.both, stretches);

  /** A space without a width is the shape of a sign. */
  const isSpace = (g: Glyph) => spaces.isSpace(g) && g.glyph.tx !== 0;

  all.forEach((at, i) => {
    const { g, word } = at;
    const following = after.get(at);
    if (!isCalledSpace(g)) {
      const text = word.text ?? at.letter;
      if (g.glyph.tx === 0 && (INDIC.test(text) || !g.glyph.unicode))
        word.hangs = true;
      // Word draws the space before "(" or "01712" and gives it the name of
      // what comes next. On a page of nothing but blanks (a text layer over a
      // scan) they are the letters.
      const [before, beside] = [all[i - 1]?.g, all[i + 1]?.g];
      if (
        before &&
        beside &&
        isBlank(g) &&
        !isBlank(before) &&
        !isBlank(beside)
      ) {
        const [here, there] = [spaces.onLine(g), spaces.onLine(beside)];
        if (level(here, there) && there.from - here.from > ROOM * here.em)
          word.spaced = true;
      }
    } else if (!isSpace(g)) {
      const beforeIndic =
        !!following &&
        (following.g.glyph.unicode === "" ||
          INDIC.test(following.word.text ?? following.letter));
      if (word.text === undefined && (spaces.isInk(g) || beforeIndic))
        word.text = "";
    } else if (following) {
      const [here, there] = [spaces.onLine(g), spaces.onLine(following.g)];
      if (there.from < here.from - AHEAD * here.em) word.skip = true;
    }
  });
  return read.words;
}
