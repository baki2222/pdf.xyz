import type { PDFDict as PdfDictT, PDFObject, PDFPage } from "pdf-lib";
import { loadPdf } from "./engine";
import { loadPdfLib } from "./pdf-lib";
import { viewerFrame } from "./page-frame";
import { pageUnit, scaledRect } from "./redact-unit";
import { contentToViewer, type ExportFrame } from "./editor/geometry";
import {
  allLetters,
  analyzePage,
  glyphsByRun,
  type Box,
  type Mat,
  type ShownGlyph,
} from "./editor/page-content";
import { baseOf, level, lineAlong, type OnLine } from "./drawn-spaces";
import type { NamedCluster, UnsaidLetter } from "./named-letters";
import { PRIVATE, PRIVATE_TEXT, SHAPED } from "./shaped-text";
import {
  distinct,
  lookFor,
  type Reading,
  type SearchOptions,
  type Span,
} from "./redact-match";
import type { RedactionRect } from "./redact-defaults";
import { extractPdfTextItems, type PdfTextReader } from "./text";
import { loadPdfjs } from "./pdfjs";
import { misplacedIn, UNNAMED } from "./misread";
import { MAX_FOUND, type PiiCategory } from "./redact-categories";

/**
 * Redact PDF's "Find text" and "Detect personal data": the page's selectable
 * text as pdf.js reads it (the text a viewer searches and copies), matched,
 * and each match turned into redaction boxes over the characters it covers.
 *
 * A box is placed from the GLYPHS the page draws whenever they can be lined
 * up with pdf.js's string — the same content-stream reading Edit PDF's
 * Redact removes text with (`editor/page-content.ts`), so the box covers
 * exactly the matched glyphs and not their neighbours (a letter joined into
 * one glyph is boxed whole, even when the match starts inside it). Where they
 * cannot be lined up (a font whose characters pdf.js and the content stream
 * count differently), the whole run is boxed and the match says so (`wide`): a
 * share of the run's width is a guess, and may be at another word.
 *
 * A program may draw a line more than once, for weight, a shadow or an outline.
 * A match is boxed in every such copy.
 *
 * Both searches read a page twice: as it is DRAWN, letter by letter as pdf.js
 * gives them, and as the file NAMES its letters (`./named-letters`). Chrome
 * writes a joined Bengali or Hindi letter as shapes without a name, or in the
 * order they are drawn, and says beside them what they are: until 2026-12-26
 * "মূল্য" had "No matches" on a page that shows it. The drawn text is searched
 * as before, because a file can name something else than it draws and must not
 * hide a word with that. A match in both is one match, and one that touches a
 * cluster of shapes covers all of them. What has no name in either reading is
 * counted by page ({@link Unread}), and the panel says so.
 *
 * A page with Arabic or Hebrew is searched a third time, each line from its
 * other end ({@link PageIndex.back}): which way a line of runs is written, a
 * file does not say. How two texts are compared is `./redact-match`.
 *
 * Detection is pattern matching, not understanding: an e-mail address, a
 * phone number, a payment-card number that passes the Luhn check, an IBAN
 * that passes its mod-97 check, and a date that follows a "Date of birth" or
 * "DOB" label. `redact-find.test.ts` holds every category to fixture strings
 * and to decoys it must not match.
 *
 * Both also search a filled form field's value and a comment's text (audit
 * redact-pdf#3, 2026-11-29): those are not page text, so until then a name
 * typed into a field got "No matches" and the panel said to cover it by
 * hand. Each such text is appended to its page's searchable text after a
 * NUL, which no query and no detection pattern can cross, and a match in it
 * is boxed at the field's widget or the comment's rectangle — the whole box,
 * because where inside it the characters are drawn is the reader's choice.
 * A value with no box to place ({@link NotSearched}) is still named by page,
 * and both searches report when they stopped at {@link MAX_FOUND}.
 */

export {
  MAX_FOUND,
  PII_CATEGORIES,
  PII_HINT,
  PII_LABEL,
  type PiiCategory,
} from "./redact-categories";

export type { SearchOptions } from "./redact-match";

export type FoundKind = "search" | PiiCategory;

/** One match, ready to review and to become redaction boxes. */
export interface FoundText {
  /** Stable for a document: `<page>:<start>:<end>`. */
  key: string;
  kind: FoundKind;
  /** 1-based page. */
  page: number;
  text: string;
  /** A little of the page text either side, for the review list. */
  before: string;
  after: string;
  /** One box per text run the match covers (bottom-left origin, points). */
  rects: RedactionRect[];
  /**
   * Where the text is when it is not page text: a form field's value (by the
   * field's full name) or a comment's text (by its kind). Absent for page text.
   */
  source?: OffPageSource;
  /**
   * How this match was found — the options Find ran with, or
   * {@link DETECT_MATCH} — so the same text is matched the same way where
   * the removal looks for it off the page (properties, XMP, bookmarks).
   */
  match: SearchOptions;
  /**
   * Its letters could not be placed one by one, so its boxes cover the whole
   * piece of the line that they are in.
   */
  wide?: true;
}

/** A text Find searches that is not page text, and where it came from. */
export type OffPageSource =
  { kind: "field"; name: string } | { kind: "comment"; subtype: string };

/** One off-page text inside a page's searchable text, and its box. */
interface OffPageRange {
  start: number;
  end: number;
  rect: RedactionRect;
  source: OffPageSource;
}

/** The box of a letter, and more about it. */
interface Cell extends Box {
  /**
   * Its baseline. The upright box of a slanted letter is a third of an em too
   * wide, and that far a letter of the next word begins.
   */
  base: Box;
  /** A shape of it has no width: ink hangs over what follows. */
  hangs: boolean;
}

interface IndexedRun {
  str: string;
  transform: Mat;
  width: number;
  /** Per character of `str`: the content-space box of its glyph, or null. */
  charBoxes: (Cell | null)[] | null;
  /** The content-space box of all its glyphs, or null when none was found. */
  drawn: Box | null;
  /** The same text drawn again next to the same place. */
  copies: IndexedRun[];
  /** Nor can its words be told apart: {@link NamedCluster.wide}. */
  wide?: true;
  /** More of them, in one list for all, when there are more than {@link MANY}. */
  pile?: Set<IndexedRun>;
}

/**
 * No writer draws a line this often to make it heavy. Of more copies than this
 * not every one is boxed by itself: all of them get one box, whole.
 */
const MANY = 60;

type RunPlace = Pick<IndexedRun, "str" | "transform" | "width">;

/** A page's text in one order, and what each character of it stands for. */
export interface PageReading extends Reading {
  /**
   * Per character: the thing on the page it is a part of, the same number in
   * both readings: a letter, or a whole cluster of shapes. -1 for a space.
   */
  thing: Int32Array;
}

interface PageIndex extends PageReading {
  /** 1-based. */
  page: number;
  /** The same page as the file names its letters, where that is different. */
  named?: PageReading;
  /** The same with each line begun at its other end, where one may be. */
  back?: PageReading;
  /** Per thing: its first character in `text`, and the one after its last. */
  places: { start: number; end: number }[];
  /** Per character of `text`: the run that drew it, or -1 (a gap, a line end). */
  owner: Int32Array;
  /** Per character of `text`: its offset inside its run's string. */
  offset: Int32Array;
  runs: IndexedRun[];
  frame: ExportFrame;
  /** The page's unit in points: boxes are in points, as its size is shown. */
  unit: number;
  /** Field values and comment texts appended after the page text. */
  offPage: OffPageRange[];
  /** Where letters stand that the file calls spaces: in no reading. */
  unsaid: readonly UnsaidPart[];
}

/**
 * 1-based pages holding a filled form field's value, or a comment's text,
 * that Find and Detect could not place: its box is missing or empty. Each
 * may still be drawn on the page, so the user must cover it by position.
 */
export interface NotSearched {
  formFields: number[];
  comments: number[];
}

/** Pages with letters that Find cannot read, and how many on all of them. */
export interface UnreadLetters {
  count: number;
  /** 1-based. */
  pages: number[];
}

export interface Unread {
  /** Shapes that the file has no letter for. */
  unnamed: UnreadLetters;
  /** Words with a vowel sign before its letter, as it is drawn. */
  misplaced: UnreadLetters;
}

/** A document's text, indexed for search. */
export interface RedactTextIndex {
  pageCount: number;
  pages: PageIndex[];
  /** 1-based pages with no selectable text at all (scans, blank pages). */
  pagesWithoutText: number[];
  notSearched: NotSearched;
  unread: Unread;
  /** Runs whose boxes come from their glyphs / from a share of their width. */
  placement: { glyphs: number; estimated: number };
}

/** pdf.js's placement of a run's vertical extent, as Edit PDF uses it. */
const DESCENT = -0.22;
const ASCENT = 0.92;

const isSpace = (ch: string) => /\s/u.test(ch);

interface PageGlyph extends Pick<ShownGlyph, "seen"> {
  box: Cell;
  chars: string;
}

function pageGlyphs(
  lib: Awaited<ReturnType<typeof loadPdfLib>>,
  page: PDFPage,
): PageGlyph[] | null {
  try {
    const analysis = analyzePage(lib, page);
    const out: PageGlyph[] = [];
    for (const letter of allLetters(analysis)) {
      const glyphs = letter.map((g) => g.show.glyphs[g.index]!);
      // Every part of a joined letter answers with the box of the whole one:
      // its ink cannot be covered, or taken away, by halves.
      const box = {
        ...unionBox(glyphs.map((glyph) => glyph.box)),
        base: unionBox(
          letter.map((g) => baseOf(g.show, g.show.glyphs[g.index]!)),
        ),
        hangs: glyphs.some((glyph) => glyph.tx === 0),
      };
      for (const glyph of glyphs)
        out.push({
          seen: glyph.seen,
          box,
          chars: glyph.unicode ?? "",
        });
    }
    return out;
  } catch {
    // A content stream the reader cannot follow: boxes fall back to a share
    // of each run's width rather than failing the search.
    return null;
  }
}

/** The characters pdf.js leaves out of its string: joiners, soft hyphens. */
const UNSEEN = /^\p{Cf}$/u;

const isBlank = (text: string) => comparable(text, () => 0).length === 0;

/** `text` as single characters to compare, each with where it came from. */
function comparable<T>(text: string, from: (index: number) => T) {
  return [...text].flatMap((ch, i) =>
    [...ch.normalize("NFKC")]
      .filter((c) => !isSpace(c) && !UNSEEN.test(c))
      .map((c) => ({ ch: c, from: from(i) })),
  );
}

/**
 * Line a run's characters up with its glyphs, ignoring white space on both
 * sides (pdf.js writes a space where it sees a gap, which the page may not
 * draw as a glyph). Null when the two do not agree exactly. A glyph without a
 * letter is one character there, whichever.
 */
function charBoxesFor(
  str: string,
  glyphs: readonly PageGlyph[],
): (Cell | null)[] | null {
  const drawn = glyphs.flatMap((g) =>
    g.chars === ""
      ? [{ ch: "", from: g.box }]
      : comparable(g.chars, () => g.box),
  );
  const read = comparable(str, (i) => i);
  if (read.length !== drawn.length || read.length === 0) return null;
  const boxes: (Cell | null)[] = [...str].map(() => null);
  for (let k = 0; k < read.length; k++) {
    const { ch, from } = read[k]!;
    if (drawn[k]!.ch !== "" && ch !== drawn[k]!.ch) return null;
    const before = boxes[from];
    const box = drawn[k]!.from;
    boxes[from] = before ? unionCell(before, box) : box;
  }
  return boxes;
}

interface Spelling {
  glyphs: readonly PageGlyph[];
  boxes: (Cell | null)[];
}

/**
 * The parts of `glyphs`, in the order drawn, that each spell `str` in full:
 * more than one where the page draws the text again at the same place.
 */
function spellings(str: string, glyphs: readonly PageGlyph[]): Spelling[] {
  const whole = charBoxesFor(str, glyphs);
  if (whole) return [{ glyphs, boxes: whole }];
  const read = comparable(str, () => 0).map(({ ch }) => ch);
  const chars = glyphs.map((g) => comparable(g.chars, () => 0));
  const out: Spelling[] = [];
  for (let i = 0; i < glyphs.length && read.length > 0; i++) {
    let k = 0;
    let j = i;
    for (; k < read.length && j < glyphs.length; j++) {
      if (!chars[j]!.every(({ ch }, n) => ch === read[k + n])) break;
      k += chars[j]!.length;
    }
    if (k !== read.length || chars[i]!.length === 0) continue;
    const part = glyphs.slice(i, j);
    const boxes = charBoxesFor(str, part);
    if (boxes) out.push({ glyphs: part, boxes });
    i = j - 1;
  }
  return out;
}

/** Is a run the text of `run` again, less than half of it to one side? */
function copyOf(run: RunPlace): (other: RunPlace) => boolean {
  const [a, b, c, d, e, f] = run.transform;
  const em = Math.hypot(a, b);
  const side = Math.min(em, run.width) / 2;
  const up = Math.hypot(c, d) / 2;
  const reach = side + up;
  return (other) => {
    const dx = other.transform[4] - e;
    const dy = other.transform[5] - f;
    if (Math.abs(dx) > reach || Math.abs(dy) > reach) return false;
    return (
      run.str === other.str &&
      Math.abs(dx * a + dy * b) / em < side &&
      Math.abs(dy * a - dx * b) / em < up
    );
  };
}

/** `run` is the same text as each of `others`, at the same place. */
function addCopy(run: IndexedRun, others: readonly IndexedRun[]): void {
  if (others.length <= MANY) {
    for (const other of others) {
      run.copies.push(other);
      other.copies.push(run);
    }
    return;
  }
  const pile = others.find((o) => o.pile)?.pile ?? new Set<IndexedRun>();
  for (const other of others) {
    if (other.pile === pile) continue;
    for (const o of [other, ...(other.pile ?? [])]) pile.add(o);
    other.pile = pile;
  }
  run.pile = pile.add(run);
}

function finiteTransform(t: unknown): Mat | null {
  if (!Array.isArray(t) || t.length < 6) return null;
  const m = t.slice(0, 6).map(Number);
  return m.every(Number.isFinite) ? (m as Mat) : null;
}

/** Annotation subtypes that carry no text of their own. */
const NOT_A_COMMENT = new Set(["Widget", "Link", "Popup"]);

/** A field value or comment text on a page, with its box in content space. */
interface OffPageText {
  text: string;
  box: Box | null;
  source: OffPageSource;
}

/** The texts on a page that are not page text: field values, comments. */
function pageOffPageTexts(
  lib: Awaited<ReturnType<typeof loadPdfLib>>,
  page: PDFPage,
): OffPageText[] {
  const { PDFArray, PDFDict, PDFName, PDFNumber, PDFString, PDFHexString } =
    lib;
  const texts = (o: PDFObject | undefined): string[] => {
    if (o instanceof PDFString || o instanceof PDFHexString) {
      const t = o.decodeText();
      return t.trim().length > 0 ? [t] : [];
    }
    return o instanceof PDFArray ? o.asArray().flatMap((v) => texts(v)) : [];
  };
  const boxOf = (annot: PdfDictT): Box | null => {
    const rect = annot.lookup(PDFName.of("Rect"));
    if (!(rect instanceof PDFArray) || rect.size() < 4) return null;
    const n = [0, 1, 2, 3].map((i) => {
      const v = rect.lookup(i);
      return v instanceof PDFNumber ? v.asNumber() : NaN;
    });
    if (!n.every(Number.isFinite)) return null;
    const box = {
      x0: Math.min(n[0]!, n[2]!),
      y0: Math.min(n[1]!, n[3]!),
      x1: Math.max(n[0]!, n[2]!),
      y1: Math.max(n[1]!, n[3]!),
    };
    return box.x1 - box.x0 > 0 && box.y1 - box.y0 > 0 ? box : null;
  };
  const out: OffPageText[] = [];
  const annots = page.node.lookup(PDFName.of("Annots"));
  if (!(annots instanceof PDFArray)) return out;
  for (const ref of annots.asArray()) {
    const annot = page.doc.context.lookup(ref);
    if (!(annot instanceof PDFDict)) continue;
    const subtype = annot.lookup(PDFName.of("Subtype"));
    const kind = subtype instanceof PDFName ? subtype.decodeText() : "";
    if (kind === "Widget") {
      // The value is on the widget or on the field it belongs to; the name
      // is every /T up the chain, joined with periods.
      const seen = new Set<PDFObject>();
      const names: string[] = [];
      let value: string[] = [];
      for (
        let node: PDFObject | undefined = annot;
        node instanceof PDFDict && !seen.has(node);
        node = node.lookup(PDFName.of("Parent"))
      ) {
        seen.add(node);
        const t = node.lookup(PDFName.of("T"));
        if (t instanceof PDFString || t instanceof PDFHexString)
          names.unshift(t.decodeText());
        if (value.length === 0) value = texts(node.lookup(PDFName.of("V")));
      }
      for (const text of value)
        out.push({
          text,
          box: boxOf(annot),
          source: { kind: "field", name: names.join(".") },
        });
    } else if (!NOT_A_COMMENT.has(kind)) {
      let text = texts(annot.lookup(PDFName.of("Contents"))).join(" ");
      if (!text) {
        // Rich text only: its words without the markup.
        text = texts(annot.lookup(PDFName.of("RC")))
          .join(" ")
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      }
      if (text)
        out.push({
          text,
          box: boxOf(annot),
          source: { kind: "comment", subtype: kind },
        });
    }
  }
  return out;
}

/** One of those signs with no letter after it: the end of a word. */
const SIGN_LAST =
  /[\u093f\u09bf\u09c7\u09c8\u0a3f\u0abf\u0b47\u0b48\u0bc6-\u0bc8\u0d46-\u0d48\u0dd9-\u0ddb\u1031\u17c1-\u17c3](?=[\s\p{P}\p{N}]|$)/gu;

/**
 * May the letters of a page that names none stand in the order they are drawn?
 * There such a sign always has its letter after it, so one that ends a word, as
 * in "আমি", is read after it. Word writes its PDFs that way, and "িমল", which is
 * "মিল" as it is drawn, is a part of the name "বিমল" in them: until later on
 * 2026-12-26 a search for the first took the second away.
 */
function maybeAsDrawn(text: string, guessed: ReadonlySet<number>): boolean {
  if (misplacedIn(text).length > 0) return true;
  for (const { index } of text.matchAll(SIGN_LAST))
    // A gap after a sign is no end of a word.
    if (!guessed.has(index + 1)) return false;
  return true;
}

/** Adds what no reading of a page has a letter for to `unread`. */
function countUnread(unread: Unread, page: number, text: string): void {
  const add = (to: UnreadLetters, count: number) => {
    if (count === 0) return;
    to.count += count;
    to.pages.push(page);
  };
  // Shapes under codes of the font's own count where they stand for text.
  const isShape = PRIVATE_TEXT.test(text)
    ? (ch: string) => UNNAMED.test(ch) || PRIVATE.test(ch)
    : (ch: string) => UNNAMED.test(ch);
  add(unread.unnamed, [...text].filter(isShape).length);
  add(unread.misplaced, misplacedIn(text).length);
}

/** Between page text and each off-page text: no query or pattern crosses it. */
const OFF_PAGE_SEPARATOR = "\u0000";

/**
 * Read every page's text and where each character sits. `loadReader` is the
 * pdf.js build (tests pass the legacy one, as `extractPdfText` allows).
 */
export async function readRedactText(
  bytes: Uint8Array,
  loadReader: PdfTextReader = loadPdfjs,
): Promise<RedactTextIndex> {
  const lib = await loadPdfLib();
  const doc = await loadPdf(bytes);
  const pdfPages = doc.getPages();
  const { pageCount, pages: items } = await extractPdfTextItems(
    bytes,
    loadReader,
  );
  const pages: PageIndex[] = [];
  const pagesWithoutText: number[] = [];
  const notSearched: NotSearched = { formFields: [], comments: [] };
  const unread: Unread = {
    unnamed: { count: 0, pages: [] },
    misplaced: { count: 0, pages: [] },
  };
  const offPageTexts = pdfPages.map((page) => pageOffPageTexts(lib, page));
  const placement = { glyphs: 0, estimated: 0 };

  items.forEach(({ drawn, named }, i) => {
    // pdf.js can end a line in the middle of a word: see `withLineEnds`.
    const pageItems = named?.drawn ?? drawn;
    const pdfPage = pdfPages[i];
    if (!pdfPage) return;
    const frame = viewerFrame(pdfPage);
    const unit = pageUnit(lib, pdfPage);
    let glyphsOf: ((run: RunPlace) => PageGlyph[]) | undefined;
    const placed = new Set<ShownGlyph["seen"]>();
    const runs: IndexedRun[] = [];
    /** Per run: its glyphs, and those of them that spell it. */
    const own: PageGlyph[][] = [];
    const spelt: Spelling[][] = [];
    const sameText = new Map<string, number[]>();
    /** Runs by text and place: one that is drawn again has the same boxes. */
    const drawnAt = new Map<string, number>();
    /** Per run: the first run it is a copy of, or itself. */
    const first: number[] = [];
    let text = "";
    const owner: number[] = [];
    const offset: number[] = [];
    const thing: number[] = [];
    let things = 0;
    /** Per item of pdf.js: the cluster it is a piece of. */
    const clusters = new Map(
      named?.clusters.flatMap((c) => c.drawn.map((k) => [k, c] as const)),
    );
    const clusterThing = new Map<NamedCluster, number>();
    /** Per item: the first of its letters' things. The others follow it. */
    const thingsOf: number[] = [];
    /** Items that a copy of a line begins with. */
    const breaks = new Set<number>();
    let at = -1;
    /** Where in `text` a space stands that the page does not draw. */
    const guessed = new Set<number>();
    const push = (chars: string, run: number) => {
      const cluster = clusters.get(at);
      const next = () => {
        if (!cluster) return things++;
        if (!clusterThing.has(cluster)) clusterThing.set(cluster, things++);
        return clusterThing.get(cluster)!;
      };
      [...chars].forEach((ch, k) => {
        text += ch;
        const is = isSpace(ch) ? -1 : next();
        // One entry per UTF-16 unit, so indexes match `text`.
        for (let u = 0; u < ch.length; u++) {
          owner.push(run);
          offset.push(run < 0 ? -1 : k);
          thing.push(is);
        }
      });
    };
    const clustered = new Map<IndexedRun, NamedCluster>();
    /** The text of the item at `at`, with its guessed spaces. */
    const pushItem = (chars: string, run: number) => {
      for (const k of named?.guessed.drawn[at] ?? [])
        guessed.add(text.length + k);
      push(chars, run);
    };
    for (const item of pageItems) {
      at++;
      thingsOf.push(things);
      const str = typeof item.str === "string" ? item.str : "";
      const transform = finiteTransform(item.transform);
      const width = Number(item.width);
      if (
        str.trim().length > 0 &&
        transform &&
        Number.isFinite(width) &&
        // 0 for "প্র" by itself, which pdf.js counts no width for. It was
        // left out here until 2026-12-24, and Find had "no match" for it.
        width >= 0 &&
        Math.hypot(transform[0], transform[1]) > 0
      ) {
        const n = runs.length;
        // A copy of a line begins where that line began, so its first word does
        // not go on from the last one of the line.
        const begin = (of: number) => {
          first.push(of);
          if (of !== n && n > 0 && first[n - 1] !== of - 1) {
            breaks.add(at);
            push("\n", -1);
          }
        };
        const place = [width, ...transform, str].join(" ");
        const again = width > 0 ? drawnAt.get(place) : undefined;
        if (again !== undefined) {
          begin(first[again]!);
          runs.push(runs[again]!);
          own.push(own[again]!);
          spelt.push(spelt[again]!);
          pushItem(str, n);
          if (item.hasEOL === true) push("\n", -1);
          continue;
        }
        drawnAt.set(place, n);
        glyphsOf ??= glyphsByRun(
          pageGlyphs(lib, pdfPage) ?? [],
          (g) => g.seen,
          (g) => g.chars,
        );
        let mine = glyphsOf({ str, transform, width });
        // Two such letters one after the other have the same place. pdf.js
        // reports them in the order they are drawn.
        const marks = mine.find(
          ({ seen }) => seen.goes === "no width" && !placed.has(seen),
        )?.seen;
        if (marks) {
          placed.add(marks);
          mine = mine.filter((g) => g.seen === marks);
        }
        const run: IndexedRun = {
          str,
          transform,
          width,
          charBoxes: null,
          drawn: mine.length > 0 ? unionBox(mine.map((g) => g.box)) : null,
          copies: [],
        };
        const cluster = clusters.get(at);
        if (cluster) clustered.set(run, cluster);
        const same = sameText.get(str) ?? [];
        const isCopy = copyOf(run);
        const before = same.filter((k) => isCopy(runs[k]!));
        addCopy(
          run,
          before.map((k) => runs[k]!),
        );
        begin(before[0] ?? n);
        same.push(n);
        sameText.set(str, same);
        runs.push(run);
        own.push(mine);
        spelt.push(mine.length > MANY * str.length ? [] : spellings(str, mine));
        pushItem(str, n);
      } else if (str.length > 0) {
        pushItem(str, -1);
      }
      if (item.hasEOL === true) push("\n", -1);
    }
    // A run is placed when no glyph in it is left over: each spells the run,
    // or another run that is drawn over it.
    let spells: Set<PageGlyph> | undefined;
    const isSpelt = (g: PageGlyph) =>
      (spells ??= new Set(spelt.flat().flatMap((s) => s.glyphs))).has(g) ||
      isBlank(g.chars);
    const settled = new Set<IndexedRun>();
    runs.forEach((run, n) => {
      if (!settled.has(run)) {
        settled.add(run);
        const parts = spelt[n]!;
        const [part, ...again] =
          parts[0]?.glyphs === own[n] || own[n]!.every(isSpelt) ? parts : [];
        run.charBoxes = part?.boxes ?? null;
        for (const { boxes } of again)
          run.copies.push({ ...run, charBoxes: boxes, copies: [] });
        // Which shape of a cluster is which letter, nothing says.
        const whole = clustered.get(run);
        if (whole) {
          run.charBoxes = [...run.str].map(() => whole);
          if (whole.wide) run.wide = true;
        }
      }
      placement[run.charBoxes ? "glyphs" : "estimated"]++;
    });
    if (text.trim().length === 0) pagesWithoutText.push(i + 1);
    const drawnOrder = !named?.shaped && maybeAsDrawn(text, guessed);
    /** The items in the order they are read, for the other readings. */
    const items = (named?.items ?? pageItems).map((item, k) => ({
      str: typeof item.str === "string" ? item.str : "",
      from: named?.from[k] ?? k,
      guessed: named?.guessed.items[k] ?? [],
      run: named?.run[k] ?? k,
      eol: item.hasEOL === true,
    }));
    const newReading = () => ({
      text: "",
      thing: [] as number[],
      guessed: new Set<number>(),
      drawnOrder,
    });
    type NewReading = ReturnType<typeof newReading>;
    const say = (
      to: NewReading,
      chars: string,
      is: (letter: number) => number,
    ) => {
      let letter = 0;
      for (const ch of chars) {
        const a = isSpace(ch) ? -1 : is(letter++);
        for (let u = 0; u < ch.length; u++) to.thing.push(a);
      }
      to.text += chars;
    };
    const sayItem = (to: NewReading, item: (typeof items)[number]) => {
      const cluster = clusters.get(item.from);
      const whole = cluster && clusterThing.get(cluster);
      for (const k of item.guessed) to.guessed.add(to.text.length + k);
      // Only spaces were taken out of any other item: its letters are the same.
      say(to, item.str, (letter) => whole ?? thingsOf[item.from]! + letter);
    };
    const reading = named && newReading();
    if (reading)
      for (const item of items) {
        if (breaks.has(item.from)) say(reading, "\n", () => -1);
        sayItem(reading, item);
        if (item.eol) say(reading, "\n", () => -1);
      }
    const back = LEFTWARD.test(text) ? newReading() : undefined;
    if (back) {
      let line: (typeof items)[] = [];
      const endLine = () => {
        // A line without such a letter has one way to be read. Turned round too,
        // "Doe" at one end and "Jane" of the next line were a "Doe Jane", and
        // both lines were covered (2026-12-26).
        if (!line.some((run) => run.some(({ str }) => LEFTWARD.test(str))))
          for (const item of line.flat()) sayItem(back, item);
        else
          for (const run of line.reverse()) {
            for (const item of run) sayItem(back, item);
            // A space may stand at the wrong end of a number between two runs.
            back.guessed.add(back.text.length);
            say(back, " ", () => -1);
          }
        say(back, "\n", () => -1);
        line = [];
      };
      for (const item of items) {
        if (breaks.has(item.from)) endLine();
        const last = line[line.length - 1];
        if (last?.[0]!.run === item.run) last.push(item);
        else line.push([item]);
        if (item.eol) endLine();
      }
      endLine();
    }
    countUnread(unread, i + 1, reading?.text ?? text);
    /** The first thing of what is not page text. */
    const offPageFrom = { at: text.length, thing: things };
    at = -1;
    const offPage: OffPageRange[] = [];
    for (const extra of offPageTexts[i] ?? []) {
      const rect = extra.box ? contentBoxToRect(extra.box, frame, i + 1) : null;
      if (!rect || rect.width <= 0 || rect.height <= 0) {
        const list =
          extra.source.kind === "field"
            ? notSearched.formFields
            : notSearched.comments;
        if (!list.includes(i + 1)) list.push(i + 1);
        continue;
      }
      push(OFF_PAGE_SEPARATOR, -1);
      const begin = text.length;
      push(extra.text.replace(/\u0000/g, " "), -1);
      offPage.push({
        start: begin,
        end: text.length,
        rect: scaledRect(rect, unit),
        source: extra.source,
      });
    }
    // The same in every reading.
    for (const other of [reading, back])
      if (other && text.length > offPageFrom.at) {
        other.text += text.slice(offPageFrom.at);
        for (const is of thing.slice(offPageFrom.at)) other.thing.push(is);
      }
    const settle = (to: NewReading): PageReading => ({
      ...to,
      thing: Int32Array.from(to.thing),
    });
    const places: PageIndex["places"] = [];
    thing.forEach((is, k) => {
      if (is < 0) return;
      const place = (places[is] ??= { start: k, end: k });
      place.end = k + 1;
    });
    pages.push({
      page: i + 1,
      text,
      thing: Int32Array.from(thing),
      guessed,
      drawnOrder,
      places,
      ...(reading ? { named: settle(reading) } : {}),
      ...(back ? { back: settle(back) } : {}),
      owner: Int32Array.from(owner),
      offset: Int32Array.from(offset),
      runs,
      frame,
      unit,
      offPage,
      unsaid: unsaidParts(named?.unsaid ?? []),
    });
  });
  return {
    pageCount,
    pages,
    pagesWithoutText,
    notSearched,
    unread,
    placement,
  };
}

/* ----------------------------- boxes ----------------------------- */

const unionCell = (a: Cell, b: Cell): Cell => ({
  ...unionBox([a, b]),
  base: unionBox([a.base, b.base]),
  hangs: a.hangs || b.hangs,
});

function unionBox(boxes: readonly Box[]): Box {
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

const COMBINES = /^[\p{M}\u200c\u200d]/u;
/** The virama of a script that joins the letter after it: Bengali, Hindi... */
const JOINS_NEXT =
  /^[\u094d\u09cd\u0a4d\u0acd\u0b4d\u0bcd\u0c4d\u0ccd\u0d4d\u0dca]/u;

/**
 * [from, to) widened to whole letters: a letter with its marks, a conjunct
 * with all its parts. Word names the shapes of a syllable in the order it was
 * typed and draws them in another, so the shape that is called "শ" may be the
 * vowel sign: which part of a letter is where, the names do not say.
 */
function wholeLetters(
  chars: readonly string[],
  from: number,
  to: number,
): [number, number] {
  const joined = (i: number) =>
    i > 0 &&
    i < chars.length &&
    !isSpace(chars[i]!) &&
    !isSpace(chars[i - 1]!) &&
    (COMBINES.test(chars[i]!) || JOINS_NEXT.test(chars[i - 1]!));
  while (joined(from)) from--;
  while (joined(to)) to++;
  return [from, to];
}

/**
 * How far below its cell a sign like the one in "কু" or "हु" reaches, in ems:
 * Noto Sans draws it 0.1 lower than the font says its letters go.
 */
const TAIL = 0.12;
/**
 * And how far above or below any sign may: under "ဦးကြွယ်" in Myanmar Text, over
 * "শ্রীমতী" in an italic that Chrome makes itself. A box takes that much where
 * no other line is near: "Flatten every page" hides only what it covers.
 */
const REACH = 0.3;

/**
 * How far a box of a run may grow up and down from its line, in ems: half of
 * what is between it and the next line there, up to {@link REACH}.
 */
function roomAround(
  page: PageIndex,
  run: IndexedRun,
  box: Box,
): { up: number; down: number } {
  const [a, b, c, d] = run.transform;
  const em = Math.hypot(c, d);
  const level = Math.abs(b) <= Math.abs(a) / 100;
  // A box of a slanted line is wider than the line, and has its signs in it.
  if (!(em > 0) || (!level && Math.abs(a) > Math.abs(b) / 100))
    return { up: 0, down: 0 };
  const [along0, along1, low, high] = level
    ? (["x0", "x1", "y0", "y1"] as const)
    : (["y0", "y1", "x0", "x1"] as const);
  let more = REACH * em * 2;
  let less = more;
  for (const { drawn } of page.runs) {
    if (!drawn || drawn[along0] >= box[along1] || drawn[along1] <= box[along0])
      continue;
    const middle = (drawn[low] + drawn[high]) / 2;
    if (middle > box[high]) more = Math.min(more, drawn[low] - box[high]);
    else if (middle < box[low]) less = Math.min(less, box[low] - drawn[high]);
  }
  const ems = (gap: number) => Math.max(0, gap) / 2 / em;
  // "Up" is the way the letters stand.
  return (level ? d : c) > 0
    ? { up: ems(more), down: ems(less) }
    : { up: ems(less), down: ems(more) };
}

/** `box` with the signs above and below the letters in it. */
function withSigns(page: PageIndex, run: IndexedRun, box: Box): Box {
  const { up, down } = roomAround(page, run, box);
  const [, , c, d] = run.transform;
  const moved = (by: number) => ({
    x0: box.x0 + c * by,
    y0: box.y0 + d * by,
    x1: box.x1 + c * by,
    y1: box.y1 + d * by,
  });
  return unionBox([box, moved(up), moved(-Math.max(TAIL, down))]);
}

interface RunSlice {
  box: Box;
  exact?: Box;
  /** The baseline of its letters, where that is known. */
  base?: Box;
  /** The whole run, because its letters could not be told apart. */
  wide?: true;
}

/** One box for a run and more copies of it than are told apart. */
function pileBox(all: readonly IndexedRun[]): RunSlice {
  const box = unionBox(all.map((run) => run.drawn ?? advanceBox(run)));
  return {
    box,
    ...(all.every((run) => run.drawn) ? { exact: box } : {}),
    wide: true,
  };
}

/** The content-space box of characters [from, to) of a run. */
function runSliceBox(
  page: PageIndex,
  run: IndexedRun,
  start: number,
  end: number,
  shaped: boolean,
): RunSlice | null {
  const chars = [...run.str];
  const [from, to] = wholeLetters(chars, start, end);
  if (run.charBoxes) {
    const boxes: Cell[] = [];
    for (let i = from; i < to; i++) {
      const b = run.charBoxes[i];
      if (b) boxes.push(b);
    }
    if (boxes.length > 0) {
      const exact = unionBox(boxes);
      const more = {
        exact,
        base: unionBox(boxes.map((b) => b.base)),
        ...(run.wide && { wide: run.wide }),
      };
      const { x0, x1, y0, y1 } = exact;
      // A mark that is a piece of text by itself has no width, and a box of no
      // width is no box: it stayed in the file until 2026-12-24.
      const x = x0 < x1 ? 0 : 0.5;
      const y = y0 < y1 ? 0 : 0.5;
      const box = { x0: x0 - x, y0: y0 - y, x1: x1 + x, y1: y1 + y };
      return { box: shaped ? withSigns(page, run, box) : box, ...more };
    }
    if (chars.slice(from, to).every(isSpace)) return null;
  }
  if (chars.slice(from, to).every(isSpace)) return null;
  const whole = run.drawn ?? advanceBox(run);
  return {
    box: shaped || SHAPED.test(run.str) ? withSigns(page, run, whole) : whole,
    ...(run.drawn ? { exact: run.drawn } : {}),
    wide: true,
  };
}

/**
 * Where a run is when there is no glyph to go by: along its advance, and two em
 * more for each mark. pdf.js counts no width for a glyph that holds one, and
 * "జూ" is one of 1.45 em.
 */
function advanceBox(run: IndexedRun): Box {
  const [a, b] = run.transform;
  const marks = [...run.str].filter((ch) => COMBINES.test(ch)).length;
  return boxAlong(run, 0, run.width / Math.hypot(a, b) + 2 * marks);
}

/** The box of a run's line from `u0` to `u1`, in ems from where it begins. */
function boxAlong({ transform }: IndexedRun, u0: number, u1: number): Box {
  const [a, b, c, d, e, f] = transform;
  const at = (u: number, v: number) => ({
    x: e + u * a + v * c,
    y: f + u * b + v * d,
  });
  const pts = [
    at(u0, DESCENT),
    at(u1, DESCENT),
    at(u0, ASCENT),
    at(u1, ASCENT),
  ];
  return {
    x0: Math.min(...pts.map((p) => p.x)),
    y0: Math.min(...pts.map((p) => p.y)),
    x1: Math.max(...pts.map((p) => p.x)),
    y1: Math.max(...pts.map((p) => p.y)),
  };
}

/** Which way a line goes on the displayed page; nothing for a level one. */
function directionOf(
  { transform: [a, b] }: IndexedRun,
  frame: ExportFrame,
): RedactionRect["runs"] {
  const from = contentToViewer(0, 0, frame);
  const to = contentToViewer(a, b, frame);
  const across = Math.abs(to.x - from.x);
  const up = Math.abs(to.y - from.y);
  // A scan is seldom straight: a degree or two is still level.
  if (up < across / 20) return undefined;
  return across < up / 20 ? "upright" : "slanted";
}

/** A content-space box as a redaction rectangle on the displayed page. */
export function contentBoxToRect(
  box: Box,
  frame: ExportFrame,
  page: number,
): RedactionRect {
  const corners = [
    contentToViewer(box.x0, box.y0, frame),
    contentToViewer(box.x1, box.y0, frame),
    contentToViewer(box.x0, box.y1, frame),
    contentToViewer(box.x1, box.y1, frame),
  ];
  const clampX = (v: number) => Math.max(0, Math.min(frame.width, v));
  const clampY = (v: number) => Math.max(0, Math.min(frame.height, v));
  const vx0 = clampX(Math.min(...corners.map((p) => p.x)));
  const vx1 = clampX(Math.max(...corners.map((p) => p.x)));
  const vy0 = clampY(Math.min(...corners.map((p) => p.y)));
  const vy1 = clampY(Math.max(...corners.map((p) => p.y)));
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    page,
    x: round(vx0),
    // Viewer y grows down from the top; a RedactionRect's y is its bottom edge.
    y: round(frame.height - vy1),
    width: round(vx1 - vx0),
    height: round(vy1 - vy0),
  };
}

/**
 * How far the end of a letter may hang over what follows, in ems: that of "ক্ত"
 * does, in the middle of "ডাক্তার" and after "শক্তি", and "స్సు" by 0.6. At
 * the end of a word a box goes that far, or to the next word.
 */
const HANG = 0.7;
/**
 * The most, in ems, that is between two letters of a word that is spaced out, or
 * whose signs hang: 0.73 in "నివసిస్తున్నారు" from Word.
 */
const SPREAD = 1;

/** The sides of a rect along a line that goes this way on the page, and across. */
function sidesOf(rect: RedactionRect, [dx, dy]: readonly [number, number]) {
  // The page's y goes down here, and a rect's y goes up.
  if (rect.runs === "upright")
    return dy < 0
      ? {
          from: rect.y,
          to: rect.y + rect.height,
          low: rect.x,
          size: rect.width,
        }
      : {
          from: -rect.y - rect.height,
          to: -rect.y,
          low: rect.x,
          size: rect.width,
        };
  return dx >= 0
    ? { from: rect.x, to: rect.x + rect.width, low: rect.y, size: rect.height }
    : {
        from: -rect.x - rect.width,
        to: -rect.x,
        low: rect.y,
        size: rect.height,
      };
}

/** Moves the end of a rect `by` on along its line. */
function lengthen(
  rect: RedactionRect,
  [dx, dy]: readonly [number, number],
  by: number,
): void {
  const long = Math.hypot(dx, dy) || 1;
  const x = rect.runs === "upright" ? 0 : (dx / long) * by;
  const y = rect.runs ? (-dy / long) * by : 0;
  rect.width += Math.abs(x);
  rect.height += Math.abs(y);
  if (x < 0) rect.x += x;
  if (y < 0) rect.y += y;
}

/**
 * Makes the boxes of a line meet where only a hanging letter is between them,
 * and lets the last one take such an end in, `room` ems long. `spread` is the
 * most that is between two of them, in ems, and `way` is where the line goes on
 * the page, an em long. (Until 2026-12-26 only of a level line.)
 */
function closeGaps(
  rects: RedactionRect[],
  way: readonly [number, number],
  room: number,
  spread: number,
): void {
  if (rects.length === 0) return;
  const em = Math.hypot(...way);
  let last = rects[0]!;
  // The boxes of a slanted line overlap each other.
  if (last.runs !== "slanted")
    for (const rect of rects.slice(1)) {
      const [a, b] = [sidesOf(last, way), sidesOf(rect, way)];
      const beside = Math.abs(b.low - a.low) < a.size / 2;
      const gap = b.from - a.to;
      if (beside && gap > 0 && gap < em * spread) lengthen(last, way, gap);
      // A mark may end before the letter that it is on.
      if (!beside || b.to > a.to) last = rect;
    }
  else last = rects[rects.length - 1]!;
  lengthen(last, way, room * em);
}

const lettersByWay = new WeakMap<PageIndex, Map<string, OnLine[]>>();

/**
 * Every letter of a page along a line that goes the way of `transform`, the
 * lowest line first. Kept for the page: a search looks at them for each match,
 * and a dense page has 15,000.
 */
function lettersAlong(page: PageIndex, transform: Mat): OnLine[] {
  let ways = lettersByWay.get(page);
  if (!ways) lettersByWay.set(page, (ways = new Map()));
  const long = Math.hypot(transform[0], transform[1]) || 1;
  const way = `${transform[0] / long} ${transform[1] / long}`;
  let letters = ways.get(way);
  if (!letters) {
    letters = page.runs
      .flatMap(({ charBoxes }) => charBoxes ?? [])
      .flatMap((cell) => (cell ? [lineAlong(transform, cell.base)] : []))
      .sort((a, b) => a.off - b.off);
    ways.set(way, letters);
  }
  return letters;
}

/** The first of `letters` that is above `off`. */
function firstFrom(letters: readonly OnLine[], off: number): number {
  let low = 0;
  let high = letters.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (letters[middle]!.off > off) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * How far the ink of a word that ends with character `i` may hang over the end
 * of its last piece, in ems: up to the next letter, and not at all when every
 * shape of that character has a width.
 */
function roomAfter(page: PageIndex, i: number, pieces: readonly Piece[]) {
  const run = page.runs[page.owner[i]!];
  const cell = run?.charBoxes?.[page.offset[i]!];
  if (!run || !cell?.hangs) return 0;
  const own = lineAlong(run.transform, cell.base);
  // The corner of an upright box on a slanted line is past its letter, and not
  // over what hangs there.
  const slanted = directionOf(run, page.frame) === "slanted";
  /** How far the boxes go already: that of an italic letter leans over. */
  let covered = own.to;
  for (const { base, box } of pieces) {
    const line = lineAlong(run.transform, base);
    if (!level(line, own)) continue;
    own.to = Math.max(own.to, line.to);
    covered = Math.max(
      covered,
      slanted ? own.to : lineAlong(run.transform, box).to,
    );
  }
  const em = Math.hypot(run.transform[0], run.transform[1]);
  // A little before the next letter, where its own ink may begin.
  const hair = em / 25;
  let room = HANG * em;
  const letters = lettersAlong(page, run.transform);
  let k = firstFrom(letters, own.off - em / 2);
  for (; k < letters.length && letters[k]!.off < own.off + em / 2; k++) {
    const { from, to } = letters[k]!;
    if (to > own.to + hair) room = Math.min(room, from - own.to - hair);
  }
  return Math.max(0, own.to + room - covered) / em;
}

/**
 * What is between two pieces of a slanted line where a letter hangs over it, as
 * {@link closeGaps} does it for one that is level.
 */
function slantedGaps(page: PageIndex, pieces: readonly Piece[]): Box[] {
  return pieces.slice(1).flatMap((piece, i) => {
    const { run, base } = pieces[i]!;
    if (directionOf(run, page.frame) !== "slanted") return [];
    const [a, b, , , e, f] = run.transform;
    const em = Math.hypot(a, b);
    const [own, next] = [base, piece.base].map((box) =>
      lineAlong(run.transform, box),
    );
    const gap = next!.from - own!.to;
    if (!level(own!, next!) || gap <= 0 || gap > SPREAD * em) return [];
    const begin = (e * a + f * b) / em;
    return [
      boxAlong(run, (own!.to - begin) / em, (next!.from - begin) / em),
    ].map((box) => withSigns(page, run, box));
  });
}

/**
 * What a box takes out that is only painted: nothing. The upright box around a
 * piece of a line that leans by 30 degrees has letters of the next words in it.
 */
const NO_LETTER: Box = { x0: 1, y0: 1, x1: 0, y1: 0 };

/** Scripts whose words end on the left. */
const LEFTWARD = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u;

/** A box on the page and the run whose line it is on. */
interface Piece {
  box: Box;
  base: Box;
  run: IndexedRun;
}

/** Nearer than this to the end of a letter, in ems, is a part of its word. */
const TOUCHES = 0.1;

/**
 * Letters that the file calls spaces and that touch each other, as one. By
 * itself each made the search look at every other one again, and a page may
 * have a thousand of them at one place.
 */
interface UnsaidPart extends OnLine {
  /** The highest of its letters beside the line, and `off` is the lowest. */
  top: number;
  box: Box;
  base: Box;
}

const clamp = (at: number, low: number, high: number) =>
  Math.max(low, Math.min(high, at));

function unsaidParts(letters: readonly UnsaidLetter[]): UnsaidPart[] {
  const sorted = [...letters].sort(
    (a, b) => a.line.turn - b.line.turn || a.line.off - b.line.off,
  );
  const out: UnsaidPart[] = [];
  let row: UnsaidLetter[] = [];
  const endRow = () => {
    let last: UnsaidPart | undefined;
    for (const { box, base, line } of row.sort(
      (a, b) => a.line.from - b.line.from,
    ))
      if (last && line.from < last.to + TOUCHES * line.em) {
        last.box = unionBox([last.box, box]);
        last.base = unionBox([last.base, base]);
        last.to = Math.max(last.to, line.to);
        last.off = Math.min(last.off, line.off);
        last.top = Math.max(last.top, line.off);
      } else out.push((last = { ...line, top: line.off, box, base }));
    row = [];
  };
  for (const letter of sorted) {
    if (row.length > 0 && !level(row[0]!.line, letter.line)) endRow();
    row.push(letter);
  }
  endRow();
  return out;
}

/**
 * The letters of the matched word that the file calls a space, each a piece of
 * its own. Word names "কো" on the first of its shapes and calls the others so.
 * Such a letter touches the one before it, or is between two of the match.
 */
function unsaidIn(page: PageIndex, pieces: readonly Piece[]): Piece[] {
  if (page.unsaid.length === 0) return [];
  const out = new Map<UnsaidPart, Piece>();
  const lines = pieces.map(({ base, run }) => lineAlong(run.transform, base));
  pieces.forEach(({ run }, i) => {
    const own = lines[i]!;
    const next = lines[i + 1];
    const near = TOUCHES * own.em;
    const until = next && level(next, own) ? next.from : -Infinity;
    for (const part of page.unsaid) {
      const middle = (part.from + part.to) / 2;
      if (
        ((middle > own.to - near && part.from < own.to + near) ||
          (middle > own.to && middle < until)) &&
        level({ ...part, off: clamp(own.off, part.off, part.top) }, own)
      )
        out.set(part, { box: part.box, base: part.base, run });
    }
  });
  return [...out.values()];
}

/** An accent that is a shape by itself may stand above the font's letters. */
const ACCENT_APART = /[\u0300-\u036f]/;

/** The boxes covering characters [start, end) of a page's text. */
function rectsFor(
  page: PageIndex,
  start: number,
  end: number,
): { rects: RedactionRect[]; wide: boolean } {
  const rects: RedactionRect[] = [];
  const pieces: Piece[] = [];
  let wide = false;
  /** Nothing says where a letter of it is, or how far it goes. */
  let loose = false;
  // Of the word, not of each letter: Writer calls the "দ" of "নদীর" a "+", and
  // the sign after it goes as far over that as over any letter.
  const said = page.text.slice(start, end);
  const shaped = SHAPED.test(said);
  const signs = shaped || ACCENT_APART.test(said);
  const add = (
    { box, run }: Pick<Piece, "box" | "run">,
    exact: Box | undefined,
  ): boolean => {
    const rect = scaledRect(
      contentBoxToRect(box, page.frame, page.page),
      page.unit,
    );
    if (exact) rect.exact = exact;
    const runs = directionOf(run, page.frame);
    if (runs) rect.runs = runs;
    if (rect.width <= 0 || rect.height <= 0) return false;
    const same = rects.some((r) =>
      (["x", "y", "width", "height"] as const).every(
        (side) => r[side] === rect[side],
      ),
    );
    if (!same) rects.push(rect);
    return true;
  };
  let i = start;
  while (i < end) {
    const run = page.owner[i]!;
    if (run < 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < end && page.owner[j] === run) j++;
    // `offset` counts code points within the run; [from, to) in those units.
    const from = page.offset[i]!;
    const to = page.offset[j - 1]! + 1;
    const whole = page.runs[run]!;
    const all = [whole, ...(whole.pile ?? []), ...whole.copies];
    const many = all.length > MANY;
    for (const drawn of many ? [whole] : all) {
      const slice = many
        ? pileBox(all)
        : runSliceBox(page, drawn, from, to, signs);
      if (!slice) continue;
      if (!add({ box: slice.box, run: drawn }, slice.exact)) continue;
      const box = slice.exact ?? slice.box;
      pieces.push({ box, base: slice.base ?? box, run: drawn });
      loose ||= !drawn.drawn;
      wide ||= slice.wide === true;
    }
    i = j;
  }
  const run = page.runs[page.owner.subarray(start, end).find((n) => n >= 0)!];
  if (run && shaped && !LEFTWARD.test(said)) {
    const [from, to] = [0, 1].map((n) =>
      contentToViewer(run.transform[0] * n, run.transform[1] * n, page.frame),
    );
    const way = [
      (to!.x - from!.x) * page.unit,
      (to!.y - from!.y) * page.unit,
    ] as const;
    const more = unsaidIn(page, pieces);
    for (const piece of more) {
      const signs = withSigns(page, piece.run, piece.box);
      const count = rects.length;
      add({ ...piece, box: signs }, piece.box);
      if (rects.length === count) continue;
      // In its place on the line, for the gaps on both sides of it.
      const own = rects.pop()!;
      const { from, low, size } = sidesOf(own, way);
      let at = rects.length;
      for (; at > 0; at--) {
        const before = sidesOf(rects[at - 1]!, way);
        if (before.from <= from && Math.abs(before.low - low) < size / 2) break;
      }
      rects.splice(at || count, 0, own);
    }
    closeGaps(
      rects,
      way,
      roomAfter(page, end - 1, [...pieces, ...more]),
      loose ? Infinity : SPREAD,
    );
    for (const box of slantedGaps(page, pieces)) add({ box, run }, NO_LETTER);
  }
  return { rects, wide };
}

const CONTEXT = 28;

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ");
}

/** A match in the text of a page: where its things are, and how it reads. */
interface Hit {
  kind: FoundKind;
  /** In the text as drawn, whole clusters of shapes. */
  start: number;
  end: number;
  /** The reading it was found in, and where. */
  in: PageReading;
  at: number;
  to: number;
  /** The text it was found for, when that is not what stands there. */
  text?: string;
  /** More of the line lies between its parts, and is covered with them. */
  wide?: true;
}

/** Characters [at, to) of a reading as a range of the text as drawn. */
function drawnRange(
  page: PageIndex,
  { thing }: PageReading,
  at: number,
  to: number,
): Pick<Hit, "start" | "end" | "wide"> | null {
  let start = Infinity;
  let end = -1;
  const own = new Set<number>();
  for (let i = at; i < to; i++) {
    const place = page.places[thing[i]!];
    if (!place) continue;
    own.add(thing[i]!);
    start = Math.min(start, place.start);
    end = Math.max(end, place.end);
  }
  if (start >= end) return null;
  const others = page.thing
    .subarray(start, end)
    .some((is) => is >= 0 && !own.has(is));
  return { start, end, ...(others ? { wide: true as const } : {}) };
}

/** What `look` finds in the readings of a page, each place once, in order. */
function hitsOn(
  page: PageIndex,
  readings: readonly (PageReading | undefined)[],
  look: (
    reading: PageReading,
  ) => Iterable<Pick<Hit, "kind" | "at" | "to" | "text">>,
): Hit[] {
  const hits: Hit[] = [];
  for (const reading of readings)
    for (const hit of reading ? look(reading) : []) {
      const range = drawnRange(page, reading!, hit.at, hit.to);
      if (range) hits.push({ ...hit, ...range, in: reading! });
    }
  // One that is a part of another is the same match, read in part.
  const places = hits.map((hit) => ({ hit, at: hit.start, to: hit.end }));
  return distinct(places).map(({ hit }) => hit);
}

function found(
  page: PageIndex,
  { kind, start, end, in: reading, at, to, text: said, wide: more }: Hit,
  match: SearchOptions,
): FoundText | null {
  const extra = page.offPage.find((o) => start >= o.start && end <= o.end);
  // The context is cut at the NUL either side, so it shows only the text
  // the match is in: the page's, or the one field's or comment's.
  const { text } = reading;
  // What is not page text stands at the end of both readings.
  const shift = text.length - page.text.length;
  const lo = extra ? extra.start + shift : 0;
  const firstExtra = page.offPage[0];
  const hi = extra
    ? extra.end + shift
    : firstExtra
      ? firstExtra.start - 1 + shift
      : text.length;
  const boxed = extra
    ? { rects: [extra.rect], wide: false }
    : rectsFor(page, start, end);
  const { rects } = boxed;
  const wide = boxed.wide || more;
  if (rects.length === 0) return null;
  return {
    key: `${page.page}:${start}:${end}`,
    kind,
    page: page.page,
    text: oneLine(said ?? text.slice(at, to)),
    before: oneLine(text.slice(Math.max(lo, at - CONTEXT), at)).replace(
      /^\u0000+/,
      "",
    ),
    after: oneLine(text.slice(to, Math.min(hi, to + CONTEXT))),
    rects,
    ...(extra ? { source: extra.source } : {}),
    match: { matchCase: match.matchCase, wholeWord: match.wholeWord },
    ...(wide ? { wide } : {}),
  };
}

/* ----------------------------- search ----------------------------- */

/**
 * How a detected item is matched where it is looked for again off the page:
 * as a whole word (a detected "jane@mail.test" is not in
 * "jane@mail.testing"), in any case (an address or an IBAN in capitals is
 * the same one).
 */
export const DETECT_MATCH: SearchOptions = {
  matchCase: false,
  wholeWord: true,
};

/**
 * Where a Find or Detect step stopped: the page and the offset in that
 * page's text of the first match it did NOT list. A step started `from` it
 * lists the next ones (audit redact-pdf#4: until 2026-11-22 a search past
 * {@link MAX_FOUND} said so, but nothing reached the matches after it).
 */
export interface FindCursor {
  page: number;
  offset: number;
}

/** One step of a search: up to {@link MAX_FOUND} matches, and where it stopped. */
export interface FindStep {
  matches: FoundText[];
  /** More matches follow; `next` is where. */
  capped: boolean;
  next?: FindCursor;
}

/** Is a match at `start` on `page` before the cursor? */
function beforeCursor(
  from: FindCursor | undefined,
  page: number,
  start: number,
): boolean {
  return (
    from !== undefined &&
    (page < from.page || (page === from.page && start < from.offset))
  );
}

export function findTextMatches(
  index: RedactTextIndex,
  query: string,
  options: SearchOptions,
  from?: FindCursor,
): FindStep {
  const look = lookFor(query, options);
  if (!look) return { matches: [], capped: false };
  const matches: FoundText[] = [];
  for (const page of index.pages) {
    if (from && page.page < from.page) continue;
    // The named reading before the drawn one: of two matches for the same
    // place, it says what is there.
    const readings = [page.named, page, page.back];
    for (const at of hitsOn(page, readings, (reading) =>
      look(reading).map((span: Span) => ({ kind: "search" as const, ...span })),
    )) {
      if (beforeCursor(from, page.page, at.start)) continue;
      const hit = found(page, at, options);
      if (!hit) continue;
      if (matches.length >= MAX_FOUND)
        return {
          matches,
          capped: true,
          next: { page: page.page, offset: at.start },
        };
      matches.push(hit);
    }
  }
  return { matches, capped: false };
}

/* ---------------------------- detection ---------------------------- */

/** The Luhn checksum every payment-card number carries. */
export function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** ISO 13616's mod-97 check: an IBAN, moved and lettered, leaves 1. */
export function ibanValid(raw: string): boolean {
  const iban = raw.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const moved = iban.slice(4) + iban.slice(0, 4);
  let rem = 0;
  for (const ch of moved) {
    const v = /\d/.test(ch) ? ch : String(ch.charCodeAt(0) - 55);
    for (const digit of v) rem = (rem * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return rem === 1;
}

const digitCount = (s: string) => s.replace(/\D/g, "").length;

/*
 * Digit runs are fenced on both sides so a pattern cannot match the middle
 * of a longer number: not preceded by a word character, a "+" or a digit
 * followed by a separator, and likewise after. That fence is what keeps a
 * phone pattern out of a 16-digit card number and an order reference.
 */
const FENCE_BEFORE = String.raw`(?<![\p{L}\p{N}_+\-/.]|\d[ .\-])`;
const FENCE_AFTER = String.raw`(?![\p{L}\p{N}_]|[ .\-/]\d)`;

const EMAIL = new RegExp(
  String.raw`(?<![\p{L}\p{N}._%+'\-])[\p{L}\p{N}._%+'\-]+@[\p{L}\p{N}\-]+(?:\.[\p{L}\p{N}\-]+)*\.\p{L}{2,}(?![\p{L}\p{N}\-])`,
  "gu",
);
const CARD = new RegExp(
  String.raw`${FENCE_BEFORE}\d(?:[ \-]?\d){12,18}${FENCE_AFTER}`,
  "gu",
);
const IBAN = new RegExp(
  String.raw`(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?(?![\p{L}\p{N}])`,
  "gu",
);
/** International: "+", a country code, then groups — 8 to 15 digits in all (E.164). */
const PHONE_INTL = new RegExp(
  String.raw`(?<![\p{L}\p{N}_+])\+\d{1,3}(?:[ .\-]?(?:\(\d{1,4}\)|\d{1,4})){2,6}${FENCE_AFTER}`,
  "gu",
);
/**
 * National: two to five digit groups, the first set off by a separator or
 * parentheses, 10 or 11 digits in all — "(415) 555-0132", "020 7946 0958",
 * "07700 900123". A bare run of digits is never a phone number here: an
 * order number, an account reference and a year all look like one.
 */
const PHONE_LOCAL = new RegExp(
  String.raw`${FENCE_BEFORE}(?:\(\d{2,5}\)[ .\-]?|\d{2,5}[ .\-])(?:\d{2,6}[ .\-]){0,3}\d{2,6}${FENCE_AFTER}`,
  "gu",
);
const MONTH =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?";
const DATE = [
  String.raw`\d{1,2}[/.\-]\d{1,2}[/.\-](?:\d{4}|\d{2})`,
  String.raw`\d{4}[/.\-]\d{1,2}[/.\-]\d{1,2}`,
  String.raw`\d{1,2}(?:st|nd|rd|th)?\s+${MONTH}\s*,?\s+\d{4}`,
  String.raw`${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?\s*,?\s+\d{4}`,
].join("|");
/** Only a date that follows a date-of-birth label; the date is what is boxed. */
const DOB = new RegExp(
  String.raw`(?<![\p{L}])(?:date\s+of\s+birth|birth\s*date|d\.?\s?o\.?\s?b\.?)(?![\p{L}])\s*[:\-–]?\s*(${DATE})(?![\p{N}])`,
  "giu",
);

export interface Detection {
  kind: PiiCategory;
  start: number;
  end: number;
}

/**
 * Every detection in `text`, for the categories asked for. Overlaps keep the
 * stronger evidence — a checksum beats a shape — in the order card, IBAN,
 * e-mail, date of birth, phone.
 */
export function detectInText(
  text: string,
  categories: readonly PiiCategory[],
): Detection[] {
  const want = new Set(categories);
  const out: Detection[] = [];
  const add = (kind: PiiCategory, start: number, end: number) => {
    if (out.some((d) => start < d.end && d.start < end)) return;
    out.push({ kind, start, end });
  };
  if (want.has("card")) {
    for (const m of text.matchAll(CARD)) {
      const digits = m[0].replace(/\D/g, "");
      if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) {
        add("card", m.index, m.index + m[0].length);
      }
    }
  }
  if (want.has("iban")) {
    for (const m of text.matchAll(IBAN)) {
      if (ibanValid(m[0])) add("iban", m.index, m.index + m[0].length);
    }
  }
  if (want.has("email")) {
    for (const m of text.matchAll(EMAIL)) {
      add("email", m.index, m.index + m[0].length);
    }
  }
  if (want.has("dob")) {
    for (const m of text.matchAll(DOB)) {
      const date = m[1]!;
      const at = m.index + m[0].length - date.length;
      add("dob", at, at + date.length);
    }
  }
  if (want.has("phone")) {
    for (const m of text.matchAll(PHONE_INTL)) {
      const n = digitCount(m[0]);
      if (n >= 8 && n <= 15) add("phone", m.index, m.index + m[0].length);
    }
    for (const m of text.matchAll(PHONE_LOCAL)) {
      const n = digitCount(m[0]);
      if (n >= 10 && n <= 11) add("phone", m.index, m.index + m[0].length);
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Every detected item, in page order, up to {@link MAX_FOUND}; `capped` when
 * there were more — the panel must say so, or a long document reads as fully
 * detected while its later pages were never reached — and `next` is where
 * a step started `from` it carries on.
 */
export function detectPersonalData(
  index: RedactTextIndex,
  categories: readonly PiiCategory[],
  from?: FindCursor,
): FindStep {
  const matches: FoundText[] = [];
  for (const page of index.pages) {
    if (from && page.page < from.page) continue;
    for (const at of hitsOn(page, [page.named, page], ({ text }) =>
      detectInText(text, categories).map((d) => ({
        kind: d.kind,
        at: d.start,
        to: d.end,
      })),
    )) {
      if (beforeCursor(from, page.page, at.start)) continue;
      const hit = found(page, at, DETECT_MATCH);
      if (!hit) continue;
      if (matches.length >= MAX_FOUND)
        return {
          matches,
          capped: true,
          next: { page: page.page, offset: at.start },
        };
      matches.push(hit);
    }
  }
  return { matches, capped: false };
}

/* --------------------------- past the cap --------------------------- */

/** What a Find or Detect asked: a query and how to match it, or categories. */
export type FindAsk =
  | { query: string; options: SearchOptions }
  | { categories: readonly PiiCategory[] };

/**
 * The next step of `ask`, from where the last one stopped, and the sentence
 * the panel says about it (audit redact-pdf#4). Here, not in the panel, so
 * the words ride the chunk Find already loads rather than the page.
 */
export function findMore(
  index: RedactTextIndex,
  ask: FindAsk,
  from: FindCursor,
): FindStep & { status: string } {
  const search = "query" in ask;
  const step = search
    ? findTextMatches(index, ask.query, ask.options, from)
    : detectPersonalData(index, ask.categories, from);
  const n = step.matches.length;
  const label = search ? `matches for “${ask.query.trim()}”` : "items";
  const last = step.matches[n - 1]?.page ?? from.page;
  return {
    ...step,
    status: step.next
      ? `${n} more ${label} found from page ${from.page} (up to page ${last}) and added to the list below. There are more after them.`
      : `${n} more ${label} found from page ${from.page} and added to the list below. That is all of them.`,
  };
}
