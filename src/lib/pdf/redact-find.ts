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
import type { RedactionRect } from "./redact-defaults";
import { extractPdfTextItems, type PdfTextReader } from "./text";
import { loadPdfjs } from "./pdfjs";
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

interface IndexedRun {
  str: string;
  transform: Mat;
  width: number;
  /** Per character of `str`: the content-space box of its glyph, or null. */
  charBoxes: (Box | null)[] | null;
  /** The content-space box of all its glyphs, or null when none was found. */
  drawn: Box | null;
  /** The same text drawn again next to the same place. */
  copies: IndexedRun[];
  /** More of them, in one list for all, when there are more than {@link MANY}. */
  pile?: Set<IndexedRun>;
}

/**
 * No writer draws a line this often to make it heavy. Of more copies than this
 * not every one is boxed by itself: all of them get one box, whole.
 */
const MANY = 60;

type RunPlace = Pick<IndexedRun, "str" | "transform" | "width">;

interface PageIndex {
  /** 1-based. */
  page: number;
  text: string;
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

/** A document's text, indexed for search. */
export interface RedactTextIndex {
  pageCount: number;
  pages: PageIndex[];
  /** 1-based pages with no selectable text at all (scans, blank pages). */
  pagesWithoutText: number[];
  notSearched: NotSearched;
  /** Runs whose boxes come from their glyphs / from a share of their width. */
  placement: { glyphs: number; estimated: number };
}

/** pdf.js's placement of a run's vertical extent, as Edit PDF uses it. */
const DESCENT = -0.22;
const ASCENT = 0.92;

const isSpace = (ch: string) => /\s/u.test(ch);

interface PageGlyph extends Pick<ShownGlyph, "seen"> {
  box: Box;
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
      const box = unionBox(glyphs.map((glyph) => glyph.box));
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
 * draw as a glyph). Null when the two do not agree exactly.
 */
function charBoxesFor(
  str: string,
  glyphs: readonly PageGlyph[],
): (Box | null)[] | null {
  const drawn = glyphs.flatMap((g) => comparable(g.chars, () => g.box));
  const read = comparable(str, (i) => i);
  if (read.length !== drawn.length || read.length === 0) return null;
  const boxes: (Box | null)[] = [...str].map(() => null);
  for (let k = 0; k < read.length; k++) {
    const { ch, from } = read[k]!;
    if (ch !== drawn[k]!.ch) return null;
    const before = boxes[from];
    const box = drawn[k]!.from;
    boxes[from] = before ? unionBox([before, box]) : box;
  }
  return boxes;
}

interface Spelling {
  glyphs: readonly PageGlyph[];
  boxes: (Box | null)[];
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
  const offPageTexts = pdfPages.map((page) => pageOffPageTexts(lib, page));
  const placement = { glyphs: 0, estimated: 0 };

  items.forEach(({ drawn: pageItems }, i) => {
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
    const push = (chars: string, run: number) => {
      [...chars].forEach((ch, k) => {
        text += ch;
        // One entry per UTF-16 unit, so indexes match `text`.
        for (let u = 0; u < ch.length; u++) {
          owner.push(run);
          offset.push(run < 0 ? -1 : k);
        }
      });
    };
    for (const item of pageItems) {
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
          if (of !== n && n > 0 && first[n - 1] !== of - 1) push("\n", -1);
        };
        const place = [width, ...transform, str].join(" ");
        const again = width > 0 ? drawnAt.get(place) : undefined;
        if (again !== undefined) {
          begin(first[again]!);
          runs.push(runs[again]!);
          own.push(own[again]!);
          spelt.push(spelt[again]!);
          push(str, n);
          if (item.hasEOL === true) push("\n", -1);
          continue;
        }
        drawnAt.set(place, n);
        glyphsOf ??= glyphsByRun(pageGlyphs(lib, pdfPage) ?? [], (g) => g.seen);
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
        push(str, n);
      } else if (str.length > 0) {
        push(str, -1);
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
      }
      placement[run.charBoxes ? "glyphs" : "estimated"]++;
    });
    if (text.trim().length === 0) pagesWithoutText.push(i + 1);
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
    pages.push({
      page: i + 1,
      text,
      owner: Int32Array.from(owner),
      offset: Int32Array.from(offset),
      runs,
      frame,
      unit,
      offPage,
    });
  });
  return { pageCount, pages, pagesWithoutText, notSearched, placement };
}

/* ----------------------------- boxes ----------------------------- */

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

interface RunSlice {
  box: Box;
  exact?: Box;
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
  run: IndexedRun,
  start: number,
  end: number,
): RunSlice | null {
  const chars = [...run.str];
  const [from, to] = wholeLetters(chars, start, end);
  if (run.charBoxes) {
    const boxes: Box[] = [];
    for (let i = from; i < to; i++) {
      const b = run.charBoxes[i];
      if (b) boxes.push(b);
    }
    if (boxes.length > 0) {
      const exact = unionBox(boxes);
      const { x0, x1, y0, y1 } = exact;
      // A mark that is a piece of text by itself has no width, and a box of no
      // width is no box: it stayed in the file until 2026-12-24.
      const x = x0 < x1 ? 0 : 0.5;
      const y = y0 < y1 ? 0 : 0.5;
      const box = { x0: x0 - x, y0: y0 - y, x1: x1 + x, y1: y1 + y };
      return { box, exact };
    }
    if (chars.slice(from, to).every(isSpace)) return null;
  }
  if (chars.slice(from, to).every(isSpace)) return null;
  if (run.drawn) return { box: run.drawn, exact: run.drawn, wide: true };
  return { box: advanceBox(run), wide: true };
}

/**
 * Where a run is when there is no glyph to go by: along its advance, and an em
 * more for each mark, because pdf.js counts no width for those.
 */
function advanceBox(run: IndexedRun): Box {
  const [a, b, c, d, e, f] = run.transform;
  const marks = [...run.str].filter((ch) => COMBINES.test(ch)).length;
  const u0 = 0;
  const u1 = run.width / Math.hypot(a, b) + marks;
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

/** The boxes covering characters [start, end) of a page's text. */
function rectsFor(
  page: PageIndex,
  start: number,
  end: number,
): { rects: RedactionRect[]; wide: boolean } {
  const rects: RedactionRect[] = [];
  let wide = false;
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
      const slice = many ? pileBox(all) : runSliceBox(drawn, from, to);
      if (!slice) continue;
      const rect = scaledRect(
        contentBoxToRect(slice.box, page.frame, page.page),
        page.unit,
      );
      if (slice.exact) rect.exact = slice.exact;
      const runs = directionOf(drawn, page.frame);
      if (runs) rect.runs = runs;
      if (rect.width <= 0 || rect.height <= 0) continue;
      wide ||= slice.wide === true;
      const same = rects.some((r) =>
        (["x", "y", "width", "height"] as const).every(
          (side) => r[side] === rect[side],
        ),
      );
      if (!same) rects.push(rect);
    }
    i = j;
  }
  return { rects, wide };
}

const CONTEXT = 28;

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ");
}

function found(
  page: PageIndex,
  kind: FoundKind,
  start: number,
  end: number,
  match: SearchOptions,
): FoundText | null {
  const extra = page.offPage.find((o) => start >= o.start && end <= o.end);
  // The context is cut at the NUL either side, so it shows only the text
  // the match is in: the page's, or the one field's or comment's.
  const lo = extra?.start ?? 0;
  const firstExtra = page.offPage[0];
  const hi =
    extra?.end ?? (firstExtra ? firstExtra.start - 1 : page.text.length);
  const { rects, wide } = extra
    ? { rects: [extra.rect], wide: false }
    : rectsFor(page, start, end);
  if (rects.length === 0) return null;
  return {
    key: `${page.page}:${start}:${end}`,
    kind,
    page: page.page,
    text: oneLine(page.text.slice(start, end)),
    before: oneLine(
      page.text.slice(Math.max(lo, start - CONTEXT), start),
    ).replace(/^\u0000+/, ""),
    after: oneLine(page.text.slice(end, Math.min(hi, end + CONTEXT))),
    rects,
    ...(extra ? { source: extra.source } : {}),
    match: { matchCase: match.matchCase, wholeWord: match.wholeWord },
    ...(wide ? { wide } : {}),
  };
}

/* ----------------------------- search ----------------------------- */

export interface SearchOptions {
  matchCase: boolean;
  wholeWord: boolean;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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

/** The five characters XML escapes, and every form it may write each in. */
const XML_FORMS: Record<string, string> = {
  "&": "&|&amp;|&#0*38;|&#[xX]0*26;",
  "<": "<|&lt;|&#0*60;|&#[xX]0*3[cC];",
  ">": ">|&gt;|&#0*62;|&#[xX]0*3[eE];",
  "'": "'|&apos;|&#0*39;|&#[xX]0*27;",
  '"': '"|&quot;|&#0*34;|&#[xX]0*22;',
};

function escapeXmlWord(word: string): string {
  return [...word]
    .map((ch) => {
      const forms = XML_FORMS[ch];
      return forms ? `(?:${forms})` : escapeRegExp(ch);
    })
    .join("");
}

/**
 * The pattern a search runs: literal, white space matching any run of it.
 * With `xml`, each character XML escapes also matches its escaped forms, for
 * searching the raw text of an XMP packet.
 */
export function searchPattern(
  query: string,
  { matchCase, wholeWord }: SearchOptions,
  { xml = false }: { xml?: boolean } = {},
): RegExp | null {
  const words = query.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return null;
  const body = words.map(xml ? escapeXmlWord : escapeRegExp).join("\\s+");
  const source = wholeWord
    ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`
    : body;
  return new RegExp(source, matchCase ? "gu" : "giu");
}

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
  const pattern = searchPattern(query, options);
  if (!pattern) return { matches: [], capped: false };
  const matches: FoundText[] = [];
  for (const page of index.pages) {
    if (from && page.page < from.page) continue;
    for (const m of page.text.matchAll(pattern)) {
      if (m[0].length === 0 || beforeCursor(from, page.page, m.index)) continue;
      const hit = found(
        page,
        "search",
        m.index,
        m.index + m[0].length,
        options,
      );
      if (!hit) continue;
      if (matches.length >= MAX_FOUND)
        return {
          matches,
          capped: true,
          next: { page: page.page, offset: m.index },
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
    for (const d of detectInText(page.text, categories)) {
      if (beforeCursor(from, page.page, d.start)) continue;
      const hit = found(page, d.kind, d.start, d.end, DETECT_MATCH);
      if (!hit) continue;
      if (matches.length >= MAX_FOUND)
        return {
          matches,
          capped: true,
          next: { page: page.page, offset: d.start },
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
