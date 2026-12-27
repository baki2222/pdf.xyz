import type { PDFContext, PDFDict, PDFObject, PDFPage, PDFRef } from "pdf-lib";
import type { PdfLibModule } from "../pdf-lib";
import { nameOf } from "../pdf-names";
import {
  isName,
  isNum,
  isStr,
  latin1,
  parseContent,
  type ContentOp,
  type PdfValue,
} from "./content-stream";
import { loadFontFrom, streamBytes, type FontInfo } from "./pdf-fonts";

/**
 * A content-stream interpreter: walks a page's operators the way a viewer
 * does — graphics state, text state, the text matrix advancing glyph by
 * glyph — and records WHERE every glyph and every image lands, in the page's
 * user space (pdf-lib's content space: MediaBox bottom-left origin, y up,
 * before `/Rotate`).
 *
 * It paints nothing. What it records is what Edit text and Redact need to
 * decide which operators to rewrite (`content-edit.ts`): for each
 * text-showing operator (`Tj`, `TJ`, `'`, `"`), its glyphs with their codes,
 * advances and boxes; for each `Do`, the image's placement or the Form
 * XObject's own analysis, one level deep.
 */

export type Mat = [number, number, number, number, number, number];
export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

/** `m` then `n` (row-vector convention: p × m × n). */
export function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

export function apply(m: Mat, x: number, y: number): { x: number; y: number } {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

export function invert(m: Mat): Mat | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(m[4] * a + m[5] * c), -(m[4] * b + m[5] * d)];
}

/** An axis-aligned box in user space. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function boxOf(points: { x: number; y: number }[]): Box {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  return {
    x0: Math.min(...xs),
    y0: Math.min(...ys),
    x1: Math.max(...xs),
    y1: Math.max(...ys),
  };
}

/** Do two boxes overlap by more than a hair (touching does not count)? */
export function boxesOverlap(a: Box, b: Box, eps = 0.01): boolean {
  return (
    a.x0 < b.x1 - eps &&
    b.x0 < a.x1 - eps &&
    a.y0 < b.y1 - eps &&
    b.y0 < a.y1 - eps
  );
}

/** The fill colour in force, as a viewer would paint text with it. */
export interface FillState {
  /** `#rrggbb` when it is a device colour, else null. */
  hex: string | null;
  /** The source operators that set it, to write the same colour again. */
  ops: string;
}

const BLACK: FillState = { hex: "#000000", ops: "0 g" };

/** A glyph as pdf.js counts it: see {@link seenAs}. */
export interface SeenGlyph {
  x: number;
  y: number;
  /**
   * Whose item it goes in: that of the place it has, that of the last glyph
   * that had one (a mark or a joiner), or its own place but nobody else's (a
   * space: pdf.js leaves it out until it sees what comes after). "no width":
   * marks that are an item by themselves. They share one of these objects.
   */
  goes: "by place" | "with the last" | "alone" | "no width";
  /** Where it is drawn from: `x` and `y` are its centre. */
  from: { x: number; y: number };
  /**
   * The stretch of the page it is in, one object for all of them: pdf.js ends
   * its item wherever a new stretch starts, so no run has glyphs of two.
   */
  stretch: object;
}

export interface ShownGlyph {
  code: number;
  bytes: number[];
  unicode: string;
  /** Horizontal advance in text space (unscaled by Tm/CTM), Tc/Tw/Tz included. */
  tx: number;
  /** User-space box of the glyph cell (advance × ascent..descent). */
  box: Box;
  /** User-space centre of the glyph cell. */
  cx: number;
  cy: number;
  /** The same centre where pdf.js believes it is. */
  seen: SeenGlyph;
  /**
   * For a mark that is an item by itself: the letter it is drawn on. No run
   * that is offered has such a mark, so it goes where that letter goes.
   */
  on?: SeenGlyph;
  /** The text matrix before this glyph was painted. */
  tm: Mat;
}

export type ShowItem =
  { kind: "num"; value: number } | { kind: "glyphs"; from: number; to: number };

export interface TextShow {
  opIndex: number;
  op: string;
  glyphs: ShownGlyph[];
  /** The operator's elements in order (TJ numbers and strings). */
  items: ShowItem[];
  font: FontInfo | null;
  /** Font size (Tf), char spacing, word spacing, horizontal scale (÷100), rise, render mode. */
  fs: number;
  tc: number;
  tw: number;
  th: number;
  ts: number;
  tr: number;
  ctm: Mat;
  fill: FillState;
  /** How opaque it is painted, 0 to 1. Null under a soft mask or a blend mode. */
  alpha: number | null;
  /** `"`'s two numbers, as written. */
  quoteArgs?: [number, number];
}

export interface ImageUse {
  opIndex: number;
  name: string;
  ref: PDFRef | undefined;
  /** Maps the image's unit square to user space. */
  ctm: Mat;
}

export interface FormUse {
  opIndex: number;
  name: string;
  ref: PDFRef | undefined;
  /** Maps the form's space (after its /Matrix) to user space. */
  ctm: Mat;
  /** The form's own analysis (its space mapped to user space), or null past the depth limit. */
  analysis: StreamAnalysis | null;
}

export interface InlineImageUse {
  opIndex: number;
  ctm: Mat;
}

export interface StreamAnalysis {
  /** The decoded stream (several content streams joined by newlines). */
  bytes: Uint8Array;
  ops: ContentOp[];
  shows: TextShow[];
  images: ImageUse[];
  forms: FormUse[];
  inlineImages: InlineImageUse[];
  /** The resources the stream names things in. */
  resources: PDFDict | undefined;
  depth: number;
}

/**
 * How pdf.js counts a glyph, by the text it stands for: its own test
 * (`getCharUnicodeCategory`, 6.2.108), copied as it is.
 *
 * A glyph with a nonspacing mark in it, like the Bengali "শ্রী" or "মূ", gets no
 * width, and a joiner or a soft hyphen is not counted at all. The pen of
 * `getTextContent` then falls behind the page's: a line of Bengali from Word is
 * 104 points wide on the page and 75 in pdf.js's item. So a run cannot be
 * compared with where its glyphs ARE (until 2026-12-24 it was, and Redact
 * boxed the word before the one that was found). It is compared with where
 * pdf.js believes they are, which is kept beside it.
 */
const COUNTED = /^(\s)|(\p{Mn})|(\p{Cf})$/u;
function seenAs(unicode: string): "plain" | "space" | "mark" | "skipped" {
  const [, space, mark, format] = COUNTED.exec(unicode) ?? [];
  return space ? "space" : mark ? "mark" : format ? "skipped" : "plain";
}

/** What `gs` operators say about seeing through what is painted. */
interface Opacity {
  /** That of the transparency groups the stream is drawn in. */
  group: number;
  /** /ca. */
  fill: number;
  /** A soft mask or a blend mode, here or round the stream. */
  masked: boolean;
  blended: boolean;
}
const OPAQUE: Opacity = { group: 1, fill: 1, masked: false, blended: false };

interface GState {
  ctm: Mat;
  fill: FillState;
  opacity: Opacity;
  font: FontInfo | null;
  fs: number;
  tc: number;
  tw: number;
  th: number;
  tl: number;
  ts: number;
  tr: number;
}

const nums = (args: PdfValue[], n: number): number[] | null => {
  if (args.length < n) return null;
  const tail = args.slice(args.length - n);
  return tail.every(isNum) ? (tail as number[]) : null;
};

const hex2 = (v: number) =>
  Math.round(Math.min(1, Math.max(0, v)) * 255)
    .toString(16)
    .padStart(2, "0");

function deviceHex(space: string, values: number[]): string | null {
  if (space === "DeviceGray" && values.length >= 1) {
    const g = hex2(values[0]!);
    return `#${g}${g}${g}`;
  }
  if (space === "DeviceRGB" && values.length >= 3) {
    return `#${hex2(values[0]!)}${hex2(values[1]!)}${hex2(values[2]!)}`;
  }
  if (space === "DeviceCMYK" && values.length >= 4) {
    const [c, m, y, k] = values as [number, number, number, number];
    return `#${hex2((1 - c) * (1 - k))}${hex2((1 - m) * (1 - k))}${hex2((1 - y) * (1 - k))}`;
  }
  return null;
}

/** Deepest Form XObject nesting the interpreter follows. */
export const MAX_FORM_DEPTH = 1;

/**
 * What an analysis may still cost, over a page and all the forms it draws: an
 * operator is one, a byte of shown text four. With none, it is not counted.
 */
export interface PageBudget {
  left: number;
}

function spend(budget: PageBudget, cost: number): void {
  budget.left -= cost;
  if (budget.left < 0) throw new RangeError("The page is too large to analyse");
}

/**
 * Interpret `bytes` with `resources`, starting from `baseCtm`. Forms are
 * followed to {@link MAX_FORM_DEPTH}.
 */
export function analyzeStream(
  lib: PdfLibModule,
  context: PDFContext,
  bytes: Uint8Array,
  resources: PDFDict | undefined,
  baseCtm: Mat = IDENTITY,
  depth = 0,
  opacity: Opacity = OPAQUE,
  budget?: PageBudget,
): StreamAnalysis {
  const { PDFDict, PDFName, PDFStream, PDFArray, PDFNumber, PDFRef } = lib;
  const ops = parseContent(bytes);
  if (budget) spend(budget, ops.length);
  const out: StreamAnalysis = {
    bytes,
    ops,
    shows: [],
    images: [],
    forms: [],
    inlineImages: [],
    resources,
    depth,
  };
  const lookup = (o: PDFObject | undefined) => context.lookup(o);
  const sub = (key: string): PDFDict | undefined => {
    if (!resources) return undefined;
    const d = lookup(resources.get(PDFName.of(key)));
    return d instanceof PDFDict ? d : undefined;
  };
  const fonts = sub("Font");
  const xobjects = sub("XObject");
  const gStates = sub("ExtGState");
  const colorSpaces = sub("ColorSpace");

  let gs: GState = {
    ctm: baseCtm,
    fill: BLACK,
    opacity,
    font: null,
    fs: 0,
    tc: 0,
    tw: 0,
    th: 1,
    tl: 0,
    ts: 0,
    tr: 0,
  };
  const stack: GState[] = [];
  let tm: Mat = IDENTITY;
  let tlm: Mat = IDENTITY;
  /** `tm` as pdf.js keeps it: it does not move for a mark. */
  let seen: Mat = IDENTITY;
  /** What pdf.js last drew with: it starts a new item for another font. */
  let drawn: Pick<TextShow, "font" | "fs"> | null = null;
  let stretch = {};
  /** Is there an item that a mark can go in? */
  let open = false;
  /** The marks a new item starts with, until a letter follows them. */
  let marks: SeenGlyph | null = null;
  /** pdf.js's pen on the page, and where it was at the end of a letter. */
  const penAt = () => apply(gs.ctm, seen[4], seen[5]);
  let end: { x: number; y: number } | null = null;
  /**
   * pdf.js ends its item here. Chrome puts nearly every Bengali or Hindi letter
   * between BDC and EMC, so a mark after one belongs to the letters that
   * follow, not to the word before (which lost them with it, 2026-12-24).
   */
  const endItem = () => {
    stretch = {};
    open = false;
    marks = null;
  };
  /** Which item the glyph that pdf.js is about to read goes in. */
  const seenGlyph = (
    kind: ReturnType<typeof seenAs>,
    at: Omit<SeenGlyph, "goes">,
  ): SeenGlyph => {
    if (kind === "space") return { ...at, goes: "alone" };
    if (kind !== "plain") {
      if (open) return { ...at, goes: "with the last" };
      if (kind === "skipped") return { ...at, goes: "alone" };
      return (marks ??= { ...at, goes: "no width" });
    }
    if (marks) {
      // The item has no width yet, and with none pdf.js bears no gap at all
      // (`compareWithLastPosition`): the letter goes on with it only from the
      // very place where the letter before ended.
      const pen = penAt();
      if (!end || (end.x === pen.x && end.y === pen.y))
        // It still is what the item is drawn from.
        Object.assign(marks, at, { goes: "by place", from: marks.from });
      marks = null;
    }
    open = true;
    return { ...at, goes: "by place" };
  };
  let fillSpace = "DeviceGray";
  let fillSpaceOps = "";

  const csName = (name: string): string => {
    if (["DeviceGray", "DeviceRGB", "DeviceCMYK"].includes(name)) return name;
    if (name === "G") return "DeviceGray";
    if (name === "RGB") return "DeviceRGB";
    if (name === "CMYK") return "DeviceCMYK";
    const cs = colorSpaces
      ? lookup(colorSpaces.get(nameOf(lib, name)))
      : undefined;
    if (cs instanceof PDFName) return csName(cs.decodeText());
    if (cs instanceof PDFArray) {
      const kind = lookup(cs.get(0));
      if (kind instanceof PDFName && kind.decodeText() === "ICCBased") {
        const s = lookup(cs.get(1));
        const n =
          s instanceof PDFStream
            ? lookup(s.dict.get(PDFName.of("N")))
            : undefined;
        const comps = n instanceof PDFNumber ? n.asNumber() : 0;
        return comps === 1
          ? "DeviceGray"
          : comps === 3
            ? "DeviceRGB"
            : comps === 4
              ? "DeviceCMYK"
              : name;
      }
    }
    return name;
  };

  const td = (tx: number, ty: number) => {
    tlm = mul([1, 0, 0, 1, tx, ty], tlm);
    tm = tlm;
    seen = tlm;
  };

  const show = (
    opIndex: number,
    op: string,
    elements: PdfValue[],
    quoteArgs?: [number, number],
  ) => {
    const font = gs.font;
    const glyphs: ShownGlyph[] = [];
    const items: ShowItem[] = [];
    const { fs, tc, tw, th, ts } = gs;
    const asc = font?.ascent ?? 0.8;
    const desc = font?.descent ?? -0.2;
    // By name, as pdf.js does it: Chrome splits one face over several fonts,
    // and often has a letter in one and its accent in the next. A font the
    // page does not have is drawn, and named, as Helvetica there.
    const nameOf = (f: typeof font) => f?.itemName ?? "Helvetica";
    if (drawn && (drawn.fs !== fs || nameOf(drawn.font) !== nameOf(font)))
      endItem();
    drawn = { font, fs };
    /** The last glyph since the last number, as pdf.js counts it. */
    let before: ReturnType<typeof seenAs> | null = null;
    for (const el of elements) {
      if (isNum(el)) {
        items.push({ kind: "num", value: el });
        const tx = (-el / 1000) * fs * th;
        tm = mul([1, 0, 0, 1, tx, 0], tm);
        // pdf.js moves by the number together with the glyph before it, so
        // one it leaves out (a soft hyphen) loses the number too. With no
        // glyph before it, it adds the letter spacing once more.
        if (el !== 0 && before !== "skipped")
          seen = mul([1, 0, 0, 1, before ? tx : tx + tc * th, 0], seen);
        if (el !== 0) before = null;
        continue;
      }
      if (!isStr(el)) continue;
      const from = glyphs.length;
      const b = el.bytes;
      if (budget) spend(budget, b.length * 4);
      for (let i = 0; i < b.length;) {
        const len = font ? Math.max(1, font.codeLength(b, i)) : 1;
        const codeBytes = Array.from(b.subarray(i, i + len));
        const code = codeBytes.reduce((v, x) => v * 256 + x, 0);
        i += len;
        const w0 = font ? font.width(code) : 0.5;
        const trm = mul([fs * th, 0, 0, fs, 0, ts], mul(tm, gs.ctm));
        const corners = [
          apply(trm, 0, desc),
          apply(trm, w0, desc),
          apply(trm, 0, asc),
          apply(trm, w0, asc),
        ];
        const c = apply(trm, w0 / 2, (asc + desc) / 2);
        const spacing = (tc + (len === 1 && code === 32 ? tw : 0)) * th;
        const tx = w0 * fs * th + spacing;
        const unicode = font?.unicode(code) ?? "";
        const kind = seenAs(unicode);
        const seenWidth = kind === "plain" || kind === "space" ? w0 : 0;
        const pen = mul([fs * th, 0, 0, fs, 0, ts], mul(seen, gs.ctm));
        const at = {
          ...apply(pen, seenWidth / 2, (asc + desc) / 2),
          from: apply(pen, 0, 0),
          stretch,
        };
        before = kind;
        glyphs.push({
          code,
          bytes: codeBytes,
          unicode,
          tx,
          box: boxOf(corners),
          cx: c.x,
          cy: c.y,
          seen: seenGlyph(kind, at),
          tm,
        });
        tm = mul([1, 0, 0, 1, tx, 0], tm);
        if (kind === "skipped") continue;
        seen = mul([1, 0, 0, 1, seenWidth * fs * th, 0], seen);
        if (kind === "plain" && w0 !== 0) end = penAt();
        seen = mul([1, 0, 0, 1, spacing, 0], seen);
      }
      items.push({ kind: "glyphs", from, to: glyphs.length });
    }
    out.shows.push({
      opIndex,
      op,
      glyphs,
      items,
      font,
      fs,
      tc,
      tw,
      th,
      ts,
      tr: gs.tr,
      ctm: gs.ctm,
      fill: gs.fill,
      alpha:
        gs.opacity.masked || gs.opacity.blended
          ? null
          : gs.opacity.group * gs.opacity.fill,
      ...(quoteArgs ? { quoteArgs } : {}),
    });
  };

  ops.forEach((o, i) => {
    const a = o.args;
    switch (o.op) {
      case "q":
        stack.push(gs);
        gs = { ...gs };
        break;
      case "Q":
        gs = stack.pop() ?? gs;
        break;
      case "cm": {
        const m = nums(a, 6);
        if (m) gs = { ...gs, ctm: mul(m as Mat, gs.ctm) };
        break;
      }
      case "BDC":
      case "BMC":
      case "EMC":
        endItem();
        break;
      case "gs": {
        const n = a[a.length - 1];
        const state = isName(n) && lookup(gStates?.get(nameOf(lib, n.v)));
        if (!(state instanceof PDFDict)) break;
        const said = (key: string) => lookup(state.get(PDFName.of(key)));
        const ca = said("ca");
        const mask = said("SMask");
        const modes = said("BM");
        const mode = modes instanceof PDFArray ? lookup(modes.get(0)) : modes;
        gs = {
          ...gs,
          opacity: {
            ...gs.opacity,
            ...(ca instanceof PDFNumber ? { fill: ca.asNumber() } : {}),
            ...(mask ? { masked: mask !== PDFName.of("None") } : {}),
            ...(mode
              ? { blended: !/^\/(Normal|Compatible)$/.test(String(mode)) }
              : {}),
          },
        };
        const set = said("Font");
        if (!(set instanceof PDFArray)) break;
        endItem();
        const size = lookup(set.get(1));
        gs = {
          ...gs,
          font: loadFontFrom(lib, context, set.get(0)),
          fs: size instanceof PDFNumber ? size.asNumber() : gs.fs,
        };
        break;
      }
      case "BT":
        tm = IDENTITY;
        tlm = IDENTITY;
        seen = IDENTITY;
        break;
      case "Tf": {
        const name = a[a.length - 2];
        const size = a[a.length - 1];
        if (isName(name) && fonts) {
          const raw = fonts.get(nameOf(lib, name.v));
          gs = { ...gs, font: loadFontFrom(lib, context, raw) };
          if (gs.font && raw instanceof PDFRef) gs.font.ref ??= raw;
        }
        if (isNum(size)) gs = { ...gs, fs: size };
        break;
      }
      case "Tc":
        if (isNum(a[0])) gs = { ...gs, tc: a[0] };
        break;
      case "Tw":
        if (isNum(a[0])) gs = { ...gs, tw: a[0] };
        break;
      case "Tz":
        if (isNum(a[0])) gs = { ...gs, th: a[0] / 100 };
        break;
      case "TL":
        if (isNum(a[0])) gs = { ...gs, tl: a[0] };
        break;
      case "Ts":
        if (isNum(a[0])) gs = { ...gs, ts: a[0] };
        break;
      case "Tr":
        if (isNum(a[0])) gs = { ...gs, tr: a[0] };
        break;
      case "Td": {
        const m = nums(a, 2);
        if (m) td(m[0]!, m[1]!);
        break;
      }
      case "TD": {
        const m = nums(a, 2);
        if (m) {
          gs = { ...gs, tl: -m[1]! };
          td(m[0]!, m[1]!);
        }
        break;
      }
      case "Tm": {
        const m = nums(a, 6);
        if (m) {
          tlm = m as Mat;
          tm = tlm;
          seen = tlm;
        }
        break;
      }
      case "T*":
        td(0, -gs.tl);
        break;
      case "Tj":
        show(i, "Tj", a.slice(-1));
        break;
      case "TJ": {
        const arr = a[a.length - 1];
        show(i, "TJ", Array.isArray(arr) ? arr : []);
        break;
      }
      case "'":
        td(0, -gs.tl);
        show(i, "'", a.slice(-1));
        break;
      case '"': {
        const aw = a[a.length - 3];
        const ac = a[a.length - 2];
        if (isNum(aw) && isNum(ac)) {
          gs = { ...gs, tw: aw, tc: ac };
          td(0, -gs.tl);
          show(i, '"', a.slice(-1), [aw, ac]);
        }
        break;
      }
      case "g":
        if (isNum(a[0])) {
          fillSpace = "DeviceGray";
          fillSpaceOps = "";
          gs = {
            ...gs,
            fill: {
              hex: deviceHex("DeviceGray", [a[0]]),
              ops: latin1(bytes, o.start, o.end),
            },
          };
        }
        break;
      case "rg": {
        const m = nums(a, 3);
        if (m) {
          fillSpace = "DeviceRGB";
          fillSpaceOps = "";
          gs = {
            ...gs,
            fill: {
              hex: deviceHex("DeviceRGB", m),
              ops: latin1(bytes, o.start, o.end),
            },
          };
        }
        break;
      }
      case "k": {
        const m = nums(a, 4);
        if (m) {
          fillSpace = "DeviceCMYK";
          fillSpaceOps = "";
          gs = {
            ...gs,
            fill: {
              hex: deviceHex("DeviceCMYK", m),
              ops: latin1(bytes, o.start, o.end),
            },
          };
        }
        break;
      }
      case "cs": {
        const n = a[a.length - 1];
        if (isName(n)) {
          fillSpace = csName(n.v);
          fillSpaceOps = latin1(bytes, o.start, o.end);
          const initial = fillSpace === "DeviceCMYK" ? [0, 0, 0, 1] : [0, 0, 0];
          gs = {
            ...gs,
            fill: { hex: deviceHex(fillSpace, initial), ops: fillSpaceOps },
          };
        }
        break;
      }
      case "sc":
      case "scn": {
        const values = a.filter(isNum);
        gs = {
          ...gs,
          fill: {
            hex: deviceHex(fillSpace, values),
            ops: `${fillSpaceOps} ${latin1(bytes, o.start, o.end)}`.trim(),
          },
        };
        break;
      }
      case "Do": {
        endItem();
        const n = a[a.length - 1];
        if (!isName(n) || !xobjects) break;
        const raw = xobjects.get(nameOf(lib, n.v));
        const ref = raw instanceof PDFRef ? raw : undefined;
        const x = lookup(raw);
        if (!(x instanceof PDFStream)) break;
        const subtype = lookup(x.dict.get(PDFName.of("Subtype")));
        const kind = subtype instanceof PDFName ? subtype.decodeText() : "";
        if (kind === "Image") {
          out.images.push({ opIndex: i, name: n.v, ref, ctm: gs.ctm });
        } else if (kind === "Form") {
          let matrix: Mat = IDENTITY;
          const mArr = lookup(x.dict.get(PDFName.of("Matrix")));
          if (mArr instanceof PDFArray && mArr.size() === 6) {
            const vals = mArr.asArray().map((v) => {
              const r = lookup(v);
              return r instanceof PDFNumber ? r.asNumber() : 0;
            });
            matrix = vals as Mat;
          }
          const formCtm = mul(matrix, gs.ctm);
          let analysis: StreamAnalysis | null = null;
          if (depth < MAX_FORM_DEPTH) {
            const res = lookup(x.dict.get(PDFName.of("Resources")));
            const { group, fill, masked, blended } = gs.opacity;
            const isGroup = x.dict.has(PDFName.of("Group"));
            analysis = analyzeStream(
              lib,
              context,
              streamBytes(lib, x),
              res instanceof PDFDict ? res : resources,
              formCtm,
              depth + 1,
              isGroup
                ? { group: group * fill, fill: 1, masked, blended }
                : gs.opacity,
              budget,
            );
          }
          out.forms.push({
            opIndex: i,
            name: n.v,
            ref,
            ctm: formCtm,
            analysis,
          });
        }
        break;
      }
      case "BI":
        out.inlineImages.push({ opIndex: i, ctm: gs.ctm });
        break;
    }
  });
  hangMarks(out.shows);
  return out;
}

/** Not only marks, as "ָ" or "̂" is: "לֹ" is a letter with one. */
const MORE_THAN_MARKS = /^$|\P{Mn}/u;
const LEFTWARDS =
  /^[\p{Script_Extensions=Hebrew}\p{Script_Extensions=Arabic}]/u;
/** How many glyphs before or after its letter a mark is looked for. */
const NEAR = 6;

/**
 * Finds the letter of each mark that is an item by itself.
 *
 * Chrome draws the points of a Hebrew or Arabic letter before the letter, in
 * operators of their own, and the accent of a letter in another font after it.
 * Such a mark was in no run that is offered: a deleted word left a row of
 * points on the page (2026-12-24). Its letter is the one whose cell the middle
 * of the mark is in, or nearly: a letter after it where the script runs to the
 * left, else one before it, whose cell the mark may also begin at the end of.
 */
function hangMarks(shows: readonly TextShow[]): void {
  const glyphs = shows.flatMap((s) => s.glyphs.map((g) => ({ g, s })));
  glyphs.forEach(({ g: mark, s: { ctm } }, i) => {
    if (mark.seen.goes !== "no width" || MORE_THAN_MARKS.test(mark.unicode))
      return;
    const leftwards = LEFTWARDS.test(mark.unicode);
    const places = [{ x: mark.cx, y: mark.cy }];
    if (!leftwards) places.push(apply(mul(mark.tm, ctm), 0, 0));
    let nearest = Infinity;
    for (const side of leftwards ? [1, -1] : [-1, 1])
      for (let step = 1; step <= NEAR; step++) {
        const letter = glyphs[i + side * step]?.g;
        if (!letter || letter.seen.goes !== "by place") continue;
        const { x0, y0, x1, y1 } = letter.box;
        if (x0 === x1 || y0 === y1) continue;
        const off = Math.min(
          ...places.map(({ x, y }) =>
            Math.max(x0 - x, x - x1, y0 - y, y - y1, 0),
          ),
        );
        if (off >= nearest || off > (y1 - y0) / 8) continue;
        nearest = off;
        mark.on = letter.seen;
      }
  });
}

/** The page's content streams, decoded and joined, and its resources. */
export function pageContent(
  lib: PdfLibModule,
  page: PDFPage,
): { bytes: Uint8Array; resources: PDFDict | undefined; refs: PDFRef[] } {
  const { PDFArray, PDFRef, PDFName, PDFDict } = lib;
  const context = page.doc.context;
  const node = page.node;
  const raw = node.get(PDFName.of("Contents"));
  const refs: PDFRef[] = [];
  const parts: Uint8Array[] = [];
  const addStream = (o: PDFObject | undefined) => {
    if (o instanceof PDFRef) refs.push(o);
    const s = context.lookup(o);
    if (s) parts.push(streamBytes(lib, s));
  };
  const contents = context.lookup(raw);
  if (contents instanceof PDFArray) {
    for (const item of contents.asArray()) addStream(item);
  } else if (raw) addStream(raw);
  let total = 0;
  for (const p of parts) total += p.length + 1;
  const bytes = new Uint8Array(Math.max(0, total));
  let at = 0;
  for (const p of parts) {
    bytes.set(p, at);
    at += p.length;
    bytes[at++] = 10;
  }
  const res = node.Resources();
  return {
    bytes,
    resources: res instanceof PDFDict ? res : undefined,
    refs,
  };
}

/** Analyse a whole page from its content streams. */
export function analyzePage(
  lib: PdfLibModule,
  page: PDFPage,
  budget?: PageBudget,
): StreamAnalysis {
  const { bytes, resources } = pageContent(lib, page);
  const { context } = page.doc;
  return analyzeStream(
    lib,
    context,
    bytes,
    resources,
    IDENTITY,
    0,
    OPAQUE,
    budget,
  );
}

/** Where a glyph lives: the stream (page or form) and its show. */
export interface GlyphRef {
  stream: StreamAnalysis;
  show: TextShow;
  index: number;
  /** The page-level form use the stream belongs to, if any. */
  form: FormUse | null;
}

/** Every glyph on the page, forms included. */
export function* allGlyphs(page: StreamAnalysis): Generator<GlyphRef> {
  for (const show of page.shows) {
    for (let index = 0; index < show.glyphs.length; index++) {
      yield { stream: page, show, index, form: null };
    }
  }
  for (const form of page.forms) {
    if (!form.analysis) continue;
    for (const show of form.analysis.shows) {
      for (let index = 0; index < show.glyphs.length; index++) {
        yield { stream: form.analysis, show, index, form };
      }
    }
  }
}

/** A mark that takes no room: its ink hangs over the letter before it. */
const MARK = /^\p{M}/u;

/** Characters a blank glyph can stand for: anything but white space. */
const NAMES_LETTERS = /[^\s\u00a0]/u;

/**
 * Every glyph on the page, as {@link allGlyphs}, in the pieces that can only
 * be taken away whole.
 *
 * Text this site draws in a script that joins letters (`cluster-glyphs.ts`)
 * puts all the ink of a joined letter in ONE glyph. The glyphs after it draw
 * nothing: they spell the rest of the letter for a reader who copies it. A box
 * over the right half of such a letter meets only those, so until 2026-12-23
 * the ink stayed in the file under the black rectangle. A drawn glyph and the
 * blank ones that name letters after it are one piece here. So are a letter and
 * the marks of no width after it, which is how Chrome writes "মূ": the mark's
 * cell is a line at the letter's edge, and no box round the letter crosses it.
 * Any other glyph is a piece by itself.
 */
export function* allLetters(page: StreamAnalysis): Generator<GlyphRef[]> {
  let letter: GlyphRef[] = [];
  let inked = false;
  for (const g of allGlyphs(page)) {
    const { font, glyphs } = g.show;
    const { code, unicode, box } = glyphs[g.index]!;
    const blank = font?.drawsNothing(code) ?? false;
    const names = blank && inked && NAMES_LETTERS.test(unicode);
    const hangs =
      MARK.test(unicode) && (box.x0 === box.x1 || box.y0 === box.y1);
    const sameShow = letter[0]?.show === g.show;
    if ((names && sameShow) || (hangs && besideLast(letter, g))) {
      letter.push(g);
      continue;
    }
    if (letter.length > 0) yield letter;
    letter = [g];
    inked = !blank;
  }
  if (letter.length > 0) yield letter;
}

/** A text run as pdf.js reports it: text-space → user matrix (size included) and advance. */
export interface RunGeometry {
  transform: Mat;
  /** Advance along the baseline, user units, as pdf.js counts it. */
  width: number;
  /** Its text as pdf.js reads it, where that is known: see {@link spelledAt}. */
  str?: string;
}

/** Does `g`, a mark, stand where the last glyph of `letter` ends? */
function besideLast(letter: readonly GlyphRef[], g: GlyphRef): boolean {
  const last = letter[letter.length - 1];
  if (!last || last.stream !== g.stream) return false;
  // In an operator of its own the mark may belong anywhere on the page.
  return boxesOverlap(
    grown(last.show.glyphs[last.index]!.box),
    grown(g.show.glyphs[g.index]!.box),
  );
}

const grown = (b: Box, by = 0.5): Box => ({
  x0: b.x0 - by,
  y0: b.y0 - by,
  x1: b.x1 + by,
  y1: b.y1 + by,
});

/** A point of the page in a run's own frame: ems along the baseline and up. */
function frameOf(run: RunGeometry) {
  const [a, b, c, d, e, f] = run.transform;
  const inv = invert([a, b, c, d, 0, 0]);
  return inv && ((x: number, y: number) => apply(inv, x - e, y - f));
}

/**
 * Is a glyph's centre inside a run's box? The run's frame is its own matrix:
 * along the baseline from 0 to `width`, across from a little below the
 * baseline to a little above the cap height.
 */
export function insideRun(run: RunGeometry, x: number, y: number): boolean {
  const p = frameOf(run)?.(x, y);
  return !!p && inBox(p, lengthOf(run));
}

/** A run's length in ems. */
const lengthOf = ({ transform: [a, b], width }: RunGeometry) =>
  width / (Math.hypot(a, b) || 1);

const inBox = (p: { x: number; y: number }, length: number) =>
  p.x >= -0.1 && p.x <= length + 0.1 && p.y >= -0.35 && p.y <= 0.95;

const CELL = 16;

/** Points by where they are, to look only at those near a run. */
function byPlace(points: readonly ({ x: number; y: number } | null)[]) {
  const cells = new Map<string, number[]>();
  const all: number[] = [];
  points.forEach((p, i) => {
    if (!p) return;
    all.push(i);
    const key = `${Math.floor(p.x / CELL)} ${Math.floor(p.y / CELL)}`;
    const cell = cells.get(key);
    if (cell) cell.push(i);
    else cells.set(key, [i]);
  });
  /** Every point in this part of a run's frame, and others near it. */
  return (run: RunGeometry, x0: number, y0: number, x1: number, y1: number) => {
    const [a, b, c, d, e, f] = run.transform;
    const xs: number[] = [];
    const ys: number[] = [];
    for (const u of [x0, x1])
      for (const v of [y0, y1]) {
        xs.push(Math.floor((e + u * a + v * c) / CELL));
        ys.push(Math.floor((f + u * b + v * d) / CELL));
      }
    const [left, right] = [Math.min(...xs), Math.max(...xs)];
    const [low, high] = [Math.min(...ys), Math.max(...ys)];
    // A run as long as the page is wide, or numbers that are none.
    if (!((right - left + 1) * (high - low + 1) <= all.length)) return all;
    const near: number[] = [];
    for (let x = left; x <= right; x++)
      for (let y = low; y <= high; y++)
        for (const i of cells.get(`${x} ${y}`) ?? []) near.push(i);
    return near;
  };
}

/**
 * Those of `glyphs` that pdf.js made `run` from, in the order drawn.
 *
 * Asked at the place pdf.js believes a glyph has ({@link seenAs}). It adds a
 * mark to the item it is at without a look at the mark's place, even after a
 * space, so a mark is taken with the glyph before it. Marks that are an item by
 * themselves are at the place where the run before them ends: only a run of no
 * width is made of those.
 *
 * And only from the stretch the run starts in. An apostrophe after a word in
 * italics is narrow enough to have its middle within the box of that word, and
 * was taken away with it: "Titanic's" became "Avatar s" (2026-12-24). All the
 * stretches that start a glyph there count, because some programs draw a word
 * twice to make it bold.
 */
export function inRun<G>(
  glyphs: Iterable<G>,
  run: RunGeometry,
  seenOf: (glyph: G) => SeenGlyph,
): G[] {
  return glyphsByRun(glyphs, seenOf)(run);
}

/** The letters of a text as they are compared: no spaces, no joiners. */
const lettersOf = (text: string) => [
  ...text.normalize("NFKC").replace(/[\s\p{Cf}]/gu, ""),
];

/** More starts than this at one place are a pile: no program draws one so. */
const MOST_STARTS = 60;

/**
 * Those of the glyphs from `at` on that spell `letters` in full, or null.
 *
 * pdf.js gives an item its text in the order it is drawn, so an item is the
 * glyphs that follow the one it begins with, however wide it says it is. It
 * counts nothing before the first letter with a width on a page: a first line
 * "మా కొత్త పాఠశాలలో" from Word is 77 points there and 15 in its item.
 *
 * A line that runs to the left is turned round in the item, so the letters may
 * come in any order; and a glyph without a letter counts for one, whatever
 * pdf.js reads it as.
 */
function spelledAt(
  letters: readonly string[],
  at: number,
  charsOf: (i: number) => readonly string[] | null,
): number[] | null {
  const left = new Map<string, number>();
  for (const ch of letters) left.set(ch, (left.get(ch) ?? 0) + 1);
  let read = 0;
  const out: number[] = [];
  for (let i = at; read < letters.length; i++) {
    const chars = charsOf(i);
    if (!chars) return null;
    out.push(i);
    read += chars.length;
    if (read > letters.length) return null;
    for (const ch of chars) {
      if (ch === "") continue;
      const n = left.get(ch) ?? 0;
      if (n === 0) return null;
      left.set(ch, n - 1);
    }
  }
  return out;
}

/** {@link inRun} for many runs of one page: the glyphs are sorted once. */
export function glyphsByRun<G>(
  glyphs: Iterable<G>,
  seenOf: (glyph: G) => SeenGlyph,
  textOf?: (glyph: G) => string,
): (run: RunGeometry) => G[] {
  const all = [...glyphs];
  const seen = all.map(seenOf);
  const chars = new Map<number, string[]>();
  const charsOf = (i: number) => {
    if (i >= all.length) return null;
    let own = chars.get(i);
    if (!own) {
      const text = textOf!(all[i]!);
      chars.set(i, (own = text === "" ? [""] : lettersOf(text)));
    }
    return own;
  };
  const starts = byPlace(seen.map((s) => (s.goes === "alone" ? null : s.from)));
  const places = byPlace(
    seen.map((s) => (s.goes === "with the last" ? null : s)),
  );
  const withIt = new Map<number, number[]>();
  let last = -1;
  seen.forEach(({ goes }, i) => {
    if (goes === "with the last") {
      const marks = withIt.get(last);
      if (marks) marks.push(i);
      else withIt.set(last, [i]);
    } else if (goes !== "alone") last = i;
  });
  return (run) => {
    const frame = frameOf(run);
    if (!frame) return [];
    const length = lengthOf(run);
    const stretches = new Set<object>();
    const begins: number[] = [];
    for (const i of starts(run, -0.2, -0.2, 0.2, 0.2)) {
      const { from, stretch } = seen[i]!;
      const p = frame(from.x, from.y);
      if (!(Math.abs(p.x) <= 0.1 && Math.abs(p.y) <= 0.1)) continue;
      stretches.add(stretch);
      begins.push(i);
    }
    const spelled = new Set<number>();
    const letters = textOf && run.str ? lettersOf(run.str) : [];
    if (letters.length > 0 && begins.length <= MOST_STARTS)
      for (const at of begins)
        for (const i of spelledAt(letters, at, charsOf) ?? []) spelled.add(i);
    // A mark that ends the item before stands where this one begins.
    const others = new Set(
      spelled.size > 0 ? begins.filter((i) => !spelled.has(i)) : [],
    );
    const taken: number[] = [];
    for (const i of places(run, -0.2, -0.45, length + 0.2, 1.05)) {
      const { x, y, goes, stretch } = seen[i]!;
      if (goes === "no width" && run.width !== 0) continue;
      if (stretches.size > 0 && !stretches.has(stretch)) continue;
      if (!inBox(frame(x, y), length)) continue;
      taken.push(i);
      if (goes !== "alone")
        for (const mark of withIt.get(i) ?? []) taken.push(mark);
    }
    for (const i of taken) if (!others.has(i)) spelled.add(i);
    return [...spelled].sort((i, j) => i - j).map((i) => all[i]!);
  };
}

const runFinders = new WeakMap<
  StreamAnalysis,
  (run: RunGeometry) => GlyphRef[]
>();

/** The glyphs a run painted, and the marks that are drawn on its letters. */
export function glyphsInRun(
  page: StreamAnalysis,
  run: RunGeometry,
): GlyphRef[] {
  let find = runFinders.get(page);
  if (!find) runFinders.set(page, (find = runFinder(page)));
  return find(run);
}

function runFinder(page: StreamAnalysis): (run: RunGeometry) => GlyphRef[] {
  const all = [...allGlyphs(page)];
  const glyph = ({ show, index }: GlyphRef) => show.glyphs[index]!;
  const byRun = glyphsByRun(
    all,
    (g) => glyph(g).seen,
    (g) => glyph(g).unicode,
  );
  const marks = new Map<SeenGlyph, number[]>();
  all.forEach((g, i) => {
    const { on } = glyph(g);
    if (!on) return;
    const beside = marks.get(on);
    if (beside) beside.push(i);
    else marks.set(on, [i]);
  });
  const placeOf = new Map(all.map((g, i) => [g, i]));
  return (run) => {
    const own = new Set<number>();
    for (const g of byRun(run)) {
      own.add(placeOf.get(g)!);
      for (const i of marks.get(glyph(g).seen) ?? []) own.add(i);
    }
    return [...own].sort((i, j) => i - j).map((i) => all[i]!);
  };
}

/** Visible text: render modes 3 (invisible) and 7 (clip only) paint nothing. */
export function isVisibleShow(show: TextShow): boolean {
  return show.tr !== 3 && show.tr !== 7;
}
