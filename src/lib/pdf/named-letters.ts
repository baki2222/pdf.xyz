import type { PDFDict, PDFDocument, PDFObject } from "pdf-lib";
import { loadPdf } from "./engine";
import { loadPdfLib, type PdfLibModule } from "./pdf-lib";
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
import { SHAPED } from "./shaped-text";
import type { TextItemLike } from "./text";

/**
 * A page's text with the letters the FILE names.
 *
 * Chrome, Google Docs, Android and everything else that draws with Skia writes
 * Bengali or Hindi as shapes: a joined letter is one shape with no letter of
 * its own, and a vowel sign is stored where it is drawn, before its letter.
 * pdf.js gives U+0000 for the first and the drawn order for the second. What
 * the letters are stands beside them, in the /ActualText of the marked content
 * round each such cluster, and pdf.js (6.2.108) does not read it.
 *
 * pdf.js can say where in its text each marked content begins and ends. Our own
 * reading of the page knows what each one says. Only when the two lists of
 * marks agree one for one are they put together; if not, the page keeps the
 * text pdf.js gave. `./shaped-text` loads this module only for a
 * page with a U+0000 or a letter of a script that joins or reorders its
 * letters, so any other page costs nothing and does not change.
 *
 * What is changed, and nothing else:
 *
 *  - a cluster whose shapes gave a U+0000 or such a letter gets the text the
 *    file names. A Latin one whose shapes have names stays as it is drawn: a
 *    file can say something else than the page shows;
 *  - a space next to such a letter goes when the page has none there. pdf.js
 *    counts no width for a mark, so it sees a gap after "মূ" where the next
 *    letter follows at once;
 *  - a line end that pdf.js puts inside a word goes to the end of the line
 *    above;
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
}

export interface NamedCluster {
  /** Its items, by their place in pdf.js's list. */
  drawn: number[];
  /** Every shape of it, in the page's space. */
  box: Box;
  /** Its last shape has no width: its ink hangs over what follows. */
  hangs: boolean;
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
  says: string | null;
  glyphs: Glyph[];
}

const DRAWS = new Set(["Tj", "TJ", "'", '"']);

function decoded(lib: PdfLibModule, value: PDFObject | undefined) {
  if (!(value instanceof lib.PDFString || value instanceof lib.PDFHexString))
    return null;
  const bytes = value.asBytes();
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return new TextDecoder().decode(bytes);
  return value.decodeText();
}

/** The /ActualText of a BDC's property list, in place or named. */
function actualText(
  lib: PdfLibModule,
  list: PdfValue | undefined,
  resources: PDFDict | undefined,
): string | null {
  const { PDFDict, PDFHexString, PDFName } = lib;
  if (isName(list)) {
    const lists = resources?.lookup(PDFName.of("Properties"));
    const dict =
      lists instanceof PDFDict ? lists.lookup(PDFName.of(list.v)) : undefined;
    return dict instanceof PDFDict
      ? decoded(lib, dict.lookup(PDFName.of("ActualText")))
      : null;
  }
  if (!list || typeof list !== "object" || Array.isArray(list)) return null;
  const said = list.t === "dict" ? list.v.get("ActualText") : undefined;
  if (!isStr(said)) return null;
  let hex = "";
  for (const b of said.bytes) hex += b.toString(16).padStart(2, "0");
  return decoded(lib, PDFHexString.of(hex));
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

/**
 * A gap that is a space, in ems. pdf.js says 0.102, and Noto Sans Bengali kerns
 * "স্কুলে" 0.105 apart in the middle; its own space is 0.26 wide.
 */
const GAP = 0.15;
/** Of the space that a page draws: less than this is no space there. */
const NEARLY = 0.9;
/** How far back the end of a word is looked for: marks hang over letters. */
const NEAR = 8;

/**
 * What is a space on this page, in ems: where spaces are drawn, as Chrome does,
 * something nearly as wide as they are. The end of "ক্ত" hangs 0.21 over what
 * follows, and that is no space in "ডাক্তার".
 */
function gapOf(all: readonly Glyph[]): number {
  const spaces = all.flatMap(({ show, glyph }) => {
    const wide = glyph.unicode === " " ? Math.abs(glyph.tx) : 0;
    const em = Math.abs(show.fs * show.th);
    return wide > 0 && em > 0 ? [wide / em] : [];
  });
  return spaces.length > 0 ? Math.max(GAP, Math.min(...spaces) * NEARLY) : GAP;
}

/**
 * Is there a space on the page before the glyphs [at, to): one that is drawn,
 * or a gap by the font's own widths? Also yes when it cannot be told.
 */
function spaceBefore(
  all: readonly Glyph[],
  at: number,
  to: number,
  gap: number,
): boolean {
  const word: Glyph[] = [];
  for (let i = at - 1; i >= 0 && word.length < NEAR; i--) {
    if (isSpaceGlyph(all[i]!)) break;
    word.push(all[i]!);
  }
  const next = all.slice(at, to).filter((g) => !isSpaceGlyph(g));
  if (word.length === 0 || next.length === 0) return true;
  const { show, glyph } = next[0]!;
  const [a, b, c, d, e, f] = mul(glyph.tm, show.ctm);
  const along = Math.hypot(a, b);
  const em = along * Math.abs(show.fs * show.th);
  const tall = Math.hypot(c, d) * Math.abs(show.fs);
  if (!(em > 0 && tall > 0)) return true;
  /** Along the line from where `next` starts and off it, in ems. */
  const place = (g: Glyph, x: number) => {
    const p = apply(mul(g.glyph.tm, g.show.ctm), x, 0);
    const [dx, dy] = [p.x - e, p.y - f];
    return {
      x: (dx * a + dy * b) / along / em,
      y: Math.abs(dx * b - dy * a) / along / tall,
    };
  };
  const ends = word.map((g) => place(g, g.glyph.tx)).filter((p) => p.y < 1);
  if (ends.length === 0) return true;
  const start = Math.min(...next.map((g) => place(g, 0).x));
  return start - Math.max(...ends.map((p) => p.x)) >= gap;
}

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

/** The strings of a piece without the spaces that the page does not have. */
function withoutFalseSpaces(piece: Piece): string[] {
  const { strings, turned, all, start, cluster } = piece;
  /** Per letter: the glyph that is named by it. */
  const owner = all
    .slice(start)
    .flatMap((g, i) => lettersOf(g.glyph.unicode || "\0").map(() => start + i));
  const known = owner.length === lettersOf(strings.join("")).length;
  const inOrder = (str: string, n: number) =>
    turned[n] ? [...str].reverse() : [...str];
  const chars = strings.flatMap((str, n) =>
    inOrder(str, n).map((ch) => ({ ch, n, next: "" })),
  );
  let next = "";
  for (const char of [...chars].reverse()) {
    char.next = next;
    if (char.ch.trim()) next = char.ch;
  }
  const kept = strings.map(() => "");
  let seen = 0;
  let prev = piece.last;
  for (const { ch, n, next: after } of chars) {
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
      if (at !== undefined && !spaceBefore(all, at, to, piece.gap)) continue;
    }
    kept[n] += ch;
  }
  return kept.map((str, n) => inOrder(str, n).join(""));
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
  // A name that is no letter either is no name.
  return text.trim() === "" || /[\p{Cc}\ufffd]/u.test(text) ? null : text;
}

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
  const gap = gapOf(stretches.flatMap((s) => s.glyphs));
  const clusters: NamedCluster[] = [];
  const all: Glyph[] = [];
  let last = "";
  stretches.forEach(({ says, glyphs }, s) => {
    const start = all.length;
    for (const g of glyphs) all.push(g);
    const group = groups[s]!;
    const visible = group.filter((i) => out[i]!.str.trim() !== "");
    // A mark round one cluster and nothing else: the next mark ends it.
    const text = stretches[s + 1]?.mark === "end" ? usable(says) : null;
    const named =
      text !== null &&
      glyphs.length > 0 &&
      visible.some((i) => SHAPED.test(out[i]!.str)) &&
      // One text cannot be given to two lines.
      visible.slice(0, -1).every((i) => !out[i]!.hasEOL) &&
      !visible.some((i) => out[i]!.str.includes("\n"));
    const kept = withoutFalseSpaces({
      strings: group.map((i) => out[i]!.str),
      turned: group.map((i) => drawn[i]!.dir === "rtl"),
      all,
      start,
      cluster: named,
      last,
      gap,
    });
    group.forEach((i, k) => (out[i]!.str = kept[k]!));
    if (named) {
      const space = /^\s/u.test(out[visible[0]!]!.str) ? " " : "";
      // The widest piece stands for all: a mark may be drawn off the line.
      const carrier = visible.reduce((a, b) =>
        Number(drawn[b]!.width) > Number(drawn[a]!.width) ? b : a,
      );
      for (const i of visible) out[i]!.str = "";
      Object.assign(out[carrier]!, placeOver(drawn[carrier]!, glyphs), {
        str: space + text.trim(),
      });
      const inked = glyphs.filter((g) => !isSpaceGlyph(g));
      clusters.push({
        drawn: visible,
        box: boxOver(inked),
        hangs: inked[inked.length - 1]?.glyph.tx === 0,
      });
    }
    for (const i of group) last = [...out[i]!.str.trimEnd()].pop() ?? last;
  });

  const from = readOrder(out, stretches, groups);
  const same = (i: number) =>
    out[i]!.str === strOf(drawn[i]!) &&
    out[i]!.hasEOL === (drawn[i]!.hasEOL === true);
  const changed = from.some((i, k) => i !== k) || out.some((_, i) => !same(i));
  return changed
    ? {
        items: from.map((i) => (same(i) ? drawn[i]! : out[i]!)),
        from,
        drawn: lined,
        clusters,
      }
    : null;
}

/** The origin of a glyph on the page, with the axes of its text. */
const placeOf = ({ show, glyph }: Glyph) => mul(glyph.tm, show.ctm);

/** How far `to` is from `from`, along its line and off it, over `size`. */
function between(from: Mat, to: Mat, size: number) {
  const [a, b, c, d, e, f] = from;
  const along = Math.hypot(a, b);
  const [dx, dy] = [to[4] - e, to[5] - f];
  return {
    x: Math.abs(dx * a + dy * b) / along ** 2 / size,
    y: Math.abs(dx * b - dy * a) / along / Math.hypot(c, d) / size,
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
 * goes back to where the line did change.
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
  /** Per item that goes on over a line's end: where its last line is. */
  const goesOn = new Map<number, Mat>();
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
        if (g && before && drawn[i]!.dir !== "rtl") {
          const place = placeOf(g);
          if (between(placeOf(before), place, before.show.fs).y >= 1) {
            str = `${str.trimEnd()}\n`;
            goesOn.set(i, place);
          }
        }
        before = g ?? before;
        str += ch;
      }
      out[i]!.str = str;
    }
  });

  const seen = out.flatMap(({ str, transform }, i) => {
    if (str.trim() === "" || !Array.isArray(transform)) return [];
    const at = transform.map(Number) as Mat;
    const last = goesOn.get(i);
    // On its last line, in the axes of the item: those have the size in them.
    const end = last && ([...at.slice(0, 4), last[4], last[5]] as Mat);
    return [{ i, at, end: end ?? at, broken: !!end, shaped: SHAPED.test(str) }];
  });
  const isBeside = (k: number) => {
    const gap = between(seen[k - 1]!.end, seen[k]!.at, 1);
    return gap.y < 0.5 && gap.x < NEAR;
  };
  for (let k = 1; k < seen.length; k++) {
    const pieces = out.slice(seen[k - 1]!.i, seen[k]!.i);
    if (!seen[k - 1]!.shaped || !pieces.some((item) => item.hasEOL)) continue;
    if (!isBeside(k)) continue;
    for (const item of pieces) item.hasEOL = false;
    let first = k - 1;
    while (first > 0 && !seen[first]!.broken && isBeside(first)) first--;
    if (first === 0 || seen[first]!.broken) continue;
    const above = out.slice(seen[first - 1]!.i, seen[first]!.i);
    if (!above.some((item) => item.hasEOL)) above[0]!.hasEOL = true;
  }
  return out;
}

/** The order the items are read in: see `/ReversedChars` above. */
function readOrder(
  drawn: readonly TextItemLike[],
  stretches: readonly Stretch[],
  groups: readonly number[][],
): number[] {
  const order = drawn.map((_, i) => i);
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
        const pieces = inside.every(
          (i) =>
            strOf(drawn[i]!).trim() === "" ||
            (drawn[i]!.dir === "rtl" && drawn[i]!.hasEOL !== true),
        );
        if (pieces) {
          const back = [...inside].reverse();
          inside.forEach((i, k) => (order[i] = back[k]!));
        }
        start = null;
      }
      level--;
    } else if (mark) {
      level++;
      if (tag === "ReversedChars" && !start) start = { stretch: s, level };
    }
  });
  return order;
}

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
      return nameLetters(lib, analyzePage(lib, page), drawn, items);
    } catch {
      return null;
    }
  };
}
