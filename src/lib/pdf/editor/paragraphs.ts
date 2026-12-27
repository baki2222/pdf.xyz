import type { PDFPage } from "pdf-lib";
import type { PdfLibModule } from "../pdf-lib";
import { observedCodes, writableCodes } from "./content-edit";
import { UNNAMED } from "../misread";
import { oneSpelling } from "../alike-letters";
import { cyrillicSchwas, sameDrawing } from "../same-drawing";
import { contentToViewer, type ExportFrame } from "./geometry";
import {
  allGlyphs,
  analyzePage,
  boxesOverlap,
  boxOf,
  glyphsByRun,
  isVisibleShow,
  mul,
  type Box,
  type GlyphRef,
  type RunGeometry,
  type StreamAnalysis,
} from "./page-content";
import { byPlace, paintedBoxes, unreadBoxes } from "./painted";
import {
  breaksAsDrawn,
  firstPiece,
  ownWidth,
  type ParagraphLayout,
  type ParagraphLine,
  type ParagraphText,
  type TextWidth,
} from "./paragraph-layout";
import type { Rect, RetypedParagraph, TextEditObject } from "./model";
import { substituteFor, type FontInfo } from "./pdf-fonts";
import type { RunStyle } from "./runs";

/**
 * Which lines of a page are ONE paragraph that can be retyped as a paragraph.
 *
 * A PDF has no paragraphs: it has letters at places. So this is a guess, and a
 * wrong one is worse than none: two items of a list run together, or a bold
 * word that comes back plain. Every rule below must hold, and what fails one
 * stays what it is today, text that is edited a line at a time:
 *
 *  - every line starts at one left edge, all lines are the same distance
 *    apart, and nothing continues the paragraph above or below them;
 *  - one font, size and colour, drawn plainly, in a script that is written
 *    from the left with a space between words;
 *  - no link, underline, highlight or picture touches it, and no other words
 *    stand among its lines or right beside them;
 *  - it reads as running text, not as items, an address or a poem, and where
 *    a full line ends a sentence, the page parts its paragraphs by a space, so
 *    that the next line is no new one;
 *  - no line ends in a hyphen that may be the program's own;
 *  - the spaces are as wide as the font makes them: stretched ones are
 *    justified text;
 *  - its own words, laid out again, break where the page breaks them
 *    (`paragraph-layout.ts`).
 *
 * The rules on what reads as running text are those of the PowerPoint export
 * (`workers/pdf-office-export/deck-paragraphs.ts`), copied: that module works
 * on another reading of the page and does not belong in the browser.
 *
 * {@link findParagraphs} looks for them among all the runs of a page, for the
 * editor. {@link readParagraph} reads one whose runs are known, for the export:
 * the file may not be the one the editor saw.
 */

/** A run of the page as pdf.js names it. */
export interface NamedRun extends RunGeometry {
  str: string;
}

export interface Paragraph<
  R extends NamedRun = NamedRun,
> extends ParagraphText {
  /** The runs of each line, in the order of `lines`. */
  runs: R[][];
  /** The glyphs of each line, with the blanks that close it. */
  glyphs: GlyphRef[][];
  /** Its first letter: new lines are set as this one is. */
  lead: GlyphRef;
  font: FontInfo;
  codes: ReadonlyMap<string, number>;
  /** Where the first baseline begins, in the page's user space. */
  origin: { x: number; y: number };
  /** Along the baseline, a vector of length one. */
  along: { x: number; y: number };
  /** Font size as displayed, points. */
  size: number;
  /** Points on the page for one unit of text space, along the baseline. */
  scale: number;
  style: Pick<RunStyle, "color" | "font" | "bold" | "italic" | "fontName">;
}

/** Why lines are not offered as a paragraph. */
export type NotOffered =
  | "one line"
  | "not from one left edge"
  | "goes on above or below"
  | "mixed styles"
  | "a list"
  | "a link"
  | "a drawing on it"
  | "other text beside it"
  | "justified"
  | "not running text"
  | "turned"
  | "script"
  | "hidden or special text"
  | "letters it cannot write"
  | "breaks elsewhere"
  | "too narrow"
  | "hyphenated"
  | "may be two"
  | "an object over it";

export interface FoundParagraphs<R extends NamedRun> {
  paragraphs: Paragraph<R>[];
  refused: { runs: R[]; reason: NotOffered }[];
}

/** A page read once, for every question about its paragraphs. */
export interface PageReading {
  byRun: (run: RunGeometry) => GlyphRef[];
  /** The glyphs that may have their middle in a box. */
  glyphsNear: (box: Box) => GlyphRef[];
  observed: ReturnType<typeof observedCodes>;
  /** The drawings and pictures that may touch a box. */
  paintedNear: (box: Box) => Box[];
  /** What is drawn there was not read. */
  unread: Box[];
  /**
   * Was it written by Edit text, into a page it had already saved: with its
   * paragraph, or as a line by itself?
   */
  retyped: (g: GlyphRef) => "paragraph" | "line" | null;
  annotations: { box: Box; link: boolean }[];
}

/** Baselines of one line differ by at most this many ems. */
const SAME_LINE_EM = 0.2;
/** Two pieces of one line stand at most this far apart. */
const PIECE_GAP_EM = 1;
/** A gap wider than this with no space in it is one. */
const SPACE_GAP_EM = 0.15;
/** Off the first line's left edge by more than this: not left-aligned. */
const LEFT_EDGE_EM = 0.06;
/**
 * Line distances of one paragraph differ by at most this: Chrome puts every
 * line on a whole pixel, 0.75 points, so 15.75 and 16.5 stand in one.
 */
const leadingSlack = (size: number) => Math.max(0.04 * size, 0.8);
const MIN_LEADING_EM = 0.9;
/** Word's double spacing is 2.3 ems in Arial and 2.7 in some faces. */
const MAX_LEADING_EM = 2.75;
/** Lines this far apart may as well be paragraphs of one line each. */
const WIDE_LEADING_EM = 2.2;
/** A column narrower than this is a label or a table cell. */
const MIN_COLUMN_EM = 10;
/** Lines this long are running text; those of a poem or a menu are not. */
const LONG_LINE_EM = 25;
/** Other words this near a line's end belong to the same printed line. */
const BESIDE_EM = 1.6;
/** Spaces of two lines differ by more than this: justified. */
const JUSTIFIED_EM = 0.06;
/** And by more than this in lines that all end at one right edge. */
const FLUSH_JUSTIFIED_EM = 0.015;
/** Letter widths may exceed the drawn width by this much. */
const MAX_TIGHTEN = 0.01;

/** From the baseline to the top and the bottom of a letter. */
const ASCENT_EM = 0.92;
const DESCENT_EM = 0.22;

const WRAPS_AT_SPACES =
  /^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{M}\P{L}]*$/u;
const LIST_MARK =
  /^(?:[^\p{L}\p{N}\s"'“‘«„(¿¡$€£[&]|\(?(?:\p{N}{1,3}|\p{L}|[ivxlc]{1,5})[.)](?:\s|$))/iu;
const GOES_ON = /^\P{L}*\p{Ll}/u;
const STARTS = /^[^\p{L}\p{N}]*\p{Lu}/u;
const SENTENCE_ENDS = /[.!?:…]["'”’»)\]]*$/;
const STOPS = /[.!?:;…]["'”’»)\]]*$/;
/** "... the trip. It ...": three small letters, so that "Mr. Smith" is none. */
const SENTENCE_INSIDE = /\p{Ll}{3}[.!?]["'”’»)\]]*\s+["'“‘«(]*\p{Lu}/u;
/** Three or more lines that each end like this are items. */
const ITEM_ENDS = /[,;]$/;
/** The dots or line between two columns of a table of contents or a form. */
const LEADERS = /[._]{4,}|(?:\. ){4,}/;
/** A hyphen or dash the next line's word follows with no space. */
const JOINS_TIGHT = /[\p{L}\p{N}][-\u2010\u2013\u2014]$/u;
/**
 * A hyphen that the program may have put there to break a word: Word writes
 * "wait-ing" as it writes "long-standing". No program breaks after one letter.
 */
const CUT_BEFORE = /(\p{Ll}\p{Ll}|\p{Lu}\p{Lu}|\p{Lu}\p{Ll})[-\u2010]$/u;
/** "short- and long-term": this hyphen does not join two halves of a word. */
const NOT_JOINED = /^(?:and|or|to|nor|und|oder|bis|et|ou|y|o|e|en|of|och|og) /i;
/** An address cut across lines: a space, or none, would change it. */
const CUT = /\/\/|www\.|@|\S[\u2012/]$/i;
const BLANK = /^\s*$/;

export function readPage(
  lib: PdfLibModule,
  page: PDFPage,
  analysis: StreamAnalysis = analyzePage(lib, page),
): PageReading {
  const glyphs = [...allGlyphs(analysis)];
  return {
    byRun: glyphsByRun(
      glyphs,
      (g) => shown(g).seen,
      (g) => shown(g).unicode,
    ),
    glyphsNear: byPlace(glyphs, (g) => {
      const { cx, cy } = shown(g);
      return { x0: cx, y0: cy, x1: cx, y1: cy };
    }),
    observed: observedCodes(glyphs),
    paintedNear: byPlace(paintedBoxes(analysis), (box) => box),
    unread: unreadBoxes(lib, page, analysis),
    retyped: retypedText(analysis),
    annotations: annotationBoxes(lib, page),
  };
}

/** How the export begins a paragraph that was retyped, and a line. */
const RETYPED = /^BT Tf Tz (Tc )?Tw Ts Tr /;

/**
 * The text that Edit text wrote, known by the operators it begins with. It
 * stands at the end of the page's content, wherever on the page it is.
 */
function retypedText({ ops, shows }: StreamAnalysis): PageReading["retyped"] {
  const ours = new Map<GlyphRef["show"], "paragraph" | "line">();
  let at = 0;
  let edit: RegExpExecArray | null = null;
  for (const show of shows) {
    for (; at < show.opIndex; at++)
      if (ops[at]!.op === "BT")
        edit = RETYPED.exec(
          ops
            .slice(at, at + 8)
            .map(({ op }) => `${op} `)
            .join(""),
        );
    if (edit) ours.set(show, edit[1] ? "line" : "paragraph");
  }
  return (g) => ours.get(g.show) ?? null;
}

function annotationBoxes(lib: PdfLibModule, page: PDFPage) {
  const { PDFArray, PDFDict, PDFName, PDFNumber } = lib;
  const ctx = page.doc.context;
  const list = ctx.lookup(page.node.get(PDFName.of("Annots")));
  if (!(list instanceof PDFArray)) return [];
  return list.asArray().flatMap((item) => {
    const a = ctx.lookup(item);
    if (!(a instanceof PDFDict)) return [];
    const rect = ctx.lookup(a.get(PDFName.of("Rect")));
    if (!(rect instanceof PDFArray) || rect.size() !== 4) return [];
    const type = ctx.lookup(a.get(PDFName.of("Subtype")));
    // A note's icon and its window lie over a page without marking its words.
    if (type === PDFName.of("Popup") || type === PDFName.of("Text")) return [];
    const [x0, y0, x1, y1] = rect.asArray().map((v) => {
      const n = ctx.lookup(v);
      return n instanceof PDFNumber ? n.asNumber() : 0;
    });
    return [
      {
        box: boxOf([
          { x: x0!, y: y0! },
          { x: x1!, y: y1! },
        ]),
        link: type === PDFName.of("Link"),
      },
    ];
  });
}

/* ------------------------------ lines ------------------------------ */

const shown = (g: GlyphRef) => g.show.glyphs[g.index]!;

/** A letter in its line's own frame, in points of the page. */
interface Placed {
  g: GlyphRef;
  text: string;
  /** Where it begins and ends, along the baseline. */
  from: number;
  to: number;
}

interface Line<R extends NamedRun> {
  runs: R[];
  along: { x: number; y: number };
  letters: Placed[];
  text: string;
  left: number;
  right: number;
  /** Across the baseline, upwards. */
  base: number;
  size: number;
  /** The looks its letters have, the most common first. */
  looks: string[];
  problem: NotOffered | null;
}

/** Ligature letters of old encodings are written as the letters they join. */
const plain = (text: string) =>
  /[\ufb00-\ufb06]/.test(text) ? text.normalize("NFKC") : text;

const fontIds = new WeakMap<FontInfo, number>();
let fontCount = 0;
function look({ show, form }: GlyphRef, size: number): string {
  let id = show.font ? fontIds.get(show.font) : 0;
  if (id === undefined) fontIds.set(show.font!, (id = ++fontCount));
  return [
    id,
    size.toFixed(1),
    show.fill.hex ?? show.fill.ops,
    show.alpha?.toFixed(3),
    show.th.toFixed(3),
    show.ts.toFixed(2),
    show.tr,
    form?.opIndex ?? "",
  ].join("|");
}

function lineOf<R extends NamedRun>(page: PageReading, run: R): Line<R> | null {
  const glyphs = page.byRun(run);
  const first = glyphs[0];
  if (!first) return null;
  const { show } = first;
  const m = mul(shown(first).tm, show.ctm);
  const long = Math.hypot(m[0], m[1]) || 1;
  const along = { x: m[0] / long, y: m[1] / long };
  // How far a letter's up is up, as the baseline has it.
  const up = -m[2] * along.y + m[3] * along.x;
  const size = Math.abs(show.fs * up);
  let problem: NotOffered | null = null;
  if (
    glyphs.some(
      ({ show: { tr, font, alpha } }) => tr !== 0 || !font?.ref || !alpha,
    )
  )
    problem = "hidden or special text";
  else if (show.fs * up <= 0 || show.th * show.fs <= 0) problem = "turned";
  else if (Math.min(Math.abs(along.x), Math.abs(along.y)) > 0.001)
    problem = "turned";
  else if (glyphs.some((g) => g.show.font!.vertical)) problem = "script";
  const letters = glyphs.map((g): Placed => {
    const { tm, code, unicode } = shown(g);
    const { ctm, fs, th, font } = g.show;
    const at = mul(tm, ctm);
    const from = at[4] * along.x + at[5] * along.y;
    const wide = (font?.width(code) ?? 0) * fs * th * Math.hypot(at[0], at[1]);
    return { g, text: plain(unicode), from, to: from + wide };
  });
  const counts = new Map<string, number>();
  for (const { g, text } of letters)
    if (!BLANK.test(text)) {
      const l = look(g, size);
      counts.set(l, (counts.get(l) ?? 0) + 1);
    }
  const inked = letters.filter((l) => !BLANK.test(l.text));
  if (inked.length === 0) return null;
  return {
    runs: [run],
    along,
    letters,
    text: "",
    left: Math.min(...inked.map((l) => l.from)),
    right: Math.max(...inked.map((l) => l.to)),
    base: -m[4] * along.y + m[5] * along.x,
    size,
    looks: [...counts].sort((a, b) => b[1] - a[1]).map(([l]) => l),
    problem,
  };
}

const sameWay = (
  a: Pick<Line<NamedRun>, "along">,
  b: Pick<Line<NamedRun>, "along">,
) => a.along.x * b.along.x + a.along.y * b.along.y > 0.9999;

/** `next`, drawn right after `line`, is more of the same printed line. */
function extend<R extends NamedRun>(line: Line<R>, next: Line<R>): boolean {
  const gap = next.left - line.right;
  if (
    !sameWay(line, next) ||
    Math.abs(line.base - next.base) > SAME_LINE_EM * line.size ||
    gap > PIECE_GAP_EM * line.size ||
    gap < -0.3 * line.size
  )
    return false;
  line.runs.push(...next.runs);
  for (const l of next.letters) line.letters.push(l);
  line.right = Math.max(line.right, next.right);
  line.size = Math.max(line.size, next.size);
  line.looks = [...new Set([...line.looks, ...next.looks])];
  line.problem ??= next.problem;
  return true;
}

/** Is there room for a space between two letters of a line? */
const apart = (a: Placed, b: Placed, size: number) =>
  b.from - a.to > SPACE_GAP_EM * size;

/** The words of a line, read from its letters, and a check of that reading. */
function readWords(line: Line<NamedRun>): void {
  let text = "";
  const starts: number[] = [];
  let end: Placed | null = null;
  for (const l of line.letters) {
    if (
      end &&
      apart(end, l, line.size) &&
      !/\s$/.test(text) &&
      !BLANK.test(l.text)
    )
      text += " ";
    starts.push(text.length);
    text += l.text;
    end = l;
  }
  // The Cyrillic letters that the file has as Latin ones. A word may be of many
  // runs: Chrome ends one where it names a letter.
  text = cyrillicSchwas(text);
  line.letters.forEach((l, i) => {
    l.text = text.slice(starts[i], starts[i]! + l.text.length);
  });
  // Only the plain space is where a line may break.
  line.text = text.replace(/[^\S\u00a0]/gu, " ").trim();
  // A run may have only a part of a word, so not know whose schwa it has.
  const squeezed = (s: string) =>
    oneSpelling(s.normalize("NFKC").replace(/\s+/g, ""));
  const named = squeezed(line.runs.map((r) => r.str).join(""));
  const drawn = squeezed(line.text);
  if (
    line.letters.some(
      ({ text }) => text === "" || UNNAMED.test(text) || /\p{Cf}/u.test(text),
    ) ||
    // The runs may have the file's names: "\u00ef" for a dotless i and its dots.
    (named !== drawn && !sameDrawing(named, drawn))
  )
    line.problem ??= "letters it cannot write";
}

function linesOf<R extends NamedRun>(
  page: PageReading,
  runs: readonly R[],
): Line<R>[] {
  const out: Line<R>[] = [];
  for (const run of runs) {
    const next = lineOf(page, run);
    if (!next) continue;
    const last = out[out.length - 1];
    if (!last || !extend(last, next)) out.push(next);
  }
  for (const line of out) readWords(line);
  return out;
}

/** Do two lines start at one left edge? */
const flushLeft = (a: Line<NamedRun>, b: Line<NamedRun>) =>
  Math.abs(a.left - b.left) <= Math.max(LEFT_EDGE_EM * a.size, 0.3);

const isRetyped = (page: PageReading, line: Line<NamedRun>) =>
  line.letters.some((l) => page.retyped(l.g));

/**
 * Was it edited by itself? Then it is as long as its new words are, and its
 * right end says nothing about where the text round it wraps.
 */
const isByItself = (page: PageReading, line: Line<NamedRun>) =>
  line.letters.some((l) => page.retyped(l.g) === "line");

/** Asks for every line of `lines` that may be the one above or below another. */
function neighboursOf<R extends NamedRun>(lines: readonly Line<R>[]) {
  const near = byPlace(lines, (l) => areaOf([l], [0, 0, 0, 0]));
  const known = new Map<Line<R>, Line<R>[]>();
  return (line: Line<R>): readonly Line<R>[] => {
    let found = known.get(line);
    if (!found) {
      const reach = MAX_LEADING_EM * 1.02;
      found = near(areaOf([line], [0, 0, reach, reach])).filter(
        (l) => stepBetween(l, line) !== null || stepBetween(line, l) !== null,
      );
      known.set(line, found);
    }
    return found;
  };
}

/**
 * `lines` with those that Edit text wrote put where they stand on the page:
 * each after the line right above it or before the one right below, whichever
 * is nearer.
 * Until 2026-12-26 they were left at the end, where the export draws them, and
 * a saved paragraph came back as two.
 *
 * A line is only put beside lines that have their place. One put beside
 * another that was still waiting stayed at the end when that one moved. And the
 * nearest line is its neighbour whatever its left edge is: an indented line left
 * at the end took the reason with it why its paragraph was refused.
 */
function inPlace<R extends NamedRun>(
  page: PageReading,
  lines: readonly Line<R>[],
): Line<R>[] {
  const waiting = new Set(lines.filter((l) => isRetyped(page, l)));
  if (waiting.size === 0) return [...lines];
  const topDown = [...waiting].sort((a, b) => b.base - a.base);
  const neighbours = neighboursOf(lines);

  // The order, as links: a list would be searched for every line put into it.
  const after = new Map<Line<R> | null, Line<R> | null>();
  const before = new Map<Line<R> | null, Line<R> | null>();
  const put = (line: Line<R>, prev: Line<R> | null) => {
    const next = after.get(prev) ?? null;
    after.set(prev, line).set(line, next);
    before.set(line, prev).set(next, line);
    waiting.delete(line);
  };
  /**
   * The nearest placed line on one side. Of the pieces of one printed line, the
   * one flush with it.
   */
  const nearest = (
    line: Line<R>,
    stepTo: (other: Line<R>) => number | null,
  ): { at: Line<R>; step: number } | null => {
    let best: { at: Line<R>; step: number; rank: number } | null = null;
    for (const at of neighbours(line)) {
      const step = waiting.has(at) ? null : stepTo(at);
      if (step === null) continue;
      const rank = step - (flushLeft(line, at) ? SAME_LINE_EM * line.size : 0);
      if (!best || rank < best.rank) best = { at, step, rank };
    }
    return best;
  };
  const place = (line: Line<R>): boolean => {
    const above = nearest(line, (l) => stepBetween(l, line));
    const below = nearest(line, (l) => stepBetween(line, l));
    // Between the two there may be the rest of a printed line that was edited in
    // part. The nearer one is the one it goes with.
    if (above && !(below && below.step < above.step)) put(line, above.at);
    else if (below) put(line, before.get(below.at) ?? null);
    return Boolean(above ?? below);
  };
  /** The lines that waited for this one follow it. */
  const settle = (line: Line<R>) => {
    const settled = [line];
    for (let one = settled.pop(); one; one = settled.pop())
      for (const l of neighbours(one))
        if (waiting.has(l) && place(l)) settled.push(l);
  };

  for (const line of lines)
    if (!waiting.has(line)) put(line, before.get(null) ?? null);
  for (const line of topDown)
    if (waiting.has(line) && place(line)) settle(line);
  // What is left stands apart from the rest: at the end, from the top down.
  for (const line of topDown)
    if (waiting.has(line)) {
      put(line, before.get(null) ?? null);
      settle(line);
    }

  const out: Line<R>[] = [];
  for (let l = after.get(null); l; l = after.get(l)) out.push(l);
  return out;
}

/* ---------------------------- one paragraph ---------------------------- */

/** The part of the page that `lines` take, grown by ems on each side. */
function areaOf(
  lines: readonly Line<NamedRun>[],
  [before, after, above, below]: readonly [number, number, number, number],
): Box {
  const { along, size } = lines[0]!;
  const us = [
    Math.min(...lines.map((l) => l.left)) - before * size,
    Math.max(...lines.map((l) => l.right)) + after * size,
  ];
  const vs = [
    Math.max(...lines.map((l) => l.base)) + above * size,
    Math.min(...lines.map((l) => l.base)) - below * size,
  ];
  return boxOf(
    us.flatMap((u) =>
      vs.map((v) => ({
        x: u * along.x - v * along.y,
        y: u * along.y + v * along.x,
      })),
    ),
  );
}

const holds = (box: Box, x: number, y: number) =>
  box.x0 < x && x < box.x1 && box.y0 < y && y < box.y1;

const covers = (a: Box, b: Box) =>
  a.x0 <= b.x0 && a.y0 <= b.y0 && a.x1 >= b.x1 && a.y1 >= b.y1;

/** How much wider the line is than its letters: in all, and for each space. */
function stretch(line: Line<NamedRun>, widthOf: TextWidth) {
  const spaces = line.text.split(" ").length - 1;
  const all = line.right - line.left - widthOf(line.text);
  return spaces < 2 ? null : { all, each: all / spaces };
}

/**
 * Are the spaces of these lines stretched to reach the right edge? The last
 * line is not, so its spaces differ from the others'.
 */
function isJustified(
  lines: readonly Line<NamedRun>[],
  widthOf: TextWidth,
): boolean {
  const { size } = lines[0]!;
  const spread = (some: readonly Line<NamedRun>[], least: number) => {
    const each = some.flatMap((l) => {
      const by = stretch(l, widthOf);
      if (!by) return [];
      // One kerned pair is a lot for each space of a line with two of them.
      return Math.abs(by.all) < least * size ? 0 : by.each;
    });
    return each.length < 2 ? 0 : Math.max(...each) - Math.min(...each);
  };
  const full = lines.slice(0, -1);
  const rights = full.map((l) => l.right);
  const flush = Math.max(...rights) - Math.min(...rights) <= 0.03 * size;
  return (
    spread(lines, 0.25) > JUSTIFIED_EM * size ||
    (flush && spread(full, 0) > FLUSH_JUSTIFIED_EM * size)
  );
}

/**
 * What the page adds between two letters: kerning, letter spacing, and the
 * rounding of the program that wrote it. New lines get the same, so they are as
 * dense as the lines above them and wrap where the program would have wrapped
 * them. `spacing` is for two letters that do not stand together here: what
 * most pairs have.
 *
 * A gap that is read as a space is no kerning. Where a page only leaves room
 * for the space, "a long" would teach that "al" stand 0.6 ems apart, and
 * "several" was written "severa l" (2026-12-26).
 */
function kerningOf(
  lines: readonly Line<NamedRun>[],
  advances: ReadonlyMap<string, number>,
): Pick<ParagraphText, "pairs" | "spacing"> {
  const seen = new Map<string, { sum: number; count: number }>();
  for (const { letters, size } of lines)
    letters.forEach((letter, i) => {
      const { text, from } = letter;
      const next = letters[i + 1];
      if (!next || !advances.has(text) || !advances.has(next.text)) return;
      if (apart(letter, next, size)) return;
      const by = next.from - from - advances.get(text)!;
      const pair = seen.get(text + next.text) ?? { sum: 0, count: 0 };
      pair.sum += by;
      pair.count++;
      seen.set(text + next.text, pair);
    });
  const pairs = new Map(
    [...seen].map(([pair, { sum, count }]) => [pair, sum / count]),
  );
  const all = [...pairs.values()].sort((a, b) => a - b);
  return { pairs, spacing: all[all.length >> 1] ?? 0 };
}

/** Everything about the lines themselves and what touches them. */
function paragraphOf<R extends NamedRun>(
  page: PageReading,
  lines: readonly Line<R>[],
): Paragraph<R> | NotOffered {
  const first = lines[0]!;
  const { along, size, left } = first;
  if (lines.length < 2) return "one line";
  for (const { problem } of lines) if (problem) return problem;
  if (lines.some((l) => !WRAPS_AT_SPACES.test(l.text))) return "script";
  if (lines.some((l) => LEADERS.test(l.text))) return "not running text";

  const steps = lines.slice(1).map((l, i) => lines[i]!.base - l.base);
  const leading = steps.reduce((a, b) => a + b, 0) / steps.length;
  if (
    lines.some(
      (l) =>
        !sameWay(first, l) ||
        Math.abs(l.left - left) > Math.max(LEFT_EDGE_EM * size, 0.3),
    ) ||
    steps.some((s) => Math.abs(s - leading) > leadingSlack(size))
  )
    return "not from one left edge";
  if (new Set(lines.flatMap((l) => l.looks)).size > 1) return "mixed styles";

  if (lines.some((l, i) => mayBeCut(l, lines[i + 1]))) return "hyphenated";

  // What else is there. A box round all of it is its background.
  const inner = areaOf(lines, [0, 0, 0.7, 0.25]);
  const links = page.annotations.filter((a) => boxesOverlap(a.box, inner));
  if (links.some((a) => a.link)) return "a link";
  if (
    links.length > 0 ||
    page
      .paintedNear(inner)
      .some((box) => boxesOverlap(box, inner) && !covers(box, inner))
  )
    return "a drawing on it";
  if (page.unread.some((box) => boxesOverlap(box, inner)))
    return "an object over it";
  const own = new Set(lines.flatMap((l) => l.letters.map((x) => x.g)));
  const near = [
    areaOf(lines, [0, 0, 0.7, 0]),
    ...lines.map((l) => areaOf([l], [1, BESIDE_EM, 0.7, 0])),
  ];
  const round = areaOf(lines, [1, BESIDE_EM, 0.7, 0]);
  const closing: GlyphRef[] = [];
  for (const g of page.glyphsNear(round)) {
    if (own.has(g)) continue;
    const { cx, cy, unicode } = shown(g);
    if (!holds(round, cx, cy) || !near.some((box) => holds(box, cx, cy)))
      continue;
    if (!BLANK.test(unicode) || unicode === "") return "other text beside it";
    if (isVisibleShow(g.show)) closing.push(g);
  }

  const lead = first.letters.find((l) => !BLANK.test(l.text))!.g;
  const { show } = lead;
  const font = show.font!;
  const codes = writableCodes(
    font,
    page.observed.get(font),
    observedCodes(own).get(font),
  );
  const scale = Math.hypot(...axisOf(lead));
  const advances = new Map(
    [...codes].map(([ch, code]) => [
      ch,
      font.width(code) * show.fs * show.th * scale,
    ]),
  );
  if (lines.some((l) => [...l.text].some((ch) => !advances.has(ch))))
    return "letters it cannot write";
  // On average first: the spaces of justified text are not to be learned.
  const none = new Map<string, number>();
  const letters = ownWidth({ advances, pairs: none, spacing: 0 });
  const gaps = lines.reduce((sum, l) => sum + [...l.text].length - 1, 0);
  const slack = lines.reduce(
    (sum, l) => sum + (l.right - l.left) - letters(l.text),
    0,
  );
  const even = { advances, pairs: none, spacing: slack / Math.max(1, gaps) };
  if (isJustified(lines, ownWidth(even))) return "justified";
  const kerning = kerningOf(lines, advances);
  const widthOf = ownWidth({ advances, ...kerning });

  const read = lines.map((l, i): ParagraphLine => ({
    text: l.text,
    joint: joint(l, lines[i + 1], closing),
    width: l.right - l.left,
    down: first.base - l.base,
  }));
  const p: Paragraph<R> = {
    text: read.map((l) => l.text + l.joint).join(""),
    lines: read,
    leading,
    width: Math.max(...read.map((l) => l.width)),
    advances,
    ...kerning,
    runs: lines.map((l) => l.runs),
    glyphs: lines.map((l) => [
      ...l.letters.map((x) => x.g),
      ...closing.filter((g) => {
        const { cx, cy } = shown(g);
        return holds(areaOf([l], [1, BESIDE_EM, 0.7, 0]), cx, cy);
      }),
    ]),
    lead,
    font,
    codes,
    origin: {
      x: left * along.x - first.base * along.y,
      y: left * along.y + first.base * along.x,
    },
    along,
    size,
    scale,
    style: {
      ...substituteFor(font),
      color: show.fill.hex,
      fontName: font.baseFont.replace(/[,_-]+/g, " ").trim(),
    },
  };
  if (p.width < MIN_COLUMN_EM * size) return "too narrow";
  if (
    Math.max(...read.map((l) => widthOf(l.text))) >
    p.width * (1 + MAX_TIGHTEN)
  )
    return "breaks elsewhere";
  if (!breaksAsDrawn(p)) return "breaks elsewhere";
  return p;
}

/** The part of the page that a line of the paragraph takes, or would. */
export function lineArea(
  p: Pick<Paragraph, "along" | "origin" | "size">,
  { width, down }: { width: number; down: number },
): Box {
  const { along, origin, size } = p;
  return boxOf(
    [0, width].flatMap((u) =>
      [ASCENT_EM * size - down, -DESCENT_EM * size - down].map((v) => ({
        x: origin.x + u * along.x - v * along.y,
        y: origin.y + u * along.y + v * along.x,
      })),
    ),
  );
}

/** The box round lines of the paragraph, as a viewer sees the page. */
export function paragraphRect(
  p: Paragraph,
  lines: readonly { width: number; down: number }[],
  frame: ExportFrame,
): Rect {
  const boxes = lines.map((l) => lineArea(p, l));
  const corners = [
    contentToViewer(
      Math.min(...boxes.map((b) => b.x0)),
      Math.min(...boxes.map((b) => b.y0)),
      frame,
    ),
    contentToViewer(
      Math.max(...boxes.map((b) => b.x1)),
      Math.max(...boxes.map((b) => b.y1)),
      frame,
    ),
  ] as const;
  return {
    x: Math.min(corners[0].x, corners[1].x),
    y: Math.min(corners[0].y, corners[1].y),
    width: Math.abs(corners[1].x - corners[0].x),
    height: Math.abs(corners[1].y - corners[0].y),
  };
}

/** An edit of the whole paragraph, showing `text` in the lines of `layout`. */
export function textEditFromParagraph(
  id: string,
  page: number,
  p: Paragraph,
  text: string,
  { kept, written }: ParagraphLayout,
  frame: ExportFrame,
  face: RetypedParagraph["face"],
  warning: RetypedParagraph["warning"] = null,
): TextEditObject {
  const base = contentToViewer(p.origin.x, p.origin.y, frame);
  const ahead = contentToViewer(
    p.origin.x + p.along.x,
    p.origin.y + p.along.y,
    frame,
  );
  const runs = p.runs.flat().map(({ transform, width, str }) => ({
    transform,
    width,
    str,
  }));
  return {
    id,
    kind: "textedit",
    page,
    ...paragraphRect(p, [...p.lines, ...written], frame),
    run: { transform: runs[0]!.transform, width: runs[0]!.width },
    paragraph: {
      runs,
      lines: [...p.lines.slice(0, kept), ...written].map(
        ({ text: words, width, down }) => ({ text: words, width, down }),
      ),
      face,
      kept,
      gone: p.lines.slice(kept).map(({ width, down }) => ({ width, down })),
      width: p.width,
      leading: p.leading,
      warning,
      opacity: p.lead.show.alpha ?? 1,
    },
    original: p.text,
    text,
    size: p.size,
    color: p.style.color ?? "#000000",
    font: p.style.font,
    bold: p.style.bold,
    italic: p.style.italic,
    ownChars: [...p.codes.keys()].join(""),
    fontName: p.style.fontName,
    baseX: base.x,
    baseY: base.y,
    angle: (Math.atan2(ahead.y - base.y, ahead.x - base.x) * 180) / Math.PI,
  };
}

/** The text's x axis on the page. */
function axisOf(g: GlyphRef): [number, number] {
  const [a, b] = mul(shown(g).tm, g.show.ctm);
  return [a, b];
}

/** What to put between a line and the next: nothing, where a hyphen joins. */
function joint(
  line: Line<NamedRun>,
  next: Line<NamedRun> | undefined,
  closing: readonly GlyphRef[],
): string {
  if (!next) return "";
  if (!JOINS_TIGHT.test(line.text) || NOT_JOINED.test(next.text)) return " ";
  // The page draws a space after the hyphen: "1990 - " and not "day-".
  const blank =
    BLANK.test(line.letters[line.letters.length - 1]!.text) ||
    closing.some((g) => {
      const { cx, cy } = shown(g);
      return holds(areaOf([line], [0, 1, 0.7, 0]), cx, cy);
    });
  return blank ? " " : "";
}

/** Does the line end in half a word, by a hyphen that may not be the word's? */
function mayBeCut(
  line: Line<NamedRun>,
  next: Line<NamedRun> | undefined,
): boolean {
  const before = CUT_BEFORE.exec(line.text)?.[1];
  if (!next || !before || NOT_JOINED.test(next.text)) return false;
  // "Anglo-American" was typed: half a word does not begin with a capital.
  return /^\p{Lu}+$/u.test(before)
    ? /^\p{Lu}/u.test(next.text)
    : /^\p{Ll}/u.test(next.text);
}

/**
 * The paragraph that these runs of the page are, or why they are none.
 * `lines` has the runs of each line.
 */
export function readParagraph<R extends NamedRun>(
  page: PageReading,
  runs: readonly R[],
): Paragraph<R> | NotOffered {
  return paragraphOf(page, linesOf(page, runs));
}

/* ------------------------- all of a page's ------------------------- */

const shareLook = (a: Line<NamedRun>, b: Line<NamedRun>) =>
  a.looks.some((l) => b.looks.includes(l));

/** The distance from `a` down to `b` if they may be lines of one text. */
function stepBetween(a: Line<NamedRun>, b: Line<NamedRun>): number | null {
  const step = a.base - b.base;
  return sameWay(a, b) &&
    Math.abs(a.size - b.size) <= 0.02 * a.size &&
    step >= MIN_LEADING_EM * a.size &&
    step <= MAX_LEADING_EM * a.size &&
    a.left < b.right &&
    b.left < a.right
    ? step
    : null;
}

/**
 * Do these lines read as sentences, not as items or cells?
 *
 * At least half of the lines go on in a small letter. In lines as long as
 * these, one that does not end a sentence goes on too: names and "I" begin a
 * line as often as they begin any word. Then two of three signs: it starts
 * with a capital, it ends as a sentence does, a sentence ends inside it. One
 * is enough where nearly every line goes on in a small letter.
 */
function readsAsText(texts: readonly string[], long: boolean): boolean {
  const joined = texts.slice(0, -1);
  if (joined.some((t) => !/\S\s+\S/.test(t) || CUT.test(t.split(/\s/).at(-1)!)))
    return false;
  if (texts.length > 2 && joined.every((t) => ITEM_ENDS.test(t))) return false;
  const small = texts.slice(1).filter((t) => GOES_ON.test(t)).length;
  const goOn = texts
    .slice(1)
    .filter((t, i) => GOES_ON.test(t) || (long && !STOPS.test(texts[i]!)));
  if (goOn.length * 2 < joined.length) return false;
  const signs = [
    STARTS.test(texts[0]!),
    SENTENCE_ENDS.test(texts.at(-1)!),
    texts.some((t) => SENTENCE_INSIDE.test(t)),
  ];
  const enough = joined.length > 1 && small * 4 >= joined.length * 3 ? 1 : 2;
  return signs.filter(Boolean).length >= enough;
}

/**
 * Every paragraph of the page that can be retyped as one, and why the other
 * lines cannot. `runs` are all of the page's, in the order pdf.js gives them.
 */
export function findParagraphs<R extends NamedRun>(
  page: PageReading,
  runs: readonly R[],
): FoundParagraphs<R> {
  const out: FoundParagraphs<R> = { paragraphs: [], refused: [] };
  const lines = inPlace(page, linesOf(page, runs));
  const neighbours = neighboursOf(lines);
  // The step to the next line, where the two could be one text. A line belongs
  // to the neighbour it is nearer to: a gap wider than the ones beside it is
  // the space between two paragraphs.
  const steps = lines.map((l, i) =>
    lines[i + 1] ? stepBetween(l, lines[i + 1]!) : null,
  );
  const linked = steps.map((step, i) => {
    if (step === null) return false;
    const slack = leadingSlack(lines[i]!.size);
    return [steps[i - 1], steps[i + 1]].every(
      (other) => other == null || step <= other + slack,
    );
  });
  const flush = (i: number) => flushLeft(lines[i]!, lines[i + 1]!);
  /** The next word would have fitted: the line was ended, not wrapped. */
  const ended = (line: Line<R>, next: Line<R>, column: number) =>
    line.right + 0.22 * line.size + pieceWidth(next) <= column;
  /** A sentence ends with the line, and the next line may begin another. */
  const stops = (line: Line<R>, next: Line<R>) =>
    SENTENCE_ENDS.test(line.text) && !GOES_ON.test(next.text);

  const chains: [number, number][] = [];
  for (let at = 0; at < lines.length;) {
    let end = at + 1;
    while (
      end < lines.length &&
      linked[end - 1] &&
      flush(end - 1) &&
      shareLook(lines[end - 1]!, lines[end]!) &&
      Math.abs(steps[end - 1]! - steps[at]!) <= leadingSlack(lines[at]!.size)
    )
      end++;
    chains.push([at, end]);
    at = end;
  }
  const columnOf = (from: number, to: number) => {
    const all = lines.slice(from, to);
    const wrapped = all.filter((l) => !isByItself(page, l));
    return (wrapped.length > 0 ? wrapped : all).reduce(
      (max, l) => Math.max(max, l.right),
      -Infinity,
    );
  };
  // How this page parts its paragraphs. By a space: the looks that do. With
  // none: some line ends a sentence with room to spare, and the next one goes
  // on below it as if nothing had ended.
  const spaced = new Set<string>();
  // The looks of lines set closer than double spacing. Elsewhere on the page
  // such lines that far apart are paragraphs, with the space between them.
  const close = new Set<string>();
  let unspaced = false;
  for (const [from, to] of chains) {
    const column = columnOf(from, to);
    for (let i = from; i + 1 < to && !unspaced; i++)
      unspaced =
        stops(lines[i]!, lines[i + 1]!) &&
        ended(lines[i]!, lines[i + 1]!, column);
    const last = lines[to - 1]!;
    const next = lines[to];
    if (to - from < 2) continue;
    if (steps[from]! <= WIDE_LEADING_EM * last.size)
      for (const l of last.looks) close.add(l);
    if (!next) continue;
    const step = last.base - next.base;
    if (
      sameWay(last, next) &&
      flush(to - 1) &&
      stops(last, next) &&
      step > steps[from]! + leadingSlack(last.size) &&
      step < steps[from]! + 2 * last.size
    )
      for (const l of last.looks) if (next.looks.includes(l)) spaced.add(l);
  }
  for (const [from, to] of chains) split(from, to);
  return out;

  /** Lines at one left edge may be several paragraphs with no space between. */
  function split(from: number, to: number) {
    const column = columnOf(from, to);
    let start = from;
    const first = lines[from]!;
    const wide =
      to - from > 1 &&
      steps[from]! > WIDE_LEADING_EM * first.size &&
      first.looks.some((l) => close.has(l));
    const unsure = wide ? "may be two" : null;
    let doubt: NotOffered | null = unsure;
    for (let i = from; i < to; i++) {
      const line = lines[i]!;
      const next = i + 1 < to ? lines[i + 1]! : null;
      if (next && !ended(line, next, column)) {
        // A full line, and nothing on the page says what the next one is: an
        // item, or a wrapped "143. The fee", "A. B. Carter"; a new paragraph,
        // or the next sentence. The lines stay together and are not offered.
        if (LIST_MARK.test(next.text)) doubt ??= "a list";
        else if (
          stops(line, next) &&
          (unspaced || !line.looks.some((l) => spaced.has(l)))
        )
          doubt ??= "may be two";
        continue;
      }
      offer(start, i + 1, column, doubt);
      start = i + 1;
      doubt = unsure;
    }
  }

  function offer(
    from: number,
    to: number,
    column: number,
    doubt: NotOffered | null,
  ) {
    const group = lines.slice(from, to);
    let found = whole(from, to, column) ?? paragraphOf(page, group);
    // Last: the other reasons say more.
    if (typeof found !== "string") found = doubt ?? found;
    if (typeof found === "string")
      out.refused.push({ runs: group.flatMap((l) => l.runs), reason: found });
    else out.paragraphs.push(found);
  }

  /** What only the lines round it can say against it. */
  function whole(from: number, to: number, column: number): NotOffered | null {
    const first = lines[from]!;
    const last = lines[to - 1]!;
    // As near as the lines of the paragraph are to each other, or nearly.
    const near = (step: number | null | undefined) =>
      step != null &&
      (to - from < 2
        ? step <= MAX_LEADING_EM * first.size
        : step <= steps[from]! + 0.25 * first.size);
    const above = near(steps[from - 1]) ? lines[from - 1]! : null;
    const below = near(steps[to - 1]) ? lines[to]! : null;
    // As far from it as its own lines are, flush with them and in their look: one
    // of them, though other text came nearer to that line, as it does to the
    // last line of a paragraph that grew, or stands between them in the file.
    const linkedTo = new Set([
      linked[from - 1] && lines[from - 1],
      linked[to - 1] && lines[to],
    ]);
    const cutOff = (me: Line<R>, stepTo: (l: Line<R>) => number | null) =>
      neighbours(me).some((l) => {
        const step = stepTo(l);
        return (
          step !== null &&
          !linkedTo.has(l) &&
          flushLeft(me, l) &&
          shareLook(me, l) &&
          Math.abs(step - steps[from]!) <= leadingSlack(first.size)
        );
      });
    const beside = (l: Line<R> | null, me: Line<R>) =>
      l !== null && shareLook(l, me) && !flushLeft(me, l);
    if (beside(above, first) || beside(below, last))
      return "not from one left edge";
    if (to - from < 2) return "one line";
    if (LIST_MARK.test(first.text) || marked(from)) return "a list";
    // In another font, so not one of these lines: "... from 128 to" / "143".
    const goesOn = (line: Line<R> | null, next: Line<R> | null) => {
      if (!line || !next) return false;
      // One of them was edited by itself: how long it is, and with which word it
      // starts, does not say that the text ended there.
      const edited = isByItself(page, line) || isByItself(page, next);
      return (
        (!SENTENCE_ENDS.test(line.text) ||
          edited ||
          // Retyped from here on, in a font that has the new letters: a
          // sentence that ends with a full line says nothing.
          isRetyped(page, line) !== isRetyped(page, next)) &&
        (GOES_ON.test(next.text) || edited || !ended(line, next, column))
      );
    };
    if (
      goesOn(above, first) ||
      goesOn(last, below) ||
      cutOff(first, (l) => stepBetween(l, first)) ||
      cutOff(last, (l) => stepBetween(last, l))
    )
      return "goes on above or below";
    const group = lines.slice(from, to);
    const widest = Math.max(...group.map((l) => l.right)) - first.left;
    return readsAsText(
      group.map((l) => l.text),
      widest >= LONG_LINE_EM * first.size &&
        steps[from]! <= WIDE_LEADING_EM * first.size,
    )
      ? null
      : "not running text";
  }

  /** Is there a bullet or a number to the left of this line? */
  function marked(i: number): boolean {
    const me = lines[i]!;
    // Chrome draws the bullet: a small shape, beside the line.
    const side = areaOf([me], [3, 0, 0.9, 0.1]);
    if (
      page.paintedNear(side).some(({ x0, y0, x1, y1 }) => {
        const [x, y] = [(x0 + x1) / 2, (y0 + y1) / 2];
        const u = x * me.along.x + y * me.along.y;
        return (
          Math.max(x1 - x0, y1 - y0) < 0.9 * me.size &&
          u < me.left &&
          holds(side, x, y)
        );
      })
    )
      return true;
    return [lines[i - 1], lines[i + 1]].some(
      (l) =>
        l &&
        sameWay(l, me) &&
        Math.abs(l.base - me.base) <= SAME_LINE_EM * me.size &&
        l.right <= me.left &&
        l.right > me.left - 5 * me.size &&
        LIST_MARK.test(`${l.text} `),
    );
  }

  function pieceWidth(line: Line<R>): number {
    const letters = [...firstPiece(line.text)].length;
    const inked = line.letters.filter((l) => !BLANK.test(l.text));
    const end = inked[Math.min(letters, inked.length) - 1]!;
    return end.to - line.left;
  }
}
