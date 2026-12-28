import type { PDFDocument } from "pdf-lib";
import { loadPdf } from "./engine";
import { loadPdfLib, type PdfLibModule } from "./pdf-lib";
import {
  analyzePage,
  apply,
  mul,
  type Box,
  type Mat,
  type StreamAnalysis,
} from "./editor/page-content";
import {
  baseOf,
  calledSpaces,
  drawnSpaces,
  INDIC,
  isCalledSpace,
  level,
  type DrawnSpaces,
  type Glyph,
  type OnLine,
} from "./drawn-spaces";
import { stretchesOf, usable, type Stretch } from "./marked-stretches";
import { cyrillicSchwas, sameDrawing } from "./same-drawing";
import { PRIVATE, PRIVATE_TEXT, SHAPED } from "./shaped-text";
import type { TextItemLike } from "./text";
import { loadPageTree } from "./load-page-tree";

// In this part, not one of its own: what reads a font's glyphs is here already,
// and each part more is an entry in the script every page loads first.
export { ownStyles } from "./own-unit-styles";

/**
 * A page's text with the letters the FILE names.
 *
 * Chrome, which draws with Skia, writes Bengali or Hindi as shapes: a joined
 * letter is one shape with no letter of its own, and a vowel sign is stored
 * where it is drawn, before its letter. (Other programs that draw with Skia
 * should do the same. That is not measured: every sample here is Chromium's.)
 * pdf.js gives U+0000 for the first and the drawn order for the second. What
 * the letters are stands beside them, in the /ActualText of the marked content
 * round each such cluster, and pdf.js (6.2.108) does not read it.
 *
 * pdf.js can say where in its text each marked content begins and ends. Our own
 * reading of the page knows what each one says. Only when the two lists of
 * marks agree one for one are they put together; if not, the page keeps the
 * text pdf.js gave. Which page loads this module, `./shaped-text` decides.
 *
 * What is changed, and nothing else:
 *
 *  - a cluster whose shapes gave a U+0000 or a letter of a script that joins
 *    or reorders its letters gets the text the file names. One that reads as
 *    plain Latin stays as it is drawn: a file can say something else than the
 *    page shows;
 *  - of any other script a cluster gets its name when both would look the same
 *    (`./same-drawing`, 2026-12-27): "и" and an accent that has no letter is
 *    "й", and "ə" may be the Cyrillic "ә". That one needs no name in a word
 *    whose other letters are Cyrillic;
 *  - a space next to such a letter goes when the page has no gap there. pdf.js
 *    counts no width for a mark, so it sees a gap after "মূ" where the next
 *    letter follows at once. A gap that is there stays a space;
 *  - a line end that pdf.js puts inside a line goes to the end of the line
 *    above. Between two words a space stays in its place. Where it sees none
 *    and the next piece is a line further, there is one;
 *  - pieces of a right-to-left run (`/ReversedChars`), which are drawn from
 *    left to right, are put in the order they are read.
 */

/** A page's items with the named letters, and how they map to pdf.js's own. */
export interface NamedPage {
  items: TextItemLike[];
  /** Per item: which item of `drawn` it is. */
  from: number[];
  /**
   * pdf.js's own items, with their line ends where the lines end, and an item
   * of U+0000 for each cluster that pdf.js has none for.
   */
  drawn: TextItemLike[];
  /** Where a letter stands that the file calls a space. */
  unsaid: UnsaidLetter[];
  /** The clusters that got their text from the file. */
  clusters: NamedCluster[];
  /**
   * Per item of `items` and of `drawn`: where in its text a space stands that
   * the page does not draw. pdf.js made it from a gap, and the gap may be a
   * part of a word: Telugu draws one 0.33 em wide inside "వ్యక్తి".
   */
  guessed: { items: number[][]; drawn: number[][] };
  /** Per item of `items`: those of one right-to-left run have one number. */
  run: number[];
  /** It has a cluster whose name is more than what looks the same as it. */
  shaped: boolean;
}

/** A letter that the file calls a space: its box, its baseline and its line. */
export interface UnsaidLetter {
  box: Box;
  base: Box;
  line: OnLine;
}

/** Its box is that of every shape of it, in the page's space. */
export interface NamedCluster extends Box {
  /** Its items, by their place in `drawn`. */
  drawn: number[];
  /** The baseline of its shapes. */
  base: Box;
  /** Its last shape has no width: its ink hangs over what follows. */
  hangs: boolean;
  /** Its name is more than one word: which part is where, nothing says. */
  wide?: true;
}

/** What pdf.js puts between its items when it is asked for the marks. */
interface Marker {
  type: string;
  tag?: string | null;
}
type MarkedItem = TextItemLike | Marker;

const isMarker = (item: MarkedItem): item is Marker =>
  typeof (item as Marker).type === "string";

const MARKS: Record<string, Stretch["mark"]> = {
  beginMarkedContent: "begin",
  beginMarkedContentProps: "beginProps",
  endMarkedContent: "end",
};

/** pdf.js's items by the stretch they are in, or null when the marks differ. */
function itemsByStretch(
  marked: readonly MarkedItem[],
  drawn: readonly TextItemLike[],
  stretches: readonly Stretch[],
): number[][] | null {
  const out: number[][] = [[]];
  let at = 0;
  for (const item of marked) {
    if (isMarker(item)) {
      const own = stretches[out.length];
      if (!own || own.mark !== MARKS[item.type]) return null;
      if (own.mark !== "end" && own.tag !== (item.tag ?? null)) return null;
      out.push([]);
    } else {
      // Asking for the marks must not change the text itself.
      const same = drawn[at];
      if (
        !same ||
        same.str !== item.str ||
        same.width !== item.width ||
        same.hasEOL !== item.hasEOL
      )
        return null;
      out[out.length - 1]!.push(at++);
    }
  }
  return at === drawn.length && out.length === stretches.length ? out : null;
}

/** A gap that pdf.js takes for a space, in ems (6.2.108 says 0.102). */
const GAP = 0.1;
/**
 * On a page that names its clusters a gap is a space only when it is nearly as
 * wide as the spaces drawn there: Noto Sans Bengali kerns "স্কুলে" 0.105 apart
 * in the middle, and the end of "ক্ত" hangs 0.21 over what follows, which is no
 * space in "ডাক্তার". Its own space is 0.26 wide.
 */
const NEARLY = 0.9;
/** The least and the most that can be. */
const [NARROW, WIDE] = [0.15, 0.25];
/** In ems: this near is the same place. */
const ON_IT = 0.03;
/** How far back the end of a word is looked for: marks hang over letters. */
const NEAR = 8;

/** What is a space on a page that names its clusters, in ems. */
function namedGap(all: readonly Glyph[]): number {
  const isShaped = (g: Glyph | undefined) =>
    !!g && (g.glyph.unicode === "" || SHAPED.test(g.glyph.unicode));
  let least = Infinity;
  all.forEach(({ show, glyph }, i) => {
    // Those in the line of such letters: a page number or a line of code may
    // stand on the same page, in another font.
    if (glyph.unicode !== " ") return;
    if (!isShaped(all[i - 1]) && !isShaped(all[i + 1])) return;
    // The space of the font itself, without the word and letter spacing.
    const wide = show.font?.width(glyph.code) ?? 0;
    if (wide > 0) least = Math.min(least, wide);
  });
  return least === Infinity
    ? NARROW
    : Math.min(WIDE, Math.max(NARROW, least * NEARLY));
}

/**
 * What the page has before the glyphs [at, to): a space that is `drawn`, a
 * `gap` of at least that many ems by the font's own widths, or `nothing`.
 * `unknown` when it cannot be told.
 */
function spaceBefore(
  all: readonly Glyph[],
  at: number,
  to: number,
  gap: number,
  spaces: DrawnSpaces,
): "drawn" | "gap" | "nothing" | "unknown" {
  const { isSpace } = spaces;
  let space = at;
  while (space > 0 && isSpace(all[space - 1]!)) space--;
  const word: Glyph[] = [];
  for (let i = at - 1; i >= 0 && word.length < NEAR; i--) {
    if (isSpace(all[i]!)) break;
    word.push(all[i]!);
  }
  const next = all.slice(at, to).filter((g) => !isSpace(g));
  if (next.length === 0 || (word.length === 0 && space === at))
    return space < at ? "drawn" : "unknown";
  const { show, glyph } = next[0]!;
  const [a, b, c, d, e, f] = mul(glyph.tm, show.ctm);
  const along = Math.hypot(a, b);
  const em = along * Math.abs(show.fs * show.th);
  const tall = Math.hypot(c, d) * Math.abs(show.fs);
  if (!(em > 0 && tall > 0)) return space < at ? "drawn" : "unknown";
  /** Along the line from where `next` starts and off it, in ems. */
  const place = (g: Glyph, x: number) => {
    const p = apply(mul(g.glyph.tm, g.show.ctm), x, 0);
    const [dx, dy] = [p.x - e, p.y - f];
    return {
      x: (dx * a + dy * b) / along / em,
      y: Math.abs(dx * b - dy * a) / along / tall,
    };
  };
  // A sign that hangs without a width of its own begins no word: "র্ম" has its
  // sign 0.28 em past the letter.
  const hangs = ({ glyph }: Glyph) =>
    spaces.indic &&
    glyph.tx === 0 &&
    (glyph.unicode === "" || INDIC.test(glyph.unicode));
  const begins = next.filter((g) => !hangs(g));
  if (space === at && begins.length === 0) return "nothing";
  const start = Math.min(
    ...(begins.length > 0 ? begins : next).map((g) => place(g, 0).x),
  );
  if (space < at) {
    // Chrome draws the sign that keeps two letters apart (U+200C) as a space
    // that the next letter stands on.
    const from = place(all[space]!, 0);
    return Math.abs(start - from.x) < ON_IT && from.y < ON_IT
      ? "nothing"
      : "drawn";
  }
  const ends = word
    .map((g) => place(g, spaces.endOf(g)))
    .filter((p) => p.y < 1);
  if (ends.length === 0) return "unknown";
  const end = Math.max(...ends.map((p) => p.x));
  // One that is drawn at another time than the letters beside it.
  const line = spaces.onLine(next[0]!);
  const on = (x: number) => line.from + x * em;
  if (start > end && spaces.between(on(end), { ...line, from: on(start) }))
    return "drawn";
  // The "(" of "(কোন)" stands 0.108 before its word.
  const least = word[0] && spaces.isInk(word[0]) ? Math.max(gap, NARROW) : gap;
  return start - end >= least ? "gap" : "nothing";
}

/**
 * Two pieces this far from each other, in ems, are two words, also when pdf.js
 * has nothing between them: the cells of a table. Letters that are set apart
 * for looks are nearer (3 px at 16 px, and the end of "ক্ত", is 0.4).
 */
const APART = 0.6;

/** And this far below the last piece, in its own heights, is another line. */
const NEW_LINE = 0.9;

/** The letters of `text` as they are compared: no spaces, no joiners. */
const lettersOf = (text: string) => [
  ...text.normalize("NFKC").replace(/[\s\p{Cf}]/gu, ""),
];

/** The items of one stretch, and its glyphs: `all` from `start` on. */
interface Piece {
  strings: readonly string[];
  /** Per string: pdf.js has turned it round already, the glyphs are as drawn. */
  turned: readonly boolean[];
  all: readonly Glyph[];
  start: number;
  cluster: boolean;
  /** The last letter before it. */
  last: string;
  /** What is a space, in ems. */
  gap: number;
  spaces: DrawnSpaces;
}

/** A string, and where in it a space stands that the page does not draw. */
interface Spaced {
  str: string;
  guessed: number[];
}

/**
 * The strings of a piece as they are, and without the spaces that the page does
 * not have.
 */
function spacesOf(piece: Piece): { all: Spaced[]; kept: Spaced[] } {
  const { strings, turned, all, start, cluster, gap, spaces } = piece;
  /** Per letter: the glyph that is named by it. */
  const owner = all
    .slice(start)
    .flatMap((g, i) => lettersOf(g.glyph.unicode || "\0").map(() => start + i));
  const known = owner.length === lettersOf(strings.join("")).length;
  const inOrder = (str: string, n: number) =>
    turned[n] ? [...str].reverse() : [...str];
  const chars = strings.flatMap((str, n) =>
    inOrder(str, n).map((ch) => ({
      ch,
      n,
      next: "",
      is: "drawn" as ReturnType<typeof spaceBefore>,
    })),
  );
  let next = "";
  for (const char of [...chars].reverse()) {
    char.next = next;
    if (char.ch.trim()) next = char.ch;
  }
  let seen = 0;
  let prev = piece.last;
  for (const char of chars) {
    const { ch, next: after } = char;
    if (ch.trim()) {
      seen += lettersOf(ch).length;
      prev = ch;
    } else if (SHAPED.test(prev) || SHAPED.test(after)) {
      let at = known || seen === 0 ? owner[seen] : undefined;
      let to = (at ?? 0) + 1;
      if (seen === 0) {
        at = start;
        while (at < all.length && spaces.isSpace(all[at]!)) at++;
        to = cluster ? all.length : at + 1;
      }
      char.is =
        at === undefined ? "unknown" : spaceBefore(all, at, to, gap, spaces);
    }
  }
  // In one walk: a page without marks is one piece of all its strings.
  const perString = strings.map((): typeof chars => []);
  for (const char of chars) perString[char.n]!.push(char);
  const said = (keep: (is: (typeof chars)[number]["is"]) => boolean) =>
    perString.map((letters, n) => {
      const own = letters.filter((char) => keep(char.is));
      if (turned[n]) own.reverse();
      const guessed: number[] = [];
      let str = "";
      for (const { ch, is } of own) {
        if (is !== "drawn") guessed.push(str.length);
        str += ch;
      }
      return { str, guessed };
    });
  return { all: said(() => true), kept: said((is) => is !== "nothing") };
}

function boxOver(boxes: readonly Box[]): Box {
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

/**
 * Where a piece of text is that stands for all of `glyphs`: along its own
 * line, from the first of them to the end of the last.
 */
function placeOver(item: TextItemLike, glyphs: readonly Glyph[]) {
  const t = item.transform;
  if (!Array.isArray(t) || item.dir === "ttb") return {};
  const [a, b, c, d, e, f] = t.map(Number) as Mat;
  const along = Math.hypot(a, b);
  if (!(along > 0)) return {};
  const at = ({ show, glyph }: Glyph, x: number) => {
    const p = apply(mul(glyph.tm, show.ctm), x, 0);
    return ((p.x - e) * a + (p.y - f) * b) / along;
  };
  const inked = glyphs.filter((g) => !isCalledSpace(g));
  const from = Math.min(...inked.map((g) => at(g, 0)));
  const to = Math.max(...inked.map((g) => at(g, g.glyph.tx)));
  if (!Number.isFinite(to - from)) return {};
  const transform = [
    a,
    b,
    c,
    d,
    e + (from * a) / along,
    f + (from * b) / along,
  ];
  return { transform, width: to - from };
}

/** Shapes that read as plain Latin are not spoken for. */
const PLAIN = /^[ -~]*$/;

/** {@link SHAPED} without U+0000: that is a shape of whatever script. */
const JOINED = new RegExp(SHAPED.source.replace("\\u0000", ""), "u");
/** Letters whose font has none for them. */
const NAMELESS = /\0/;

/** Is `drawn` a text of letters that need no name to be read? */
const isPlainText = (drawn: string) =>
  !NAMELESS.test(drawn) && !JOINED.test(drawn) && !PRIVATE.test(drawn);

/**
 * Is `text` what these shapes are, going by what they read as themselves?
 * Until 2026-12-27 one without a letter was enough for any name, of any script.
 */
export const speaksFor = (text: string, drawn: string) =>
  !PLAIN.test(drawn) &&
  (JOINED.test(drawn) || JOINED.test(text) || sameDrawing(text, drawn));

/**
 * Is `name` in a script that joins its letters, and `drawn` in none? An old
 * Bengali font reads as "ł", beside others that do not. On a page with no
 * letter of such a script at all, what is drawn is what is seen.
 */
export const isOfAnotherScript = (name: string, drawn: string) =>
  JOINED.test(name) && isPlainText(drawn);

/** What to write for a cluster that is `drawn`, when that is not `drawn`. */
export function spokenName(text: string | null, drawn: string): string | null {
  if (text === null || !speaksFor(text, drawn)) return null;
  if (JOINED.test(drawn) || JOINED.test(text)) return text;
  // Chrome says "e" and an accent for a "\u00e9" that was typed so.
  const name = text.normalize("NFC");
  return name.trim() === drawn.trim() ? null : name;
}

/** A letter of a script that runs to the left. */
const LEFTWARD = /[\p{Script=Hebrew}\p{Script=Arabic}]/u;

const strOf = (item: TextItemLike) =>
  typeof item.str === "string" ? item.str : "";

/**
 * What the file says a cluster is when none of its shapes has a letter in the
 * font's own table, and that is a word of an Indian script.
 */
export function indicName({ says, glyphs }: Stretch): string | null {
  if (!says || !glyphs.some((g) => g.glyph.unicode === "")) return null;
  if (!glyphs.every((g) => g.glyph.unicode === "" || isCalledSpace(g)))
    return null;
  const text = usable(says(glyphs.length));
  return text !== null && INDIC.test(text) ? text : null;
}

/**
 * pdf.js's items, and one of U+0000 for each cluster that it has none for: it
 * leaves out a shape whose code is that of white space. The letter goes where
 * the shape is, and not to the word before it.
 */
function withNameless(
  seen: readonly TextItemLike[],
  read: readonly number[][],
  stretches: readonly Stretch[],
): { drawn: TextItemLike[]; groups: number[][] } {
  const drawn: TextItemLike[] = [];
  const groups = read.map((group, s) => {
    const own = group.map((i) => drawn.push(seen[i]!) - 1);
    const { glyphs } = stretches[s]!;
    const beside = seen[group.at(-1) ?? -1] ?? drawn.at(-1) ?? seen[0];
    if (
      beside &&
      stretches[s + 1]?.mark === "end" &&
      group.every((i) => strOf(seen[i]!).trim() === "") &&
      indicName(stretches[s]!) !== null
    ) {
      const shape = glyphs.find((g) => g.glyph.unicode === "")!;
      const transform = placeOf(shape);
      const [a, b, c, d] = mul(shape.glyph.tm, shape.show.ctm);
      own.push(
        drawn.push({
          str: "\0",
          dir: "ltr",
          transform,
          width: Math.abs(shape.glyph.tx) * Math.hypot(a, b),
          height: Math.abs(shape.show.fs) * Math.hypot(c, d),
          // The viewer's text layer looks up a style by it.
          fontName: beside.fontName,
          hasEOL: false,
        }) - 1,
      );
    }
    return own;
  });
  return { drawn, groups };
}

/** `seen` with the letters the file names, or null when nothing changes. */
function nameLetters(
  lib: PdfLibModule,
  analysis: StreamAnalysis,
  seen: readonly TextItemLike[],
  marked: readonly MarkedItem[],
): NamedPage | null {
  const stretches = stretchesOf(lib, analysis);
  const read = itemsByStretch(marked, seen, stretches);
  if (!read) return null;

  const { drawn, groups } = withNameless(seen, read, stretches);
  const spaces = drawnSpaces(stretches.flatMap((s) => s.glyphs));
  const lined = withLineEnds(drawn, groups, stretches, spaces);
  const out = lined.map((item) => ({ ...item }));
  const isShaped = seen.some(
    (item) => SHAPED.test(strOf(item)) || PRIVATE_TEXT.test(strOf(item)),
  );
  /** Per stretch: its text by name, when it is a cluster that has one. */
  const names = stretches.map(({ says, glyphs }, s) => {
    // A mark round one cluster and nothing else: the next mark ends it.
    if (!says || glyphs.length === 0 || stretches[s + 1]?.mark !== "end")
      return null;
    const visible = groups[s]!.filter((i) => lined[i]!.str.trim() !== "");
    // One text cannot be given to two lines.
    if (visible.slice(0, -1).some((i) => lined[i]!.hasEOL)) return null;
    const nameless = indicName(stretches[s]!);
    if (nameless !== null) return nameless;
    const shapes = visible.map((i) => lined[i]!.str).join("");
    if (PLAIN.test(shapes) || shapes.includes("\n")) return null;
    const name = spokenName(usable(says(glyphs.length)), shapes);
    return name !== null && !isShaped && isOfAnotherScript(name, shapes)
      ? null
      : name;
  });
  /** Per stretch: its name only looks like what its letters say. */
  const looks = names.map(
    (name, s) =>
      name !== null &&
      !JOINED.test(name) &&
      isPlainText(groups[s]!.map((i) => lined[i]!.str).join("")),
  );
  const shaped = names.some((name, s) => name !== null && !looks[s]);
  const gap = shaped ? namedGap(stretches.flatMap((s) => s.glyphs)) : GAP;
  const guessed: NamedPage["guessed"] = {
    items: drawn.map(() => []),
    drawn: drawn.map(() => []),
  };
  const clusters: NamedCluster[] = [];
  const all: Glyph[] = [];
  let last = "";
  stretches.forEach(({ glyphs }, s) => {
    const start = all.length;
    for (const g of glyphs) all.push(g);
    const group = groups[s]!;
    const visible = group.filter((i) => out[i]!.str.trim() !== "");
    const text = names[s]!;
    const said = spacesOf({
      strings: group.map((i) => out[i]!.str),
      turned: group.map((i) => drawn[i]!.dir === "rtl"),
      all,
      start,
      cluster: text !== null,
      last,
      gap,
      spaces,
    });
    group.forEach((i, k) => {
      out[i]!.str = said.kept[k]!.str;
      guessed.items[i] = said.kept[k]!.guessed;
      guessed.drawn[i] = said.all[k]!.guessed;
    });
    if (text !== null) {
      const first = visible[0]!;
      const space = /^\s/u.test(out[first]!.str) ? " " : "";
      const isGuess = guessed.items[first]![0] === 0;
      // The widest piece stands for all: a mark may be drawn off the line.
      const carrier = visible.reduce((a, b) =>
        Number(drawn[b]!.width) > Number(drawn[a]!.width) ? b : a,
      );
      for (const i of visible) {
        out[i]!.str = "";
        guessed.items[i] = [];
      }
      const word = text.trim();
      // What stands before a word on the page stands after it in this script.
      const leftward = LEFTWARD.test(word);
      if (space && isGuess)
        guessed.items[carrier] = [leftward ? word.length : 0];
      Object.assign(out[carrier]!, placeOver(drawn[carrier]!, glyphs), {
        str: leftward ? word + space : space + word,
        // pdf.js has none for a mark or for a shape without a letter.
        ...(leftward ? { dir: "rtl" } : {}),
      });
      const inked = glyphs.filter((g) => !isCalledSpace(g));
      clusters.push({
        drawn: visible,
        ...boxOver(inked.map((g) => g.glyph.box)),
        base: boxOver(inked.map((g) => baseOf(g.show, g.glyph))),
        hangs: inked.at(-1)?.glyph.tx === 0,
        ...(/\s/u.test(word) ? { wide: true as const } : {}),
      });
    }
    for (const i of group) last = [...out[i]!.str.trimEnd()].pop() ?? last;
    // An accent that is drawn apart has a width, which pdf.js takes for a
    // space: "Tiế ng" in Georgia.
    if (text !== null && !JOINED.test(text)) last = "\0";
  });

  spellSchwas(out);
  const { order: from, run } = readOrder(out, stretches, groups);
  const same = (i: number) =>
    out[i]!.str === strOf(drawn[i]!) &&
    out[i]!.hasEOL === (drawn[i]!.hasEOL === true);
  // They keep their room: between two letters of a word it is no gap.
  const letters = calledSpaces(
    stretches.flatMap((s) => s.glyphs),
    spaces,
  );
  const unsaid = stretches.flatMap(({ glyphs }, s) =>
    names[s] === null
      ? glyphs
          .filter((g) => letters.has(g.glyph))
          .map((g) => ({
            box: g.glyph.box,
            base: baseOf(g.show, g.glyph),
            line: spaces.onLine(g),
          }))
      : [],
  );
  const changed =
    unsaid.length > 0 ||
    from.some((i, k) => i !== k) ||
    out.some((_, i) => !same(i) || guessed.items[i]!.length > 0);
  return changed
    ? {
        items: from.map((i) => (same(i) ? drawn[i]! : out[i]!)),
        from,
        drawn: lined,
        unsaid,
        clusters,
        guessed: { ...guessed, items: from.map((i) => guessed.items[i]!) },
        run,
        shaped,
      }
    : null;
}

/** Writes the Cyrillic schwas of a page, whose words may go over its items. */
function spellSchwas(items: { str: string; hasEOL?: unknown }[]): void {
  const line = ({ str, hasEOL }: (typeof items)[number]) =>
    hasEOL === true ? `${str}\n` : str;
  const text = cyrillicSchwas(items.map(line).join(""));
  let at = 0;
  for (const item of items) {
    const from = at;
    at += line(item).length;
    item.str = text.slice(from, from + item.str.length);
  }
}

/** A page that says nothing beside its letters, or that cannot be followed. */
function onlySchwas(drawn: readonly TextItemLike[]): NamedPage | null {
  const said = drawn.map((item) => ({ ...item, str: strOf(item) }));
  spellSchwas(said);
  const isSame = (i: number) => said[i]!.str === strOf(drawn[i]!);
  if (said.every((_, i) => isSame(i))) return null;
  const none = () => drawn.map((): number[] => []);
  const from = drawn.map((_, i) => i);
  return {
    items: drawn.map((item, i) => (isSame(i) ? item : said[i]!)),
    from,
    drawn: [...drawn],
    unsaid: [],
    clusters: [],
    guessed: { items: none(), drawn: none() },
    run: from,
    shaped: false,
  };
}

/** `x` from the origin of a glyph on the page, with the axes of its text: ems. */
const placeOf = ({ show: { fs, ctm }, glyph }: Glyph, x = 0) =>
  mul([fs, 0, 0, fs, x, 0], mul(glyph.tm, ctm));

/** How far `to` is after `from` on its line, and how far off it, in ems. */
function between(from: Mat, to: Mat) {
  const [a, b, c, d, e, f] = from;
  const along = Math.hypot(a, b);
  const [dx, dy] = [to[4] - e, to[5] - f];
  return {
    x: (dx * a + dy * b) / along ** 2,
    y: Math.abs(dx * b - dy * a) / along / Math.hypot(c, d),
  };
}

/**
 * pdf.js's items with their line ends where the lines end.
 *
 * pdf.js sees a new line by how far the pen has moved, and it does not look
 * before a letter with a mark in it. So a line that begins with one is seen too
 * late: "স্না" was put at the end of the line above, and "তকোত্তর" began the
 * next, as if they were two words. An item that goes on over the end of a line
 * gets a "\n" there; an end between two pieces that stand beside each other
 * goes back to where the line did change, and leaves a space, because pdf.js
 * drops the one that was there. `spacesOf` takes it out where the page has none:
 * until 2026-12-26 "শ্রী কুমার" at the start of a line became one word.
 */
function withLineEnds(
  drawn: readonly TextItemLike[],
  groups: readonly number[][],
  stretches: readonly Stretch[],
  spaces: DrawnSpaces,
): (TextItemLike & { str: string; hasEOL: boolean })[] {
  const out = drawn.map((item) => ({
    ...item,
    str: strOf(item),
    hasEOL: item.hasEOL === true,
  }));
  /**
   * Per item: where its first letter begins on the page and its last one ends.
   * pdf.js has a place only for the first, and that falls behind on a line of
   * marks.
   */
  const places = new Map<number, { first: Mat; end: Mat }>();
  /** The items that go on over a line's end. */
  const broken = new Set<number>();
  const missed = missedSpaces(stretches, spaces);
  /** The last character before the one that is looked at. */
  let last = "";
  groups.forEach((group, s) => {
    const own = group.map((i) => out[i]!.str).join("");
    const head = group.find((i) => out[i]!.str.trim() !== "");
    if (
      head !== undefined &&
      drawn[head]!.dir !== "rtl" &&
      !/^\s/u.test(own) &&
      missed.before(s, last)
    )
      out[head]!.str = ` ${out[head]!.str}`;

    const owner = stretches[s]!.glyphs.flatMap((g) =>
      lettersOf(g.glyph.unicode || "\0").map(() => g),
    );
    if (owner.length !== lettersOf(own).length) {
      last = [...own].at(-1) ?? last;
      return;
    }
    let seen = 0;
    for (const i of group) {
      let before: Glyph | undefined;
      let str = "";
      for (const ch of out[i]!.str) {
        const g = ch.trim() ? owner[seen] : undefined;
        seen += lettersOf(ch).length;
        if (g && drawn[i]!.dir !== "rtl") {
          if (before && between(placeOf(before), placeOf(g)).y >= 1) {
            str = `${str.trimEnd()}\n`;
            broken.add(i);
          } else if (
            g !== before &&
            seen > lettersOf(ch).length &&
            missed.inside(g, last)
          )
            str += " ";
        }
        if (g)
          places.set(i, {
            first: places.get(i)?.first ?? placeOf(g),
            end: placeOf(g, g.glyph.tx),
          });
        before = g ?? before;
        last = ch;
        str += ch;
      }
      out[i]!.str = str;
    }
  });

  const seen = out.flatMap(({ str, transform }, i) => {
    if (str.trim() === "" || !Array.isArray(transform)) return [];
    const at = transform.map(Number) as Mat;
    const { first, end } = places.get(i) ?? { first: at, end: at };
    return [{ i, first, end, shaped: SHAPED.test(str) }];
  });
  /** The first piece of the line that the last one looked at is in. */
  let first = 0;
  for (let k = 1; k < seen.length; k++) {
    const [before, after] = [seen[k - 1]!, seen[k]!];
    if (broken.has(before.i)) first = k - 1;
    const gap = between(before.end, after.first);
    const pieces = out.slice(before.i, after.i);
    const ends = pieces.some((item) => item.hasEOL);
    // A piece that is drawn again is before the last one, and so is the next
    // word of a line that goes to the left.
    const leftward = drawn[after.i]!.dir === "rtl";
    const side = leftward ? "end" : "start";
    if (!(gap.y < 0.5 && Math.abs(gap.x) < NEAR)) {
      first = k;
      // A line that is one such word: "কি" above "শ্রী" was "কিশ্রী".
      if (
        gap.y >= NEW_LINE &&
        !ends &&
        (before.shaped || after.shaped) &&
        textBetween(pieces, out[after.i]!.str, side) === ""
      )
        pieces[0]!.hasEOL = true;
      continue;
    }
    if (!ends && (leftward ? Math.abs(gap.x) : gap.x) < APART) continue;
    if (!before.shaped && (ends || !after.shaped)) continue;
    for (const item of pieces) item.hasEOL = false;
    const next = out[after.i]!;
    if (!/\s/u.test(textBetween(pieces, next.str, side)))
      next.str = side === "end" ? `${next.str} ` : ` ${next.str}`;
    if (!ends || first === 0 || broken.has(seen[first]!.i)) continue;
    const above = out.slice(seen[first - 1]!.i, seen[first]!.i);
    if (!above.some((item) => item.hasEOL)) above[0]!.hasEOL = true;
  }
  return out;
}

/**
 * Where two letters of the page have a space between them that pdf.js has not,
 * because it is drawn at another time than they are.
 */
function missedSpaces(stretches: readonly Stretch[], spaces: DrawnSpaces) {
  const letters: Glyph[] = [];
  const index = new Map<Glyph, number>();
  const start = stretches.map(({ glyphs }) => {
    const first = letters.length;
    for (const g of glyphs)
      if (!isCalledSpace(g)) index.set(g, letters.push(g) - 1);
    return first;
  });
  const isBefore = (g: Glyph, k: number, last: string) => {
    if (!spaces.indic || last.trim() === "") return false;
    const at = spaces.onLine(g);
    const ends = letters
      .slice(Math.max(0, k - NEAR), k)
      .map(spaces.onLine)
      .filter((p) => level(p, at))
      .map((p) => p.to);
    if (ends.length === 0) return false;
    const end = Math.max(...ends);
    return at.from - end >= GAP * at.em && spaces.between(end, at);
  };
  return {
    /** Before the first letter of stretch `s`. */
    before(s: number, last: string) {
      const k = start[s]!;
      const mine = letters.slice(
        k,
        Math.min(k + NEAR, start[s + 1] ?? Infinity),
      );
      if (mine.length === 0) return false;
      // A sign may be drawn before the letter that it stands after.
      const line = spaces.onLine(mine[0]!);
      const first = mine.reduce((a, b) => {
        const place = spaces.onLine(b);
        return level(place, line) && place.from < spaces.onLine(a).from ? b : a;
      });
      return isBefore(first, k, last);
    },
    /** Between two characters of one stretch, `ch` being `g`. */
    inside: (g: Glyph, last: string) => isBefore(g, index.get(g) ?? 0, last),
  };
}

/** What stands between the letters of the first piece and those of the next. */
function textBetween(
  [first, ...blank]: readonly (TextItemLike & { str: string })[],
  next: string,
  side: "start" | "end",
): string {
  const outer = (str: string, end: boolean) =>
    end
      ? str.slice(str.trimEnd().length)
      : str.slice(0, str.length - str.trimStart().length);
  return [
    outer(first!.str, first!.dir !== "rtl"),
    ...blank.map((item) => item.str),
    outer(next, side === "end"),
  ].join("");
}

/** The order the items are read in, and the runs: see `/ReversedChars` above. */
function readOrder(
  drawn: readonly TextItemLike[],
  stretches: readonly Stretch[],
  groups: readonly number[][],
): { order: number[]; run: number[] } {
  const order = drawn.map((_, i) => i);
  const run = drawn.map((_, i) => i);
  let level = 0;
  let start: { stretch: number; level: number } | null = null;
  stretches.forEach(({ mark, tag }, s) => {
    if (mark === "end") {
      if (start?.level === level) {
        const inside = groups.slice(start.stretch, s).flat();
        // The end of the line before stands first and stays there.
        // So does a space there: it is what parts this run from the one before.
        while (inside.length > 0 && strOf(drawn[inside[0]!]!).trim() === "")
          inside.shift();
        const leftward = (i: number) => drawn[i]!.dir === "rtl";
        // A comma by itself has no direction of its own. Beside one piece of
        // letters it stays where it is: that may be the bracket of "(Tel Aviv)".
        const several = inside.filter(leftward).length > 1;
        const pieces = inside.every((i) => {
          const str = strOf(drawn[i]!);
          if (str.trim() === "") return true;
          if (drawn[i]!.hasEOL === true) return false;
          return leftward(i) || (several && !/[\p{L}\p{N}]/u.test(str));
        });
        if (pieces) {
          const back = [...inside].reverse();
          inside.forEach((i, k) => {
            order[i] = back[k]!;
            run[i] = inside[0]!;
          });
        }
        start = null;
      }
      level--;
    } else if (mark) {
      level++;
      if (tag === "ReversedChars" && !start) start = { stretch: s, level };
    }
  });
  return { order, run };
}

/**
 * What a page may cost: a letter counts for four, an operator for one. The
 * densest of the 130 pages that this was tried on is far below it (13,000). A
 * small file can draw one form a thousand times, and all of its letters would
 * be held at once: past this the page keeps pdf.js's text.
 */
export const PAGE_BUDGET = 1_000_000;

/**
 * Loads everything {@link namedLettersReader} needs, so that a rejection of
 * `loadPdf` after it is about the file. The list is `loadPdf`'s own:
 * named-letters.test.ts holds the two together.
 */
export const loadNamedLettersParts = () =>
  Promise.all([
    loadPdfLib(),
    import("./xref-duplicates"),
    loadPageTree(),
    import("./security/document"),
  ]);

/**
 * Reads the named letters of a document's pages. The document is parsed the
 * first time a page needs it, once for all of them. A page that this cannot
 * follow keeps the text pdf.js gave (null).
 */
export function namedLettersReader(bytes: Uint8Array) {
  let doc: Promise<PDFDocument | null> | undefined;
  return async (
    pageNumber: number,
    drawn: readonly TextItemLike[],
    marked: readonly unknown[],
  ): Promise<NamedPage | null> => {
    const items = marked as readonly MarkedItem[];
    const lib = await loadPdfLib();
    doc ??= loadPdf(bytes).catch(() => null);
    const page = (await doc)?.getPages()[pageNumber - 1];
    let named: NamedPage | null = null;
    try {
      if (page)
        named = nameLetters(
          lib,
          analyzePage(lib, page, { left: PAGE_BUDGET }),
          drawn,
          items,
        );
    } catch {
      // A page that this cannot follow.
    }
    return named ?? onlySchwas(drawn);
  };
}
