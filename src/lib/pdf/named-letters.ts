import type { PDFDict, PDFDocument, PDFObject } from "pdf-lib";
import { loadPdf } from "./engine";
import { loadPdfLib, type PdfLibModule } from "./pdf-lib";
import { nameOf } from "./pdf-names";
import {
  isName,
  isStr,
  type ContentOp,
  type PdfValue,
} from "./editor/content-stream";
import {
  analyzePage,
  apply,
  mul,
  type Box,
  type Mat,
  type ShownGlyph,
  type StreamAnalysis,
  type TextShow,
} from "./editor/page-content";
import { PRIVATE, SHAPED } from "./shaped-text";
import type { TextItemLike } from "./text";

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
  /** Per item: which of pdf.js's items it is. */
  from: number[];
  /** pdf.js's own items, with their line ends where the lines end. */
  drawn: TextItemLike[];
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
}

export interface NamedCluster {
  /** Its items, by their place in pdf.js's list. */
  drawn: number[];
  /** Every shape of it, in the page's space. */
  box: Box;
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

interface Glyph {
  show: TextShow;
  glyph: ShownGlyph;
}

/** One mark of our own reading, and the glyphs from it to the next one. */
interface Stretch {
  /** Empty for the glyphs before the first mark. */
  mark: "" | "begin" | "beginProps" | "end";
  tag: string | null;
  /** The text it is said to have, for this many glyphs. */
  says: ((glyphs: number) => string | null) | null;
  glyphs: Glyph[];
}

const DRAWS = new Set(["Tj", "TJ", "'", '"']);

/**
 * No shape stands for more letters than this: the longest are whole phrases in
 * Arabic, of 18. A longer name is not read at all, so one long text that many
 * marks share costs nothing.
 */
const MOST_LETTERS = 32;

function decoded(
  lib: PdfLibModule,
  value: PDFObject | undefined,
  most: number,
): string | null {
  if (!(value instanceof lib.PDFString || value instanceof lib.PDFHexString))
    return null;
  // A letter is written with at most two code units of two bytes, and a byte
  // with at most four characters ("\012").
  if (value.asString().length > (most + 1) * 16) return null;
  const bytes = value.asBytes();
  const text =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      ? new TextDecoder().decode(bytes)
      : value.decodeText();
  return [...text].length > most ? null : text;
}

/** The /ActualText of a BDC's property list, in place or named. */
function actualText(
  lib: PdfLibModule,
  list: PdfValue | undefined,
  resources: PDFDict | undefined,
): Stretch["says"] {
  const { PDFDict, PDFHexString, PDFName } = lib;
  if (isName(list)) {
    const lists = resources?.lookup(PDFName.of("Properties"));
    const dict =
      lists instanceof PDFDict ? lists.lookup(nameOf(lib, list.v)) : undefined;
    if (!(dict instanceof PDFDict)) return null;
    const said = dict.lookup(PDFName.of("ActualText"));
    return (glyphs) => decoded(lib, said, glyphs * MOST_LETTERS);
  }
  if (!list || typeof list !== "object" || Array.isArray(list)) return null;
  const said = list.t === "dict" ? list.v.get("ActualText") : undefined;
  if (!isStr(said)) return null;
  return (glyphs) => {
    let hex = "";
    for (const b of said.bytes) hex += b.toString(16).padStart(2, "0");
    return decoded(lib, PDFHexString.of(hex), glyphs * MOST_LETTERS);
  };
}

/** The page's marks and glyphs in the order they are drawn, forms included. */
function stretchesOf(lib: PdfLibModule, page: StreamAnalysis): Stretch[] {
  const out: Stretch[] = [{ mark: "", tag: null, says: null, glyphs: [] }];
  // As pdf.js counts: over the page and its forms together.
  let level = 0;
  const walk = (stream: StreamAnalysis) => {
    const shows = new Map(stream.shows.map((s) => [s.opIndex, s]));
    const forms = new Map(stream.forms.map((f) => [f.opIndex, f]));
    stream.ops.forEach(({ op, args }: ContentOp, i) => {
      if (op === "BMC" || op === "BDC") {
        const props = op === "BDC";
        // With an operand missing pdf.js skips the operator.
        if (args.length < (props ? 2 : 1)) return;
        level++;
        const [tag, list] = args.slice(props ? -2 : -1);
        out.push({
          mark: props ? "beginProps" : "begin",
          tag: isName(tag) ? tag.v : null,
          says: props ? actualText(lib, list, stream.resources) : null,
          glyphs: [],
        });
      } else if (op === "EMC") {
        if (level === 0) return;
        level--;
        out.push({ mark: "end", tag: null, says: null, glyphs: [] });
      } else if (DRAWS.has(op)) {
        const show = shows.get(i);
        for (const glyph of show?.glyphs ?? [])
          out[out.length - 1]!.glyphs.push({ show: show!, glyph });
      } else if (op === "Do") {
        const form = forms.get(i)?.analysis;
        if (form) walk(form);
      }
    });
  };
  walk(page);
  return out;
}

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

const isSpaceGlyph = ({ glyph }: Glyph) => /^\s/u.test(glyph.unicode);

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
): "drawn" | "gap" | "nothing" | "unknown" {
  let space = at;
  while (space > 0 && isSpaceGlyph(all[space - 1]!)) space--;
  const word: Glyph[] = [];
  for (let i = at - 1; i >= 0 && word.length < NEAR; i--) {
    if (isSpaceGlyph(all[i]!)) break;
    word.push(all[i]!);
  }
  const next = all.slice(at, to).filter((g) => !isSpaceGlyph(g));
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
  const start = Math.min(...next.map((g) => place(g, 0).x));
  if (space < at) {
    // Chrome draws the sign that keeps two letters apart (U+200C) as a space
    // that the next letter stands on.
    const from = place(all[space]!, 0);
    return Math.abs(start - from.x) < ON_IT && from.y < ON_IT
      ? "nothing"
      : "drawn";
  }
  const ends = word.map((g) => place(g, g.glyph.tx)).filter((p) => p.y < 1);
  if (ends.length === 0) return "unknown";
  return start - Math.max(...ends.map((p) => p.x)) >= gap ? "gap" : "nothing";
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
  const { strings, turned, all, start, cluster, gap } = piece;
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
        while (at < all.length && isSpaceGlyph(all[at]!)) at++;
        to = cluster ? all.length : at + 1;
      }
      char.is = at === undefined ? "unknown" : spaceBefore(all, at, to, gap);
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

function boxOver(glyphs: readonly Glyph[]): Box {
  const boxes = glyphs.map((g) => g.glyph.box);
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
  const inked = glyphs.filter((g) => !isSpaceGlyph(g));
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

/** What a span may say in place of its shapes, or null when that is nothing. */
function usable(says: string | null): string | null {
  const text = (says ?? "").replace(/\s+/gu, " ");
  // A name without a letter in it is no name: the shapes stay as unread.
  return /[\p{L}\p{M}\p{N}]/u.test(text) && !/[\p{Cc}\ufffd]/u.test(text)
    ? text
    : null;
}

/** Shapes that read as plain Latin are not spoken for. */
const PLAIN = /^[ -~]*$/;

/** Is `text` what these shapes are, going by what they read as themselves? */
const speaksFor = (text: string, drawn: string) =>
  !PLAIN.test(drawn) &&
  (SHAPED.test(drawn) || PRIVATE.test(drawn) || SHAPED.test(text));

/** A letter of a script that runs to the left. */
const LEFTWARD = /[\p{Script=Hebrew}\p{Script=Arabic}]/u;

const strOf = (item: TextItemLike) =>
  typeof item.str === "string" ? item.str : "";

/** `drawn` with the letters the file names, or null when nothing changes. */
function nameLetters(
  lib: PdfLibModule,
  analysis: StreamAnalysis,
  drawn: readonly TextItemLike[],
  marked: readonly MarkedItem[],
): NamedPage | null {
  const stretches = stretchesOf(lib, analysis);
  const groups = itemsByStretch(marked, drawn, stretches);
  if (!groups) return null;

  const lined = withLineEnds(drawn, groups, stretches);
  const out = lined.map((item) => ({ ...item }));
  /** Per stretch: its text by name, when it is a cluster that has one. */
  const names = stretches.map(({ says, glyphs }, s) => {
    // A mark round one cluster and nothing else: the next mark ends it.
    if (!says || glyphs.length === 0 || stretches[s + 1]?.mark !== "end")
      return null;
    const visible = groups[s]!.filter((i) => lined[i]!.str.trim() !== "");
    // One text cannot be given to two lines.
    if (visible.slice(0, -1).some((i) => lined[i]!.hasEOL)) return null;
    const shapes = visible.map((i) => lined[i]!.str).join("");
    if (PLAIN.test(shapes) || shapes.includes("\n")) return null;
    const text = usable(says(glyphs.length));
    return text !== null && speaksFor(text, shapes) ? text : null;
  });
  const gap = names.some((name) => name !== null)
    ? namedGap(stretches.flatMap((s) => s.glyphs))
    : GAP;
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
    const spaces = spacesOf({
      strings: group.map((i) => out[i]!.str),
      turned: group.map((i) => drawn[i]!.dir === "rtl"),
      all,
      start,
      cluster: text !== null,
      last,
      gap,
    });
    group.forEach((i, k) => {
      out[i]!.str = spaces.kept[k]!.str;
      guessed.items[i] = spaces.kept[k]!.guessed;
      guessed.drawn[i] = spaces.all[k]!.guessed;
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
      const inked = glyphs.filter((g) => !isSpaceGlyph(g));
      clusters.push({
        drawn: visible,
        box: boxOver(inked),
        hangs: inked[inked.length - 1]?.glyph.tx === 0,
        ...(/\s/u.test(word) ? { wide: true as const } : {}),
      });
    }
    for (const i of group) last = [...out[i]!.str.trimEnd()].pop() ?? last;
  });

  const { order: from, run } = readOrder(out, stretches, groups);
  const same = (i: number) =>
    out[i]!.str === strOf(drawn[i]!) &&
    out[i]!.hasEOL === (drawn[i]!.hasEOL === true);
  const changed =
    from.some((i, k) => i !== k) ||
    out.some((_, i) => !same(i) || guessed.items[i]!.length > 0);
  return changed
    ? {
        items: from.map((i) => (same(i) ? drawn[i]! : out[i]!)),
        from,
        drawn: lined,
        clusters,
        guessed: { ...guessed, items: from.map((i) => guessed.items[i]!) },
        run,
      }
    : null;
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
  groups.forEach((group, s) => {
    const owner = stretches[s]!.glyphs.flatMap((g) =>
      lettersOf(g.glyph.unicode || "\0").map(() => g),
    );
    const whole = group.map((i) => out[i]!.str).join("");
    if (owner.length !== lettersOf(whole).length) return;
    let seen = 0;
    for (const i of group) {
      let before: Glyph | undefined;
      let str = "";
      for (const ch of out[i]!.str) {
        const g = ch.trim() ? owner[seen] : undefined;
        seen += lettersOf(ch).length;
        if (g && before && drawn[i]!.dir !== "rtl")
          if (between(placeOf(before), placeOf(g)).y >= 1) {
            str = `${str.trimEnd()}\n`;
            broken.add(i);
          }
        if (g)
          places.set(i, {
            first: places.get(i)?.first ?? placeOf(g),
            end: placeOf(g, g.glyph.tx),
          });
        before = g ?? before;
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
    import("./page-tree"),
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
    if (!page) return null;
    try {
      return nameLetters(
        lib,
        analyzePage(lib, page, { left: PAGE_BUDGET }),
        drawn,
        items,
      );
    } catch {
      return null;
    }
  };
}
