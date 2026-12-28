import type {
  PDFDict,
  PDFDocument,
  PDFFont,
  PDFName,
  PDFObject,
  PDFPage,
  PDFRef,
  PDFStream,
} from "pdf-lib";
import { PdfEngineError } from "../engine";
import type { PdfLibModule } from "../pdf-lib";
import { nameOf } from "../pdf-names";
import { twinOf } from "../alike-letters";
import type { embedDrawingFont } from "../unicode-font";
import type { ParagraphPlan, ParagraphRequest } from "./paragraph-export";
import {
  asciiBytes,
  hexString,
  num,
  spliceOps,
  type OpReplacement,
} from "./content-stream";
import { openedAround, silenced, type TouchedContent } from "./marked-content";
import {
  allGlyphs,
  allLetters,
  analyzePage,
  apply,
  boxOf,
  boxesOverlap,
  glyphsInRun,
  invert,
  isVisibleShow,
  mul,
  type Box,
  type FormUse,
  type GlyphRef,
  type ImageUse,
  type Mat,
  type RunGeometry,
  type StreamAnalysis,
  type TextShow,
} from "./page-content";
import {
  streamBytes,
  substituteFor,
  type FontInfo,
  type SubstituteStyle,
} from "./pdf-fonts";
import { pushLines, writtenWidth } from "./line-push";
import type { RestOfLine, TextSetting } from "./model";
import { ownFontCovers, substituteLabel } from "./runs";
import { shapedRefusal } from "./shaped-runs";
import { needsUnicodeFace, standardFontKey } from "./text";

/**
 * Edit text and Redact, for real: the original glyphs are REMOVED from the
 * page's content stream, not covered.
 *
 * Each text-showing operator that painted a removed glyph is rewritten as a
 * `TJ` that keeps its other glyphs and replaces each removed span with the
 * number that advances the text position by exactly the span's width — so
 * the glyphs after it, in the same operator and in later ones on the line,
 * land where they always did. Every operator that painted nothing removed is
 * copied as the bytes it was (`spliceOps`).
 *
 * Redact also rewrites the pixels of every image under a box (a copy of the
 * image, so a picture used elsewhere is untouched there), removes the
 * annotations under it, and follows Form XObjects one level deep. What it
 * cannot do safely it REFUSES with a message, because a redaction that
 * silently leaves the text in the file is the defect this exists to prevent.
 */

export type RedactFill = "black" | "white";

/**
 * How much further than the editor said a line may go, points: its widths and
 * these differ by a hair, and what it called room must be room here.
 */
const ROOM_SLACK = 3;

export interface RetextRequest {
  id: string;
  run: RunGeometry;
  /** The replacement: drawn where the run began. Empty removes the run. */
  text: string;
  /** The rest of its line, which longer words move along (`line-push.ts`). */
  line?: RestOfLine;
  /** `text` is a whole paragraph's (`paragraph-export.ts`), `run` its first. */
  paragraph?: ParagraphRequest;
}

export interface RedactRequest {
  id: string;
  /** User-space box. */
  box: Box;
  fill: RedactFill;
  /**
   * The box around the cells of the letters to take out, whole: a letter goes
   * when its middle is in it, and one beside them that only leans into it
   * stays. Without this every letter that meets `box` goes.
   */
  exact?: Box;
}

/**
 * Does the request take `letter` away? An exact one takes what has its middle in it:
 * in "AV" the cells of the two overlap, and to find "A" is not to ask for the
 * "V", which stands outside the black box and was gone all the same.
 */
function takes(
  { box, exact }: RedactRequest,
  letter: readonly GlyphRef[],
): boolean {
  const cells = letter.map((g) => g.show.glyphs[g.index]!.box);
  if (!exact) return cells.some((cell) => boxesOverlap(box, cell));
  // A mark of no width is a line at the edge of its letter, and the letter
  // decides for it.
  const wide = cells.filter((c) => c.x0 < c.x1 && c.y0 < c.y1);
  return (wide.length > 0 ? wide : cells).some(({ x0, x1, y0, y1 }) => {
    const x = (x0 + x1) / 2;
    const y = (y0 + y1) / 2;
    return exact.x0 <= x && x <= exact.x1 && exact.y0 <= y && y <= exact.y1;
  });
}

/** Decode a JPEG to RGBA pixels (the browser's codec; injected in tests). */
export type JpegDecoder = (
  bytes: Uint8Array,
) => Promise<{ width: number; height: number; data: Uint8ClampedArray }>;

export interface ContentEditOptions {
  decodeJpeg?: JpegDecoder | null;
  /**
   * Embeds the face a replacement run is drawn in when its own font lacks a
   * character. Edit PDF passes `embedDrawingFont`; a caller that only
   * redacts passes nothing, because a redaction draws no text — and so its
   * tool page does not claim the mid-run font download that drawing text in
   * another script needs (`offline-answer.test.ts` follows the reference).
   */
  embedFont?: typeof embedDrawingFont;
}

/** What the replacement for one run was drawn with. */
export interface RetextOutcome {
  id: string;
  /** "own": the run's own font object; otherwise the face substituted. */
  font: "own" | string;
  removedGlyphs: number;
}

export interface PageEditOutcome {
  retext: RetextOutcome[];
  removedGlyphs: number;
  imagesRedacted: number;
  annotationsRemoved: number;
  /** For {@link silenceStructure}, once every page is done. */
  touched: TouchedContent;
}

/* ------------------------------ fonts ------------------------------ */

/** Everything the editor needs to show and later write one run. */
export interface RunDescription {
  glyphCount: number;
  /** The glyph whose font, size and colour the run is written in. */
  lead: GlyphRef | null;
  /**
   * Where its glyphs begin and end along its baseline, in points from the
   * run's origin. Not `width`: pdf.js counts none for the marks of Bengali
   * and like scripts. Null when it has no glyphs.
   */
  span: [number, number] | null;
  /** How wide what is written in its place is. Null when it has no glyphs. */
  setting: TextSetting | null;
  visible: boolean;
  /** Painted with an invisible render mode (an OCR text layer), or clear. */
  invisible: boolean;
  font: FontInfo | null;
  /** The font's name, for the "font substituted" note. */
  fontName: string;
  /**
   * The characters the run's own font can write back, each with the code the
   * export writes it with. Empty when the font cannot be written in.
   */
  codes: ReadonlyMap<string, number>;
  /** The characters of `codes`: what the editor promises is what is written. */
  ownChars: string;
  substitute: SubstituteStyle;
  /** `#rrggbb`, or null when the colour is not a device colour. */
  color: string | null;
  /** How opaque the replacement is written: as the page draws the run, 0 to 1. */
  opacity: number;
  /** In a Form XObject rather than the page's own stream. */
  inForm: boolean;
  /** A reason this run cannot be edited, or null. */
  refusal: string | null;
}

/** Codes drawn → how many times, in the order first drawn. */
type DrawnCodes = Map<number, number>;

/**
 * The codes drawn in each font, visibly: known to have a glyph, and to look
 * the way the page looks.
 */
export function observedCodes(
  glyphs: Iterable<GlyphRef>,
): Map<FontInfo, DrawnCodes> {
  const seen = new Map<FontInfo, DrawnCodes>();
  for (const g of glyphs) {
    const font = g.show.font;
    if (!font || !isVisibleShow(g.show)) continue;
    let drawn = seen.get(font);
    if (!drawn) seen.set(font, (drawn = new Map()));
    const { code } = g.show.glyphs[g.index]!;
    drawn.set(code, (drawn.get(code) ?? 0) + 1);
  }
  return seen;
}

/**
 * The scripts a line can be written in one code after another: each letter
 * has a shape of its own and stands to the right of the one before it.
 * `Common` is digits, punctuation and symbols, `Inherited` the accents typed
 * after a letter, `Co` a symbol font's own characters.
 *
 * Every other script is left out on purpose. In Bengali, Hindi, Tamil, Thai
 * or Arabic the shape and place of a letter depend on its neighbours; Hebrew
 * and Arabic run right to left. This path does neither, and a file's table
 * does not even say which letter a shape is: Word labels the shapes of a
 * Bengali syllable in typing order, though it draws them in another. Such a
 * line goes to `embedDrawingFont`, which shapes it or refuses it.
 */
const ONE_SHAPE_PER_LETTER =
  /^(?![\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff])[\p{Script=Common}\p{Script=Inherited}\p{Co}\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Georgian}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\p{Script=Hangul}\p{Script=Ethiopic}\p{Script=Cherokee}\p{Script=Canadian_Aboriginal}]$/u;

/**
 * Every character `font` can write, with the code to write it with: the ONE
 * answer to both "does the font have this character" and "which bytes".
 *
 * The code comes from the codes drawn on the page, not from the font's table.
 * A table may give one character to several codes, and Word's gives the space
 * to code 0 as well, the "no such letter" shape. The advance follows the
 * code, since a viewer looks it up by the code written.
 *
 * When two drawn codes stand for one character, the one the edited run draws
 * most wins, then the one the page draws most, then the one drawn first.
 * Unless their widths differ: then they are two shapes, the table is wrong
 * about one of them (a copy made by Ghostscript calls the "fi" shape "o"),
 * and nothing here says which. That character is not offered. The space is
 * the exception: lines of words draw the real one far more often than a
 * shape mislabelled a space, which Word leaves in Bengali and Tamil files.
 *
 * Only a complete font also offers characters the page does not draw, and
 * only those come from the table.
 */
export function writableCodes(
  font: FontInfo,
  onPage: DrawnCodes = new Map(),
  inRun: DrawnCodes = new Map(),
): Map<string, number> {
  const codes = new Map<string, number>();
  const twoShapes = new Set<string>();
  for (const [code, count] of onPage) {
    const ch = font.unicode(code);
    if (!ch || !ONE_SHAPE_PER_LETTER.test(ch)) continue;
    const rival = codes.get(ch);
    if (rival !== undefined) {
      const differ = Math.abs(font.width(code) - font.width(rival));
      if (differ > 0.001 && ch !== " ") twoShapes.add(ch);
      const lead = (inRun.get(code) ?? 0) - (inRun.get(rival) ?? 0);
      if (lead < 0 || (lead === 0 && count <= onPage.get(rival)!)) continue;
    }
    codes.set(ch, code);
  }
  if (!font.subset && !font.type3) {
    // A complete (or viewer-supplied) font draws every code its encoding
    // maps; probe the printable Latin range through its table.
    for (let cp = 0x20; cp <= 0x24f; cp++) {
      const ch = String.fromCodePoint(cp);
      const code = codes.has(ch) ? undefined : font.encodeChar(ch);
      if (code !== undefined) codes.set(ch, code);
    }
  }
  for (const ch of twoShapes) codes.delete(ch);
  // One drawing for two letters: `ownText` says which one was typed.
  for (const [ch, code] of [...codes]) {
    const twin = twinOf(ch);
    if (twin && !codes.has(twin)) codes.set(twin, code);
  }
  return codes;
}

/**
 * The operators that show `text` in the codes of `font`. `apart(i)` is how far
 * the pen goes before letter `i`, in the numbers of a `TJ`. A letter that the
 * font has under the name of another (`../same-drawing`) gets its own beside it.
 */
export function ownText(
  font: FontInfo,
  codes: ReadonlyMap<string, number>,
  text: string,
  apart: (i: number) => string | null = () => null,
): string {
  const out: string[] = [];
  let parts: string[] = [];
  let bytes: number[] = [];
  const show = () => {
    if (bytes.length > 0) parts.push(hexString(bytes));
    if (parts.length > 0)
      out.push(
        parts.length === 1 && bytes.length > 0
          ? `${parts[0]} Tj`
          : `[${parts.join(" ")}] TJ`,
      );
    parts = [];
    bytes = [];
  };
  [...text].forEach((ch, i) => {
    const code = codes.get(ch)!;
    const by = apart(i);
    if (by !== null) {
      if (bytes.length > 0) parts.push(hexString(bytes));
      parts.push(by);
      bytes = [];
    }
    const other = twinOf(ch) !== undefined && font.unicode(code) !== ch;
    if (other) {
      show();
      const says = ch.charCodeAt(0).toString(16).padStart(4, "0");
      out.push(`/Span <</ActualText <feff${says}>>> BDC`);
    }
    bytes.push(...font.codeBytes(code));
    if (other) {
      show();
      out.push("EMC");
    }
  });
  show();
  return out.join(" ");
}

/** The operators that set the colour a glyph is drawn in. */
export function fillOps({ show, form }: GlyphRef): string {
  if (form === null && show.fill.ops) return show.fill.ops;
  const { hex } = show.fill;
  if (!hex) return "0 g";
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return `${num(c[0]!)} ${num(c[1]!)} ${num(c[2]!)} rg`;
}

/**
 * The operator that makes text as see-through as `show`, or nothing for text
 * that is opaque, and for text under a soft mask or a blend mode, which a
 * number cannot say.
 */
export function opacityOps(page: PDFPage, { alpha }: TextShow): string {
  if (alpha === null || alpha >= 1) return "";
  const state = page.doc.context.obj({ Type: "ExtGState", ca: alpha });
  return `${page.node.newExtGState("EditGS", state).toString()} gs `;
}

function fontLabel(font: FontInfo | null): string {
  // Only a Type 3 font has no name of its own, but its descriptor may.
  const name =
    font?.baseFont ||
    (font?.type3 && font.itemName !== "Type3"
      ? font.itemName.replace(/^[A-Z]{6}\+/, "")
      : "");
  return name?.replace(/[,_-]+/g, " ").trim() || "an unnamed font";
}

/** How far along `run`'s baseline a point of the page is, in points. */
function along({ transform: [a, b, , , e, f] }: RunGeometry) {
  const size = Math.hypot(a, b) || 1;
  return ({ x, y }: { x: number; y: number }) =>
    ((x - e) * a + (y - f) * b) / size;
}

/** The pen of a glyph on the page: where it is drawn from. */
const penOf = ({ show, index }: GlyphRef) =>
  apply(mul(show.glyphs[index]!.tm, show.ctm), 0, 0);

/**
 * `lead`'s text matrix, moved to where the line begins: at the glyph that is
 * first ALONG the line. Not the first in the file: a replacement is written
 * after the rest of the page, so on a line made longer once before, Word's old
 * closing space comes first in the file and stands in the middle of the line.
 * The next change was drawn from there, and off the page (2026-12-24).
 */
function startOf(
  glyphs: readonly GlyphRef[],
  lead: GlyphRef,
  run: RunGeometry,
): Mat {
  const place = along(run);
  // A mark may start a hair before the letter it is drawn on.
  const letters = glyphs.filter((g) => !g.show.glyphs[g.index]!.on);
  const pens = letters.map(penOf);
  const start = pens.reduce((p, q) => (place(q) < place(p) ? q : p));
  const { ctm, glyphs: shown } = lead.show;
  const back = invert(ctm);
  const [a, b, c, d, e, f] = shown[lead.index]!.tm;
  if (!back) return [a, b, c, d, e, f];
  const at = apply(back, start.x, start.y);
  return [a, b, c, d, at.x, at.y];
}

/** `tm` moved `by` points of the page along the baseline of `run`. */
function movedAlong(
  [a, b, c, d, e, f]: Mat,
  ctm: Mat,
  { transform: [x, y] }: RunGeometry,
  by: number,
): Mat {
  const back = invert(ctm);
  if (!back) return [a, b, c, d, e, f];
  const size = Math.hypot(x, y) || 1;
  const at = apply(ctm, e, f);
  const to = apply(back, at.x + (by * x) / size, at.y + (by * y) / size);
  return [a, b, c, d, to.x, to.y];
}

function spanOf(
  glyphs: readonly GlyphRef[],
  run: RunGeometry,
): [number, number] | null {
  if (glyphs.length === 0) return null;
  const place = along(run);
  const ends = glyphs.flatMap((g) => {
    const { cx, cy } = g.show.glyphs[g.index]!;
    const pen = place(penOf(g));
    const centre = place({ x: cx, y: cy });
    return [pen, 2 * centre - pen];
  });
  return [Math.min(...ends), Math.max(...ends)];
}

/** What a unit of text space is on the page, along `dx, dy`, for a glyph. */
function unitAlong({ show, index }: GlyphRef, dx: number, dy: number): number {
  const [a, b] = mul(show.glyphs[index]!.tm, show.ctm);
  return a * dx + b * dy;
}

/** The numbers `applyContentEdits` writes a replacement for `lead` with. */
function settingOf(
  lead: GlyphRef,
  { transform: [a, b] }: RunGeometry,
  codes: ReadonlyMap<string, number>,
): TextSetting {
  const { font, fs, tc, tw, th } = lead.show;
  const size = Math.hypot(a, b) || 1;
  const unit = th * unitAlong(lead, a / size, b / size);
  const widths = [...codes.values()].map((code) => {
    const bytes = font!.codeBytes(code);
    const word = bytes.length === 1 && bytes[0] === 32 ? tw : 0;
    return (font!.width(code) * fs + tc + word) * unit;
  });
  const set = {
    size: fs * unit * (font?.own()?.em ?? 1),
    letter: tc * unit,
    word: tw * unit,
  };
  const space = widths[[...codes.keys()].indexOf(" ")];
  return {
    ...set,
    space: space ?? 0.25 * set.size + set.letter + set.word,
    widths,
  };
}

/** Describe the run at `run` on an analysed page. */
export function describeRun(
  page: StreamAnalysis,
  run: RunGeometry,
  observed: Map<FontInfo, DrawnCodes> = observedCodes(allGlyphs(page)),
): RunDescription {
  const all = glyphsInRun(page, run);
  const glyphs = all.filter((g) => isVisibleShow(g.show));
  const written = (g: GlyphRef) =>
    /[^\s\p{M}]/u.test(g.show.glyphs[g.index]!.unicode);
  const first = glyphs.find(written) ?? glyphs[0];
  const font = first?.show.font ?? null;
  const inForm = glyphs.some((g) => g.form !== null);
  const opacity = first?.show.alpha ?? 1;
  // New words in its place would be as clear as it is.
  const clear = opacity === 0;
  const invisible = clear || (all.length > 0 && glyphs.length === 0);
  let refusal: string | null = null;
  if (clear) {
    refusal =
      "This text is fully transparent, so new words in its place could not be seen. It can't be edited as text.";
  } else if (invisible) {
    refusal =
      "This text is an invisible layer (a scanned page's OCR text). The words you see are part of the page's picture, so they can't be edited as text.";
  } else if (glyphs.length === 0) {
    refusal =
      "This text is inside an embedded object this editor can't rewrite, so it can't be edited here.";
  } else if (glyphs.some((g) => g.show.font?.vertical)) {
    refusal = "Vertical text can't be edited here yet.";
  }
  const codes =
    font && font.ref && !font.vertical
      ? writableCodes(font, observed.get(font), observedCodes(glyphs).get(font))
      : new Map<string, number>();
  return {
    glyphCount: glyphs.length,
    lead: first ?? null,
    span: spanOf(glyphs, run),
    setting: first ? settingOf(first, run, codes) : null,
    visible: glyphs.length > 0,
    invisible,
    font,
    fontName: fontLabel(font),
    codes,
    ownChars: [...codes.keys()].join(""),
    substitute: substituteFor(font),
    color: first ? first.show.fill.hex : null,
    opacity,
    inForm,
    refusal,
  };
}

/* ------------------------------ rewriting ------------------------------ */

/**
 * A show rewritten as a TJ without the removed glyphs, and with each of the
 * `moved` ones that far along, in the numbers of a TJ. What comes after them
 * stands where it did.
 */
function rewriteShow(
  show: TextShow,
  removed: ReadonlySet<number>,
  source: string,
  moved: ReadonlyMap<number, number> = new Map(),
): string {
  const parts: string[] = [];
  const scale = show.fs * show.th;
  let pending = 0;
  let shift = 0;
  const flushNum = () => {
    if (pending !== 0) parts.push(num(pending));
    pending = 0;
  };
  for (const item of show.items) {
    if (item.kind === "num") {
      pending += item.value;
      continue;
    }
    let kept: number[] = [];
    const flushKept = () => {
      if (kept.length) {
        flushNum();
        parts.push(hexString(kept));
      }
      kept = [];
    };
    for (let i = item.from; i < item.to; i++) {
      const g = show.glyphs[i]!;
      if (removed.has(i)) {
        flushKept();
        pending += scale === 0 ? 0 : (-g.tx * 1000) / scale;
      } else {
        const by = moved.get(i) ?? 0;
        if (by !== shift) {
          flushKept();
          pending += by - shift;
          shift = by;
        }
        kept.push(...g.bytes);
      }
    }
    flushKept();
  }
  pending -= shift;
  flushNum();
  const array = `[${parts.join(" ")}] TJ`;
  if (show.op === "'") return `T* ${array}`;
  if (show.op === '"' && show.quoteArgs) {
    return `${num(show.quoteArgs[0])} Tw ${num(show.quoteArgs[1])} Tc T* ${array}`;
  }
  void source;
  return array;
}

interface StreamEdit {
  removed: Map<TextShow, Set<number>>;
  /** Letters that go along the line, and how far, in the numbers of a TJ. */
  moved: Map<TextShow, Map<number, number>>;
  /** Do operators to point at a new XObject name. */
  renames: Map<number, string>;
  /** BDC operators whose property list named what was in them. */
  silenced: Map<number, string>;
}

const emptyEdit = (): StreamEdit => ({
  removed: new Map(),
  moved: new Map(),
  renames: new Map(),
  silenced: new Map(),
});

function markRemoved(edits: Map<StreamAnalysis, StreamEdit>, g: GlyphRef) {
  let e = edits.get(g.stream);
  if (!e) edits.set(g.stream, (e = emptyEdit()));
  let set = e.removed.get(g.show);
  if (!set) e.removed.set(g.show, (set = new Set()));
  set.add(g.index);
}

/** Move a glyph `by` points along `dx, dy`. */
function markMoved(
  edits: Map<StreamAnalysis, StreamEdit>,
  g: GlyphRef,
  by: number,
  [dx, dy]: readonly [number, number],
) {
  const { show, index } = g;
  const unit = show.fs * show.th * unitAlong(g, dx, dy);
  if (unit === 0) return;
  let e = edits.get(g.stream);
  if (!e) edits.set(g.stream, (e = emptyEdit()));
  let map = e.moved.get(show);
  if (!map) e.moved.set(show, (map = new Map()));
  map.set(index, (-by * 1000) / unit);
}

/**
 * A link on words that move goes with them. Only its place is written, in an
 * array of its own: another annotation may share the old one.
 */
function moveLinks(
  lib: PdfLibModule,
  doc: PDFDocument,
  page: PDFPage,
  moved: readonly { box: Box; x: number; y: number }[],
) {
  const { PDFName, PDFArray, PDFDict, PDFNumber } = lib;
  const annots = page.node.Annots()?.asArray() ?? [];
  for (const item of annots) {
    const a = doc.context.lookup(item);
    if (!(a instanceof PDFDict)) continue;
    if (doc.context.lookup(a.get(PDFName.of("Subtype"))) !== PDFName.of("Link"))
      continue;
    const numbers = (key: string) => {
      const list = doc.context.lookup(a.get(PDFName.of(key)));
      if (!(list instanceof PDFArray)) return null;
      const out = list.asArray().map((n) => {
        const v = doc.context.lookup(n);
        return v instanceof PDFNumber ? v.asNumber() : NaN;
      });
      return out.every(Number.isFinite) ? out : null;
    };
    const rect = numbers("Rect");
    if (rect?.length !== 4) continue;
    const x = (rect[0]! + rect[2]!) / 2;
    const y = (rect[1]! + rect[3]!) / 2;
    const by = moved.find(
      ({ box }) => box.x0 < x && x < box.x1 && box.y0 < y && y < box.y1,
    );
    if (!by) continue;
    const put = (key: string, list: number[] | null) => {
      if (list)
        a.set(
          PDFName.of(key),
          doc.context.obj(list.map((n, i) => n + (i % 2 ? by.y : by.x))),
        );
    };
    put("Rect", rect);
    put("QuadPoints", numbers("QuadPoints"));
  }
}

function rewriteBytes(stream: StreamAnalysis, edit: StreamEdit): Uint8Array {
  const replacements: OpReplacement[] = [];
  for (const show of new Set([...edit.removed.keys(), ...edit.moved.keys()])) {
    const removed = edit.removed.get(show) ?? new Set();
    const moved = edit.moved.get(show);
    if (removed.size === 0 && !moved) continue;
    const op = stream.ops[show.opIndex]!;
    const src = String.fromCharCode(...stream.bytes.subarray(op.start, op.end));
    replacements.push({
      index: show.opIndex,
      bytes: asciiBytes(rewriteShow(show, removed, src, moved)),
    });
  }
  for (const [opIndex, name] of edit.renames) {
    replacements.push({ index: opIndex, bytes: asciiBytes(`${name} Do`) });
  }
  for (const [index, op] of edit.silenced)
    replacements.push({ index, bytes: asciiBytes(op) });
  return spliceOps(stream.bytes, stream.ops, replacements);
}

/* ------------------------------ images ------------------------------ */

interface PixelRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function imagePixelRects(
  ctm: Mat,
  width: number,
  height: number,
  boxes: Box[],
): PixelRect[] {
  const inv = invert(ctm);
  if (!inv) return [];
  const out: PixelRect[] = [];
  for (const box of boxes) {
    const corners = [
      apply(inv, box.x0, box.y0),
      apply(inv, box.x1, box.y0),
      apply(inv, box.x0, box.y1),
      apply(inv, box.x1, box.y1),
    ].map((p) => ({ x: p.x * width, y: (1 - p.y) * height }));
    const b = boxOf(corners);
    const r = {
      x0: Math.max(0, Math.floor(b.x0)),
      y0: Math.max(0, Math.floor(b.y0)),
      x1: Math.min(width, Math.ceil(b.x1)),
      y1: Math.min(height, Math.ceil(b.y1)),
    };
    if (r.x1 > r.x0 && r.y1 > r.y0) out.push(r);
  }
  return out;
}

function imageBox(ctm: Mat): Box {
  return boxOf([
    apply(ctm, 0, 0),
    apply(ctm, 1, 0),
    apply(ctm, 0, 1),
    apply(ctm, 1, 1),
  ]);
}

const RAW_FILTERS = new Set([
  "FlateDecode",
  "Fl",
  "LZWDecode",
  "LZW",
  "ASCIIHexDecode",
  "AHx",
  "ASCII85Decode",
  "A85",
  "RunLengthDecode",
  "RL",
]);

function unpredictPng(
  data: Uint8Array,
  rowBytes: number,
  bpp: number,
): Uint8Array {
  const rows = Math.floor(data.length / (rowBytes + 1));
  const out = new Uint8Array(rows * rowBytes);
  for (let y = 0; y < rows; y++) {
    const type = data[y * (rowBytes + 1)]!;
    const src = y * (rowBytes + 1) + 1;
    const dst = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = data[src + x]!;
      const left = x >= bpp ? out[dst + x - bpp]! : 0;
      const up = y > 0 ? out[dst - rowBytes + x]! : 0;
      const ul = y > 0 && x >= bpp ? out[dst - rowBytes + x - bpp]! : 0;
      let v = raw;
      if (type === 1) v = raw + left;
      else if (type === 2) v = raw + up;
      else if (type === 3) v = raw + ((left + up) >> 1);
      else if (type === 4) {
        const p = left + up - ul;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - ul);
        v = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : ul);
      }
      out[dst + x] = v & 0xff;
    }
  }
  return out;
}

function setSample(
  data: Uint8Array,
  rowStart: number,
  bitOffset: number,
  bpc: number,
  value: number,
) {
  if (bpc === 8) {
    data[rowStart + bitOffset / 8] = value;
    return;
  }
  if (bpc === 16) {
    const i = rowStart + bitOffset / 8;
    data[i] = value >> 8;
    data[i + 1] = value & 0xff;
    return;
  }
  for (let b = 0; b < bpc; b++) {
    const bit = bitOffset + b;
    const byte = rowStart + (bit >> 3);
    const mask = 0x80 >> (bit & 7);
    const on = (value >> (bpc - 1 - b)) & 1;
    data[byte] = on ? data[byte]! | mask : data[byte]! & ~mask;
  }
}

interface ImageLayout {
  width: number;
  height: number;
  comps: number;
  bpc: number;
  mask: boolean;
  space: string;
}

function componentsOf(
  lib: PdfLibModule,
  doc: PDFDocument,
  cs: PDFObject | undefined,
): { comps: number; space: string } | null {
  const { PDFName, PDFArray, PDFStream, PDFNumber } = lib;
  const o = doc.context.lookup(cs);
  if (o instanceof PDFName) {
    const n = o.decodeText();
    if (n === "DeviceGray" || n === "CalGray" || n === "G")
      return { comps: 1, space: "gray" };
    if (n === "DeviceRGB" || n === "CalRGB" || n === "RGB")
      return { comps: 3, space: "rgb" };
    if (n === "DeviceCMYK" || n === "CMYK") return { comps: 4, space: "cmyk" };
    return null;
  }
  if (o instanceof PDFArray) {
    const kind = doc.context.lookup(o.get(0));
    const k = kind instanceof PDFName ? kind.decodeText() : "";
    if (k === "ICCBased") {
      const s = doc.context.lookup(o.get(1));
      const n =
        s instanceof PDFStream
          ? doc.context.lookup(s.dict.get(PDFName.of("N")))
          : undefined;
      const comps = n instanceof PDFNumber ? n.asNumber() : 0;
      if (comps === 1) return { comps, space: "gray" };
      if (comps === 3) return { comps, space: "rgb" };
      if (comps === 4) return { comps, space: "cmyk" };
      return null;
    }
    if (k === "CalGray") return { comps: 1, space: "gray" };
    if (k === "CalRGB" || k === "Lab")
      return { comps: 3, space: k === "Lab" ? "lab" : "rgb" };
    if (k === "Indexed" || k === "I") return { comps: 1, space: "indexed" };
    if (k === "Separation") return { comps: 1, space: "ink" };
    if (k === "DeviceN") {
      const names = doc.context.lookup(o.get(1));
      return names instanceof PDFArray
        ? { comps: names.size(), space: "ink" }
        : null;
    }
  }
  return null;
}

function fillValues(layout: ImageLayout, fill: RedactFill): number[] {
  const max = (1 << layout.bpc) - 1;
  // A stencil mask: a sample of 1 paints nothing.
  if (layout.mask) return [max];
  const black = fill === "black";
  switch (layout.space) {
    case "gray":
    case "rgb":
      return new Array(layout.comps).fill(black ? 0 : max);
    case "cmyk":
      return black ? [0, 0, 0, max] : [0, 0, 0, 0];
    case "ink":
      return new Array(layout.comps).fill(black ? max : 0);
    default:
      return new Array(layout.comps).fill(0);
  }
}

function filterNames(
  lib: PdfLibModule,
  doc: PDFDocument,
  stream: PDFStream,
): string[] {
  const { PDFName, PDFArray } = lib;
  const f = doc.context.lookup(stream.dict.get(PDFName.of("Filter")));
  if (f instanceof PDFName) return [f.decodeText()];
  if (f instanceof PDFArray)
    return f.asArray().map((x) => {
      const v = doc.context.lookup(x);
      return v instanceof PDFName ? v.decodeText() : "?";
    });
  return [];
}

const UNEDITABLE =
  "An image under a redaction box is stored in a format this editor can't rewrite";

/**
 * A redacted COPY of an image stream: the covered pixels filled, the rest
 * kept. Returns the copy's ref.
 */
async function redactImageStream(
  lib: PdfLibModule,
  doc: PDFDocument,
  stream: PDFStream,
  rectsFor: (w: number, h: number) => PixelRect[],
  fill: RedactFill,
  page: number,
  options: ContentEditOptions,
  isSoftMask = false,
): Promise<PDFRef> {
  const { PDFName, PDFNumber, PDFBool, PDFStream, PDFDict } = lib;
  const ctx = doc.context;
  const dict = stream.dict;
  const get = (k: string) => ctx.lookup(dict.get(PDFName.of(k)));
  const numOf = (o: PDFObject | undefined) =>
    o instanceof PDFNumber ? o.asNumber() : 0;
  const width = numOf(get("Width"));
  const height = numOf(get("Height"));
  const filters = filterNames(lib, doc, stream);
  const imageMask = get("ImageMask");
  const mask = imageMask instanceof PDFBool && imageMask.asBoolean();
  let pixels: Uint8Array;
  let layout: ImageLayout;
  const extra: Record<string, PDFObject> = {};
  const dropped = new Set(["Filter", "DecodeParms", "Length", "DL", "SMask"]);

  if (filters.every((f) => RAW_FILTERS.has(f))) {
    const cs = mask
      ? { comps: 1, space: "gray" }
      : componentsOf(lib, doc, get("ColorSpace"));
    const bpc = mask ? 1 : numOf(get("BitsPerComponent"));
    if (
      !cs ||
      ![1, 2, 4, 8, 16].includes(bpc) ||
      !(width > 0) ||
      !(height > 0)
    ) {
      throw new PdfEngineError(`${UNEDITABLE} (page ${page + 1}).`);
    }
    layout = { width, height, comps: cs.comps, bpc, mask, space: cs.space };
    let data =
      filters.length === 0
        ? (stream as unknown as { getContents(): Uint8Array }).getContents()
        : streamBytes(lib, stream);
    const parms = ctx.lookup(dict.get(PDFName.of("DecodeParms")));
    const pred =
      parms instanceof PDFDict
        ? numOf(ctx.lookup(parms.get(PDFName.of("Predictor"))))
        : 0;
    const rowBytes = Math.ceil((width * cs.comps * bpc) / 8);
    if (pred >= 10) {
      data = unpredictPng(
        data,
        rowBytes,
        Math.max(1, Math.ceil((cs.comps * bpc) / 8)),
      );
    } else if (pred > 1) {
      throw new PdfEngineError(`${UNEDITABLE} (page ${page + 1}).`);
    }
    if (data.length < rowBytes * height) {
      throw new PdfEngineError(`${UNEDITABLE} (page ${page + 1}).`);
    }
    pixels = new Uint8Array(data.subarray(0, rowBytes * height));
    const values = isSoftMask ? [(1 << bpc) - 1] : fillValues(layout, fill);
    for (const r of rectsFor(width, height)) {
      for (let y = r.y0; y < r.y1; y++) {
        for (let x = r.x0; x < r.x1; x++) {
          for (let c = 0; c < cs.comps; c++) {
            setSample(
              pixels,
              y * rowBytes,
              (x * cs.comps + c) * bpc,
              bpc,
              values[c] ?? 0,
            );
          }
        }
      }
    }
  } else if (
    filters.length >= 1 &&
    filters[filters.length - 1] === "DCTDecode" &&
    filters.slice(0, -1).every((f) => RAW_FILTERS.has(f))
  ) {
    const decode = options.decodeJpeg;
    if (!decode) throw new PdfEngineError(`${UNEDITABLE} (page ${page + 1}).`);
    let jpeg: Uint8Array;
    if (filters.length === 1) {
      jpeg = (stream as unknown as { getContents(): Uint8Array }).getContents();
    } else {
      // Undo the outer filters only: pdf-lib's decoder stops at DCT.
      throw new PdfEngineError(`${UNEDITABLE} (page ${page + 1}).`);
    }
    const img = await decode(jpeg);
    layout = {
      width: img.width,
      height: img.height,
      comps: 3,
      bpc: 8,
      mask: false,
      space: "rgb",
    };
    pixels = new Uint8Array(img.width * img.height * 3);
    for (let i = 0, j = 0; i < img.width * img.height; i++) {
      pixels[j++] = img.data[i * 4]!;
      pixels[j++] = img.data[i * 4 + 1]!;
      pixels[j++] = img.data[i * 4 + 2]!;
    }
    const v = fill === "black" ? 0 : 255;
    for (const r of rectsFor(img.width, img.height)) {
      for (let y = r.y0; y < r.y1; y++) {
        for (let x = r.x0; x < r.x1; x++) {
          const o = (y * img.width + x) * 3;
          pixels[o] = v;
          pixels[o + 1] = v;
          pixels[o + 2] = v;
        }
      }
    }
    extra.ColorSpace = PDFName.of("DeviceRGB");
    extra.BitsPerComponent = PDFNumber.of(8);
    extra.Width = PDFNumber.of(img.width);
    extra.Height = PDFNumber.of(img.height);
    dropped.add("Decode");
  } else {
    throw new PdfEngineError(`${UNEDITABLE} (page ${page + 1}).`);
  }

  const copy = ctx.flateStream(pixels);
  for (const [key, value] of dict.entries()) {
    if (dropped.has(key.decodeText())) continue;
    copy.dict.set(key, value);
  }
  for (const [k, v] of Object.entries(extra)) copy.dict.set(PDFName.of(k), v);
  const smask = get("SMask");
  if (smask instanceof PDFStream) {
    const smRef = await redactImageStream(
      lib,
      doc,
      smask,
      rectsFor,
      fill,
      page,
      options,
      true,
    );
    copy.dict.set(PDFName.of("SMask"), smRef);
  }
  void layout;
  return ctx.register(copy);
}

/* ------------------------------ resources ------------------------------ */

/** A shallow copy of a resources dict with its own copy of what is changed. */
function ownResources(
  lib: PdfLibModule,
  doc: PDFDocument,
  res: PDFDict | undefined,
): PDFDict {
  const { PDFDict, PDFName } = lib;
  const ctx = doc.context;
  const copy = res ? (res.clone(ctx) as PDFDict) : ctx.obj({});
  for (const key of ["XObject", "Font"]) {
    const sub = ctx.lookup(copy.get(PDFName.of(key)));
    copy.set(
      PDFName.of(key),
      sub instanceof PDFDict ? sub.clone(ctx) : ctx.obj({}),
    );
  }
  const lists = ctx.lookup(copy.get(PDFName.of("Properties")));
  if (lists instanceof PDFDict)
    copy.set(PDFName.of("Properties"), lists.clone(ctx));
  return copy;
}

function uniqueXObjectName(
  lib: PdfLibModule,
  doc: PDFDocument,
  res: PDFDict,
  tag: string,
): PDFName {
  const { PDFDict, PDFName } = lib;
  const xo = doc.context.lookup(res.get(PDFName.of("XObject")));
  const dict = xo instanceof PDFDict ? xo : undefined;
  for (let i = 1; ; i++) {
    const name = PDFName.of(`${tag}${i}`);
    if (!dict || !dict.has(name)) return name;
  }
}

/* ------------------------------ the page ------------------------------ */

/**
 * Apply every Edit-text removal and every redaction on one page: rewrite the
 * page's content (and any Form XObject touched), then draw each run's
 * replacement. Throws a {@link PdfEngineError} — with nothing written to
 * this page — for anything it cannot do safely.
 */
export async function applyContentEdits(
  lib: PdfLibModule,
  doc: PDFDocument,
  page: PDFPage,
  pageIndex: number,
  retext: readonly RetextRequest[],
  redact: readonly RedactRequest[],
  options: ContentEditOptions = {},
): Promise<PageEditOutcome> {
  const { PDFName, PDFArray, PDFDict, PDFStream, PDFNumber, PDFRef } = lib;
  const ctx = doc.context;
  const analysis = analyzePage(lib, page);
  const observed = observedCodes(allGlyphs(analysis));
  const edits = new Map<StreamAnalysis, StreamEdit>();
  const where = `page ${pageIndex + 1}`;
  let removedGlyphs = 0;

  // 1. Edit text: the glyphs each run painted.
  const anchors = new Map<
    string,
    {
      lead: GlyphRef;
      tm: Mat;
      desc: RunDescription;
      text: string;
      /** The face that stands in for its own font, or null. */
      face: PDFFont | null;
    }
  >();
  for (const r of retext) {
    if (r.paragraph) continue;
    const desc = describeRun(analysis, r.run, observed);
    const refusal = desc.refusal ?? shapedRefusal(lib, analysis, r.run);
    if (refusal) throw new PdfEngineError(`Text on ${where}: ${refusal}`);
    const glyphs = glyphsInRun(analysis, r.run).filter((g) =>
      isVisibleShow(g.show),
    );
    for (const g of glyphs) markRemoved(edits, g);
    removedGlyphs += glyphs.length;
    const lead = desc.lead!;
    const text = r.text
      .replace(/[\r\n\t]+/g, " ")
      .replace(/[\u0000-\u001f]/g, "");
    let face: PDFFont | null = null;
    if (
      text.trim().length > 0 &&
      !(lead.show.font?.ref && ownFontCovers(desc.ownChars, text))
    ) {
      const sub = desc.substitute;
      if (!options.embedFont) {
        throw new Error("a replacement run needs a font embedder");
      }
      face = await options.embedFont(
        doc,
        [text],
        needsUnicodeFace(text)
          ? "sans"
          : standardFontKey(sub.font, sub.bold, sub.italic),
      );
    }
    anchors.set(r.id, {
      lead,
      tm: startOf(glyphs, lead, r.run),
      desc,
      text,
      face,
    });
  }

  // The rest of each line, moved along by words that are longer than the old.
  const pushed = pushLines(
    retext
      .filter((r) => !r.paragraph)
      .map((r) => ({
        ...r,
        text: anchors.get(r.id)!.text,
        size: Math.hypot(r.run.transform[2], r.run.transform[3]),
      })),
    ({ id, text }) => {
      const { desc, face } = anchors.get(id)!;
      return writtenWidth({ ...desc, ...desc.substitute }, text, (_, s, size) =>
        face!.widthOfTextAtSize(s, size),
      );
    },
    redact.map((r) => r.box),
    ROOM_SLACK,
  );
  if ([...pushed.over.values()].includes("box"))
    throw new PdfEngineError(
      `Text you edited on ${where} runs under a redaction box. Remove the edit or the box first.`,
    );
  const movedWords: { box: Box; x: number; y: number }[] = [];
  for (const { mate, by } of pushed.mates) {
    const [a, b] = mate.transform;
    const size = Math.hypot(a, b) || 1;
    const way = [a / size, b / size] as const;
    const glyphs = glyphsInRun(analysis, mate);
    if (glyphs.length === 0) continue;
    for (const g of glyphs) markMoved(edits, g, by, way);
    const cells = glyphs.map((g) => g.show.glyphs[g.index]!.box);
    movedWords.push({
      box: {
        x0: Math.min(...cells.map((c) => c.x0)),
        y0: Math.min(...cells.map((c) => c.y0)),
        x1: Math.max(...cells.map((c) => c.x1)),
        y1: Math.max(...cells.map((c) => c.y1)),
      },
      x: by * way[0],
      y: by * way[1],
    });
  }

  // Whole paragraphs: every line from the first that changed.
  const plans = new Map<string, ParagraphPlan>();
  // What other edits have taken: the letters of every run edited by line.
  const claimed = new Map<StreamAnalysis, StreamEdit>();
  if (retext.some((r) => r.paragraph))
    for (const [stream, { removed }] of edits)
      for (const [show, gone] of removed)
        for (const index of gone)
          markRemoved(claimed, { stream, show, index, form: null });
  for (const { id, text, paragraph } of retext) {
    if (!paragraph) continue;
    const { planParagraph } = await import("./paragraph-export");
    const plan = await planParagraph(
      lib,
      doc,
      page,
      analysis,
      where,
      paragraph,
      text,
      options.embedFont!,
    );
    if (
      plan.all.some((g) =>
        claimed.get(g.stream)?.removed.get(g.show)?.has(g.index),
      )
    )
      throw new PdfEngineError(
        `A paragraph on ${where} was edited twice, as a whole and by line. Undo one of the two edits.`,
      );
    for (const g of plan.all) markRemoved(claimed, g);
    for (const g of plan.gone) markRemoved(edits, g);
    removedGlyphs += plan.gone.length;
    plans.set(id, plan);
  }

  // 2. Redact: glyphs, images and annotations under each box.
  const boxes = redact.map((r) => r.box);
  const fillOf = redact[0]?.fill ?? "black";
  if (boxes.length > 0) {
    // A joined letter goes whole: its ink is in one glyph, wherever the box is.
    for (const letter of allLetters(analysis)) {
      if (!redact.some((r) => takes(r, letter))) continue;
      if (letter[0]!.show.font?.vertical) {
        throw new PdfEngineError(
          `Vertical text under a redaction box on ${where} can't be removed yet.`,
        );
      }
      for (const g of letter) markRemoved(edits, g);
      removedGlyphs += letter.length;
    }
    const streams: StreamAnalysis[] = [
      analysis,
      ...analysis.forms.flatMap((f) => (f.analysis ? [f.analysis] : [])),
    ];
    for (const s of streams) {
      for (const inline of s.inlineImages) {
        if (boxes.some((b) => boxesOverlap(b, imageBox(inline.ctm)))) {
          throw new PdfEngineError(
            `An inline image under a redaction box on ${where} can't be rewritten. Use Redact PDF, which flattens the page.`,
          );
        }
      }
      for (const f of s.forms) {
        if (f.analysis) continue;
        // Nested past the depth limit: refuse when it may be under a box.
        const x = ctx.lookup(f.ref ?? undefined);
        const bbox =
          x instanceof PDFStream
            ? ctx.lookup(x.dict.get(PDFName.of("BBox")))
            : undefined;
        let extent: Box | null = null;
        if (bbox instanceof PDFArray && bbox.size() === 4) {
          const v = bbox.asArray().map((n) => {
            const r = ctx.lookup(n);
            return r instanceof PDFNumber ? r.asNumber() : 0;
          });
          extent = boxOf([
            apply(f.ctm, v[0]!, v[1]!),
            apply(f.ctm, v[2]!, v[1]!),
            apply(f.ctm, v[0]!, v[3]!),
            apply(f.ctm, v[2]!, v[3]!),
          ]);
        }
        if (!extent || boxes.some((b) => boxesOverlap(b, extent!))) {
          throw new PdfEngineError(
            `Content nested inside an embedded object on ${where} can't be redacted here. Use Redact PDF, which flattens the page.`,
          );
        }
      }
    }
  }

  // Images to redact: per stream, per Do.
  const imageJobs: { stream: StreamAnalysis; use: ImageUse; boxes: Box[] }[] =
    [];
  if (boxes.length > 0) {
    const streams: StreamAnalysis[] = [
      analysis,
      ...analysis.forms.flatMap((f) => (f.analysis ? [f.analysis] : [])),
    ];
    for (const s of streams) {
      for (const use of s.images) {
        const under = boxes.filter((b) => boxesOverlap(b, imageBox(use.ctm)));
        if (under.length) imageJobs.push({ stream: s, use, boxes: under });
      }
    }
  }

  // Annotations under a redaction box: removed; a form field refuses.
  const annotsRaw = page.node.get(PDFName.of("Annots"));
  const annots = ctx.lookup(annotsRaw);
  const doomedAnnots = new Set<PDFObject>();
  if (boxes.length > 0 && annots instanceof PDFArray) {
    for (const item of annots.asArray()) {
      const a = ctx.lookup(item);
      if (!(a instanceof PDFDict)) continue;
      const rect = ctx.lookup(a.get(PDFName.of("Rect")));
      if (!(rect instanceof PDFArray) || rect.size() < 4) continue;
      const v = rect.asArray().map((x) => {
        const n = ctx.lookup(x);
        return n instanceof PDFNumber ? n.asNumber() : 0;
      });
      const box = {
        x0: Math.min(v[0]!, v[2]!),
        y0: Math.min(v[1]!, v[3]!),
        x1: Math.max(v[0]!, v[2]!),
        y1: Math.max(v[1]!, v[3]!),
      };
      if (!boxes.some((b) => boxesOverlap(b, box))) continue;
      const sub = ctx.lookup(a.get(PDFName.of("Subtype")));
      if (sub instanceof PDFName && sub.decodeText() === "Widget") {
        throw new PdfEngineError(
          `A form field sits under a redaction box on ${where}. Flatten the form first (Flatten PDF), then redact.`,
        );
      }
      doomedAnnots.add(item);
    }
  }

  // 3. Write: images first (they add names), then streams.
  const pageEdit = edits.get(analysis) ?? emptyEdit();
  edits.set(analysis, pageEdit);
  let pageRes: PDFDict | undefined;
  const formRes = new Map<StreamAnalysis, PDFDict>();
  const resFor = (s: StreamAnalysis): PDFDict => {
    if (s === analysis)
      return (pageRes ??= ownResources(lib, doc, analysis.resources));
    let r = formRes.get(s);
    if (!r) formRes.set(s, (r = ownResources(lib, doc, s.resources)));
    return r;
  };
  for (const job of imageJobs) {
    const src = ctx.lookup(job.use.ref ?? undefined);
    const stream = src instanceof PDFStream ? src : undefined;
    if (!stream) continue;
    const copyRef = await redactImageStream(
      lib,
      doc,
      stream,
      (w, h) => imagePixelRects(job.use.ctm, w, h, job.boxes),
      fillOf,
      pageIndex,
      options,
    );
    const res = resFor(job.stream);
    const name = uniqueXObjectName(lib, doc, res, "Redacted");
    (ctx.lookup(res.get(PDFName.of("XObject"))) as PDFDict).set(name, copyRef);
    let e = edits.get(job.stream);
    if (!e) edits.set(job.stream, (e = emptyEdit()));
    e.renames.set(job.use.opIndex, name.toString());
  }

  // A renamed image's old name, if no other Do in that stream still paints
  // it, leaves the stream's (copied) resources — so the original pixels are
  // unreferenced and pruned, unless another page or form still uses them.
  const dropStaleNames = (s: StreamAnalysis, renamed: Map<number, string>) => {
    const res = s === analysis ? pageRes : formRes.get(s);
    if (!res || renamed.size === 0) return;
    const xo = ctx.lookup(res.get(PDFName.of("XObject")));
    if (!(xo instanceof PDFDict)) return;
    const used = new Set<string>();
    const old = new Set<string>();
    for (const use of [...s.images, ...s.forms]) {
      if (renamed.has(use.opIndex)) old.add(use.name);
      else used.add(use.name);
    }
    for (const name of old) if (!used.has(name)) xo.delete(nameOf(lib, name));
  };
  for (const [s, e] of edits) dropStaleNames(s, e.renames);

  // What the marked content that lost something said about it goes as well.
  const touched: TouchedContent = {
    page: page.ref,
    mcids: new Set(),
    forms: [],
  };
  const silence = (s: StreamAnalysis, e: StreamEdit, mcids: Set<number>) => {
    const at = new Set(e.renames.keys());
    for (const [show, gone] of e.removed) if (gone.size) at.add(show.opIndex);
    e.silenced = silenced(lib, doc, s, openedAround(s.ops, at), mcids, () =>
      resFor(s),
    );
  };

  // Forms whose content changed: a rewritten copy, renamed at its Do.
  for (const form of analysis.forms as FormUse[]) {
    const s = form.analysis;
    if (!s) continue;
    const e = edits.get(s);
    if (!e || e.removed.size + e.moved.size + e.renames.size === 0) continue;
    const src = ctx.lookup(form.ref ?? undefined);
    if (!(src instanceof PDFStream)) continue;
    const mcids = new Set<number>();
    silence(s, e, mcids);
    const copy = ctx.flateStream(rewriteBytes(s, e));
    for (const [key, value] of src.dict.entries()) {
      const k = key.decodeText();
      if (k === "Filter" || k === "DecodeParms" || k === "Length") continue;
      copy.dict.set(key, value);
    }
    const ownRes = formRes.get(s);
    if (ownRes) copy.dict.set(PDFName.of("Resources"), ownRes);
    const copyRef = ctx.register(copy);
    if (form.ref) touched.forms.push({ form: form.ref, copy: copyRef, mcids });
    const res = resFor(analysis);
    const name = uniqueXObjectName(lib, doc, res, "Edited");
    (ctx.lookup(res.get(PDFName.of("XObject"))) as PDFDict).set(name, copyRef);
    pageEdit.renames.set(form.opIndex, name.toString());
  }

  dropStaleNames(analysis, pageEdit.renames);
  silence(analysis, pageEdit, touched.mcids);

  const pageChanged =
    pageEdit.removed.size + pageEdit.moved.size + pageEdit.renames.size > 0;
  if (pageChanged) {
    // Wrapped in q … Q so whatever state the original leaves open cannot
    // reach the replacements and objects drawn after it.
    const body = rewriteBytes(analysis, pageEdit);
    const bytes = new Uint8Array(body.length + 4);
    bytes.set(asciiBytes("q\n"), 0);
    bytes.set(body, 2);
    bytes.set(asciiBytes("\nQ"), body.length + 2);
    const ref = ctx.register(ctx.flateStream(bytes));
    page.node.set(PDFName.of("Contents"), ctx.obj([ref]));
  }
  if (pageRes) page.node.set(PDFName.of("Resources"), pageRes);
  if (movedWords.length > 0) moveLinks(lib, doc, page, movedWords);
  if (doomedAnnots.size > 0 && annots instanceof PDFArray) {
    const keep = annots.asArray().filter((a) => {
      if (doomedAnnots.has(a)) return false;
      const d = ctx.lookup(a);
      const parent =
        d instanceof PDFDict ? d.get(PDFName.of("Parent")) : undefined;
      return !(
        parent instanceof PDFRef && [...doomedAnnots].some((x) => x === parent)
      );
    });
    page.node.set(PDFName.of("Annots"), ctx.obj(keep));
  }

  // 4. Replacements, drawn where each run began, in its own font if it can.
  const outcomes: RetextOutcome[] = [];
  const lines: string[] = [];
  for (const r of retext) {
    const plan = plans.get(r.id);
    if (plan) {
      const drawn = plan.write(page);
      if (drawn) lines.push(drawn);
      outcomes.push({
        id: r.id,
        font: plan.font,
        removedGlyphs: plan.gone.length,
      });
      continue;
    }
    const anchor = anchors.get(r.id)!;
    const { text, face } = anchor;
    if (text.trim().length === 0) {
      outcomes.push({
        id: r.id,
        font: "own",
        removedGlyphs: anchor.desc.glyphCount,
      });
      continue;
    }
    const { show } = anchor.lead;
    let key: PDFName;
    let shown: string;
    let used: string;
    // How much larger the letters look than the size they are set at.
    let look = 1;
    const font = show.font;
    if (!face) {
      key = page.node.newFontDictionary("EditF", font!.ref!);
      shown = ownText(font!, anchor.desc.codes, text);
      used = "own";
    } else {
      key = page.node.newFontDictionary(face.name, face.ref);
      shown = `${face.encodeText(text).toString()} Tj`;
      used = substituteLabel(anchor.desc.substitute, text);
      look = font?.own()?.em ?? 1;
    }
    const by = pushed.edits.get(r.id) ?? 0;
    const tm = by ? movedAlong(anchor.tm, show.ctm, r.run, by) : anchor.tm;
    const fill = fillOps(anchor.lead);
    const m = (x: Mat) => x.map(num).join(" ");
    const tr = show.tr >= 4 ? show.tr - 4 : show.tr;
    lines.push(
      `q ${m(show.ctm)} cm ${opacityOps(page, show)}${fill} BT ${key.toString()} ${num(show.fs * look)} Tf ${num(show.th * 100)} Tz ${num(show.tc)} Tc ${num(show.tw)} Tw ${num(show.ts)} Ts ${tr} Tr ${m(tm)} Tm ${shown} ET Q`,
    );
    outcomes.push({
      id: r.id,
      font: used,
      removedGlyphs: anchor.desc.glyphCount,
    });
  }
  if (lines.length > 0) {
    const ref = ctx.register(
      ctx.flateStream(asciiBytes(`${lines.join("\n")}\n`)),
    );
    page.node.addContentStream(ref);
  }

  return {
    retext: outcomes,
    removedGlyphs,
    imagesRedacted: imageJobs.length,
    annotationsRemoved: doomedAnnots.size,
    touched,
  };
}

/**
 * Drop every object nothing reachable from the trailer refers to — the
 * page's old content stream, a replaced image — so the removed text and
 * pixels are not still in the saved file as orphans. Lives in a leaf module
 * so Edit PDF Metadata's "Remove all" can use it without this engine. Its
 * `cut` parameter drops a deleted page even where a reference to it remains.
 */
export { pruneUnreachable } from "../prune-unreachable";
export { silenceStructure } from "./marked-content";
