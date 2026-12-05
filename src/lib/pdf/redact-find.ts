import type { PDFDict as PdfDictT, PDFObject, PDFPage } from "pdf-lib";
import { loadPdf } from "./engine";
import { loadPdfLib } from "./pdf-lib";
import { viewerFrame } from "./page-frame";
import { contentToViewer, type ExportFrame } from "./editor/geometry";
import {
  allGlyphs,
  analyzePage,
  insideRun,
  type Box,
  type Mat,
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
 * exactly the matched glyphs and not their neighbours. Where they cannot be
 * lined up (a font whose characters pdf.js and the content stream count
 * differently), the box is the matched share of the run's width.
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
}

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

interface PageGlyph {
  cx: number;
  cy: number;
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
    for (const g of allGlyphs(analysis)) {
      const glyph = g.show.glyphs[g.index]!;
      out.push({
        cx: glyph.cx,
        cy: glyph.cy,
        box: glyph.box,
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

/**
 * Line a run's characters up with the glyphs inside it, ignoring white
 * space on both sides (pdf.js writes a space where it sees a gap, which the
 * page may not draw as a glyph). Null when the two do not agree exactly.
 */
function charBoxesFor(
  run: Omit<IndexedRun, "charBoxes">,
  glyphs: readonly PageGlyph[] | null,
): (Box | null)[] | null {
  if (!glyphs) return null;
  const geometry = { transform: run.transform, width: run.width };
  const inside = glyphs.filter((g) => insideRun(geometry, g.cx, g.cy));
  const glyphChars: { ch: string; box: Box }[] = [];
  for (const g of inside) {
    for (const ch of g.chars) {
      if (!isSpace(ch)) glyphChars.push({ ch, box: g.box });
    }
  }
  const strChars: number[] = [];
  [...run.str].forEach((ch, i) => {
    if (!isSpace(ch)) strChars.push(i);
  });
  if (strChars.length !== glyphChars.length || strChars.length === 0) {
    return null;
  }
  const chars = [...run.str];
  const boxes: (Box | null)[] = chars.map(() => null);
  for (let k = 0; k < strChars.length; k++) {
    const i = strChars[k]!;
    if (chars[i]!.normalize("NFKC") !== glyphChars[k]!.ch.normalize("NFKC")) {
      return null;
    }
    boxes[i] = glyphChars[k]!.box;
  }
  return boxes;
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

  items.forEach((pageItems, i) => {
    const pdfPage = pdfPages[i];
    if (!pdfPage) return;
    const frame = viewerFrame(pdfPage);
    let glyphs: PageGlyph[] | null | undefined;
    const runs: IndexedRun[] = [];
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
        width > 0 &&
        Math.hypot(transform[0], transform[1]) > 0
      ) {
        if (glyphs === undefined) glyphs = pageGlyphs(lib, pdfPage);
        const base = { str, transform, width };
        const charBoxes = charBoxesFor(base, glyphs);
        if (charBoxes) placement.glyphs++;
        else placement.estimated++;
        runs.push({ ...base, charBoxes });
        push(str, runs.length - 1);
      } else if (str.length > 0) {
        push(str, -1);
      }
      if (item.hasEOL === true) push("\n", -1);
    }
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
        rect,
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

/** The content-space box of characters [from, to) of a run. */
function runSliceBox(run: IndexedRun, from: number, to: number): Box | null {
  const chars = [...run.str];
  if (run.charBoxes) {
    const boxes: Box[] = [];
    for (let i = from; i < to; i++) {
      const b = run.charBoxes[i];
      if (b) boxes.push(b);
    }
    if (boxes.length > 0) return unionBox(boxes);
    if (chars.slice(from, to).every(isSpace)) return null;
  }
  if (chars.slice(from, to).every(isSpace)) return null;
  // Estimated: the matched share of the run's advance.
  const [a, b, c, d, e, f] = run.transform;
  const along = run.width / Math.hypot(a, b);
  const u0 = (from / chars.length) * along;
  const u1 = (to / chars.length) * along;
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
): RedactionRect[] {
  const out: RedactionRect[] = [];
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
    const box = runSliceBox(page.runs[run]!, from, to);
    if (box) {
      const rect = contentBoxToRect(box, page.frame, page.page);
      if (rect.width > 0 && rect.height > 0) out.push(rect);
    }
    i = j;
  }
  return out;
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
  const rects = extra ? [extra.rect] : rectsFor(page, start, end);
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
