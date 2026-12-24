/**
 * fontkit, asked to shape each script of a line with that script's own rules.
 *
 * fontkit's `layout()` takes ONE script for the whole string, from its first
 * letter. After "Name: " a Bengali word was therefore shaped as Latin: the
 * vowel signs that are drawn before their consonant stayed after it, and no
 * conjunct was formed (measured 2026-12-23; a Bengali word by itself was
 * right). Here the line is cut into runs of one script, each run is shaped by
 * itself, and the runs are joined into the one result a caller asked for.
 *
 * Cut HERE because everything reads the same `layout()`: pdf-lib's encoding,
 * its widths, its subset and its glyph-to-text map, our `.notdef` check and
 * the form-field shaper. They cannot disagree about a line. And here rather
 * than in `unicode-font.ts` because that module is in the first load of every
 * page whose runner draws text, while this one arrives with fontkit.
 *
 * Then `cluster-glyphs.ts` puts together what the shaper took apart: a letter
 * with moved parts, or one that would not read back as typed, becomes one
 * glyph. Until 2026-12-23 those offsets were lost: the ra-phala of "গ্রাম" hung
 * under the next letter, and "কর্মী" was copied without its reph.
 *
 * A text of one script whose glyphs are neither moved nor merged is handed to
 * fontkit untouched, so it gets exactly what it always got.
 */
import * as fontkitModule from "fontkit";
import type { FontkitFont, FontkitRun } from "fontkit";
import {
  hasTrueTypeOutlines,
  WORDS,
  boxAround,
  joinLetters,
  writeJoinedGlyphs,
  type JoinedGlyphs,
} from "./cluster-glyphs";

/**
 * The scripts the shipped faces hold, one group each. Han, kana and Bopomofo
 * are one group: they share a line in ordinary Japanese and Chinese, and no
 * shipped face shapes them differently. `fontkit-by-script.test.ts` reads the
 * faces and fails when one holds a script that is not listed.
 */
const SCRIPT_OF_LETTER =
  /(\p{Script=Latin})|(\p{Script=Greek})|(\p{Script=Cyrillic})|(\p{Script=Bengali})|(\p{Script=Devanagari})|([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}])|(\p{Script=Hangul})/u;
const MARK = /\p{M}/u;

/** The group a character belongs to, or 0 for one that fits every script. */
function groupOf(character: string): number {
  const match = SCRIPT_OF_LETTER.exec(character);
  return match ? match.indexOf(match[0], 1) : 0;
}

/**
 * `text` in runs of one script, in order and with nothing lost.
 *
 * Spaces, digits, punctuation, the danda (U+0964, U+0965), joiners and accents
 * belong to no script of their own. They stay with the run before them, or
 * with the first run when the text begins with them.
 *
 * A combining mark never starts a run, not even a mark of another script. In
 * "PDFের" the vowel sign has no Bengali letter to go before. Shaped as the
 * start of a Bengali run it would bring a dotted circle the reader never
 * typed; kept in the Latin run it is drawn where it was typed.
 */
export function scriptRuns(text: string): string[] {
  const runs: string[] = [];
  let run = "";
  let current = 0;
  for (const character of text) {
    const group = groupOf(character);
    if (group !== 0 && group !== current) {
      if (current === 0) current = group;
      else if (!MARK.test(character)) {
        runs.push(run);
        run = "";
        current = group;
      }
    }
    run += character;
  }
  runs.push(run);
  return runs;
}

type Create = (bytes: Uint8Array) => FontkitFont;

// Both spellings, because the bundler picks the entry point: the ESM build
// exposes named exports and the CJS interop hands back a `default`.
const { create: named, default: whole } = fontkitModule as {
  create?: Create;
  default?: { create?: Create };
};
const createFont = named ?? whole?.create;

/** Scripts that reorder and merge letters, among those the faces hold. */
const JOINING = /[\p{Script=Bengali}\p{Script=Devanagari}]/u;

/** Did the shaper move a glyph from its plain place, or take its room away? */
const moves = ({ glyphs, positions }: FontkitRun) =>
  positions.some(
    (p, i) =>
      p.xOffset !== 0 ||
      p.yOffset !== 0 ||
      (p.xAdvance === 0 && glyphs[i]!.advanceWidth !== 0),
  );

/** How many words, and letters, a font remembers before it starts again. */
const MOST_WORDS = 20_000;

function append(line: FontkitRun, { glyphs, positions }: FontkitRun): void {
  for (const glyph of glyphs) line.glyphs.push(glyph);
  for (const position of positions) line.positions.push(position);
}

function openByScript(open: Create, bytes: Uint8Array): FontkitFont {
  const font = open(bytes);
  const layout = font.layout.bind(font);
  const outlines = hasTrueTypeOutlines(font);
  /*
   * The fuller shaping rules (patches/fontkit@2.0.4.patch) make a mark its own
   * glyph that has to stand at its offset. Asked for where offsets are always
   * kept; elsewhere only if the caller asked (Fill Forms does).
   *
   * And shaped with an empty glyph cache. fontkit keeps ONE object per glyph
   * with the characters it first stood for, and the shaper reads those: a
   * letter first met inside a conjunct was then shaped as that conjunct.
   */
  const flags = font as FontkitFont & {
    placesGlyphs?: boolean;
    _glyphs?: unknown;
  };
  const shapeJoining: typeof layout = (...args) => {
    const asked = flags.placesGlyphs;
    const known = flags._glyphs;
    let run: FontkitRun;
    flags.placesGlyphs = true;
    flags._glyphs = {};
    try {
      run = layout(...args);
    } finally {
      flags.placesGlyphs = asked;
      flags._glyphs = known;
    }
    // Back to the one object a glyph has everywhere else: the embedded font
    // can say only one thing about it.
    run.glyphs.forEach((glyph, i) => {
      run.glyphs[i] = flags.getGlyph(glyph.id, glyph.codePoints);
    });
    return run;
  };
  type Options = [unknown, string?, string?, string?];
  const joined: JoinedGlyphs = new Map();
  /**
   * A joining script word by word. No rule of the shipped faces reaches over a
   * space (the tests shape whole lines and compare), and a word is asked for
   * again and again while a paragraph is wrapped, measured and drawn, so what
   * it became is kept.
   */
  const words = new Map<string, FontkitRun>();
  /**
   * The glyph ids of a letter, or of two. A text has few different ones, and a
   * line without a space is a new word each time a letter is added to it:
   * without this every letter of it was shaped again, twice.
   */
  const letters = new Map<string, readonly number[]>();
  const lettersIn = (options: Options) => {
    const asked = JSON.stringify(options);
    return (piece: string): readonly number[] => {
      const key = piece + asked;
      let ids = letters.get(key);
      if (!ids) {
        if (letters.size > MOST_WORDS) letters.clear();
        ids = shapeJoining(piece, ...options).glyphs.map((g) => g.id);
        letters.set(key, ids);
      }
      return ids;
    };
  };
  const wordOf = (word: string, options: Options): FontkitRun => {
    const key = JSON.stringify([word, options]);
    let run = words.get(key);
    if (!run) {
      if (words.size > MOST_WORDS) words.clear();
      run = shapeJoining(word, ...options);
      joinLetters(run, word, lettersIn(options), joined, true);
      words.set(key, run);
    }
    return run;
  };
  const shapeRun = (text: string, options: Options): FontkitRun => {
    if (outlines && JOINING.test(text)) {
      const line = layout("", ...options);
      for (const [word] of text.matchAll(WORDS))
        append(line, wordOf(word, options));
      return line;
    }
    const idsOf = (piece: string) =>
      layout(piece, ...options).glyphs.map((g) => g.id);
    const run = layout(text, ...options);
    if (outlines && moves(run)) joinLetters(run, text, idsOf, joined, false);
    return run;
  };
  font.layout = (text, features, script, language, direction) => {
    const shape = (piece: string): FontkitRun =>
      shapeRun(piece, [features, script, language, direction]);
    const [first, ...rest] = scriptRuns(text);
    const line = shape(first!);
    // `advanceWidth` and `bbox` are computed from these two arrays, so they
    // are the whole line's as soon as the arrays are.
    for (const run of rest) append(line, shape(run));
    return line;
  };
  if (!outlines) return font;
  const createSubset = font.createSubset.bind(font);
  font.createSubset = () => writeJoinedGlyphs(createSubset());
  // pdf-lib writes this as the PDF's /FontBBox, which a reader may clip by,
  // and a stacked letter can hang below any single glyph of the face.
  // Read from `head`: fontkit's own `bbox` cannot be replaced once read.
  const { xMin, yMin, xMax, yMax } = font.head;
  const face = { minX: xMin, minY: yMin, maxX: xMax, maxY: yMax };
  let box = face;
  let seen = 0;
  Object.defineProperty(font, "bbox", {
    get() {
      if (joined.size !== seen) box = boxAround(face, joined);
      seen = joined.size;
      return box;
    },
  });
  return font;
}

/**
 * fontkit's `create`, with {@link scriptRuns} in front of `layout`. Undefined
 * when fontkit exposed none, which `loadFontkit` reports in its own words.
 */
export const create: Create | undefined =
  typeof createFont === "function"
    ? (bytes) => openByScript(createFont, bytes)
    : undefined;
