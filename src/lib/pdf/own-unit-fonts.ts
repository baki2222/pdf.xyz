/**
 * How large, how heavy and how slanted the words of a Type 3 font look.
 *
 * Every other kind of font has 1,000 units to its size. A Type 3 font has the
 * units its maker chose (`/FontMatrix`) and often no name. Until 2026-12-27
 * each was read as if it had 1,000: a 24 pt heading that Chrome had made bold
 * itself (2,048 units) arrived in PowerPoint as 11.7 pt, and not bold; a page
 * of LaTeX's bitmap letters at ten times its size.
 *
 * ── THE SIZE ────────────────────────────────────────────────────────────────
 *
 * {@link emOf}: one unit of text space, the number beside `Tf`, is the size a
 * person would name. Chrome, cairo, pdfTeX and Matplotlib write it so. The
 * letters are asked whether that holds, because dvips does not: it draws in
 * pixels and has the size in the text matrix. If they are drawn at between 0.55
 * and 1.8 times what letters of that size measure, the maker is believed, to the
 * last digit. A face with small capitals or tall ones is inside that; a font in
 * pixels is ten times outside. A maker whose units are those of a font file
 * (256 to 16,384, whole) is believed further, between 0.2 and 5 times. A box
 * round a letter can be wrong, and bars are higher than letters, so the widths
 * have a say too: they move the line along, and are right. In any other case the
 * size is what the letters say, by the height of capitals and tall letters, then
 * small ones, then the height of the signs of arithmetic.
 *
 * ── THE WEIGHT AND THE SLANT ────────────────────────────────────────────────
 *
 * {@link shapeOf}: Chrome's own bold has no word in the file that says so (its
 * `/FontWeight` is the font's, 400). But it is drawn by going round each
 * outline with a pen a 32nd of the size wide: a glyph has three outlines for
 * each of its own, that one, one a 64th of the size outside it and one inside.
 * No type designer draws that. A slant made by the system is in the outlines:
 * their upright strokes all lean by the same amount. What the file does say, a
 * weight of 600 or an italic angle, is read by `./own-unit-facts`.
 *
 * Works on what pdf.js hands over for a page (6.2.108), and must be asked
 * before the page is drawn: drawing replaces the outlines by the canvas's own.
 */

/** What this reads of a pdf.js font. */
export interface OwnUnitFont {
  loadedName?: string;
  isType3Font?: boolean;
  fontMatrix?: readonly number[];
  charProcOperatorList?: Readonly<Record<string, GlyphOps>>;
}
interface GlyphOps {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<ArrayLike<unknown> | null>;
}
/** The operators of pdf.js that are looked at. */
export interface GlyphOperators {
  save: number;
  restore: number;
  transform: number;
  constructPath: number;
  setCharWidthAndBounds: number;
  paintImageMaskXObject: number;
  paintInlineImageXObject: number;
  paintImageXObject: number;
}

type Box = [x0: number, y0: number, x1: number, y1: number];

/** One glyph: what it says, and how far it goes above and below the line. */
export interface LetterBox {
  text: string;
  /** In units of text space, above the baseline positive. */
  top: number;
  bottom: number;
}

/** How far a letter moves the next one, in units of text space. */
interface LetterWidth {
  text: string;
  width: number;
}

/** So many glyphs of a font are looked at. */
const MAX_GLYPHS = 256;
/** So many numbers of outlines are read of one font. */
const MAX_NUMBERS = 200_000;
/**
 * A glyph of more outlines is not asked whether it was made bold: each is held
 * against each other one. The most complex signs have some 60, so 180 in bold.
 */
const MAX_OUTLINES = 300;

const median = (values: readonly number[]): number =>
  [...values].sort((a, b) => a - b)[values.length >> 1]!;

/*
 * Heights in a font of size 1, those of Computer Modern: nearly every font
 * whose size has to be judged is one of its bitmaps. Others are near: capitals
 * 0.66 (Times) to 0.73 (Verdana).
 */
const TALL = /^[A-Zbdfhkl]$/;
const FIGURE = /^[0-9]$/;
const SMALL = /^[acegmnopqrsuvwxyz]$/;
/** Signs centred on the middle of a line of arithmetic. */
const CENTRED = /^[\p{Sm}•·∙–—-]$/u;
const ANY_LETTER = /^\p{L}/u;

/** The size the letters say, in units of text space; null: none can say. */
function sizeByLetters(all: readonly LetterBox[]): number | null {
  // Below the line for the most part: large signs under the codes of letters, or
  // letters that the text matrix turns up. Either way they are as high as deep.
  const middles = all
    .filter((l) => ANY_LETTER.test(l.text) || FIGURE.test(l.text))
    .map((l) => l.top + l.bottom);
  const letters =
    middles.length > 0 && median(middles) < 0
      ? all.map((l) => ({ ...l, top: -l.bottom, bottom: -l.top }))
      : all;
  const by = (test: RegExp, height: (l: LetterBox) => number) =>
    letters.filter((l) => test.test(l.text)).map(height);
  const kinds = [
    [
      ...by(TALL, (l) => l.top / 0.69),
      ...by(FIGURE, (l) => l.top / 0.655),
      ...by(/^[А-ЯΑ-ΩÀ-ÖØ-Þ]$/u, (l) => (l.top - Math.max(0, l.bottom)) / 0.75),
    ],
    by(SMALL, (l) => l.top / 0.445),
    // Scripts without small letters: from the foot of the glyph to its head.
    by(ANY_LETTER, (l) => (l.top - l.bottom) / 0.75),
    by(CENTRED, (l) => (l.top + l.bottom) / 2 / 0.25),
  ];
  for (const kind of kinds) {
    const sizes = kind.filter((v) => v > 0 && Number.isFinite(v));
    if (sizes.length > 0) return median(sizes);
  }
  return null;
}

/**
 * The same from how wide the letters are: a reader that leaves pictures out has
 * a bitmap font without its glyphs. 1 where the maker can be believed.
 */
function sizeByWidths(widths: readonly LetterWidth[]): number | null {
  const by = (test: RegExp, em: (l: LetterWidth) => number) =>
    widths.filter((l) => l.width > 0 && test.test(l.text)).map(em);
  const letters = by(
    /^[A-Za-z0-9]$/,
    (l) => l.width / (/[A-Z]/.test(l.text) ? 0.72 : 0.5),
  );
  if (letters.length > 0) {
    const said = median(letters);
    return said >= 0.4 && said <= 2.5 ? 1 : said;
  }
  // Points, brackets and pictures: only pixels are so far from the size.
  const signs = by(/./su, (l) => l.width / 0.35);
  if (signs.length === 0) return null;
  const said = median(signs);
  return said >= 0.1 && said <= 12 ? 1 : said;
}

/** Are these the units of a font file, taken over as they are? */
function fontFileUnits(perUnit: number): boolean {
  const units = 1 / perUnit;
  return (
    units >= 255.9 &&
    units <= 16_385 &&
    Math.abs(units - Math.round(units)) < 1e-3 * units ** 0.5
  );
}

/**
 * The size a person would name, in units of text space (see the docblock):
 * 1 when the number beside `Tf` is it. `perUnit` is the height of one glyph
 * unit in text space.
 */
export function emOf(
  perUnit: number,
  letters: readonly LetterBox[],
  widths: readonly LetterWidth[] = [],
): number {
  const high = sizeByLetters(letters);
  const [least, most] = fontFileUnits(Math.abs(perUnit))
    ? [0.2, 5]
    : [0.55, 1.8];
  if (high !== null && high >= least && high <= most) return 1;
  const wide = sizeByWidths(widths);
  if (high === null || wide === 1) return wide ?? 1;
  // No letter is four times as high for its width as another font's.
  return wide !== null && Math.abs(Math.log2(high / wide)) > 2 ? wide : high;
}

/** A glyph's box as {@link emOf} takes it; `perUnit` as there. */
export function letterBox(
  text: string,
  [, y0, , y1]: Box,
  perUnit: number,
): LetterBox {
  const [a, b] = [y0 * perUnit, y1 * perUnit];
  return { text, top: Math.max(a, b), bottom: Math.min(a, b) };
}

const times = (a: readonly number[], b: readonly number[]): number[] => [
  a[0]! * b[0]! + a[2]! * b[1]!,
  a[1]! * b[0]! + a[3]! * b[1]!,
  a[0]! * b[2]! + a[2]! * b[3]!,
  a[1]! * b[2]! + a[3]! * b[3]!,
  a[0]! * b[4]! + a[2]! * b[5]! + a[4]!,
  a[1]! * b[4]! + a[3]! * b[5]! + a[5]!,
];
const widen = (box: Box | null, x: number, y: number): Box =>
  box
    ? [
        Math.min(box[0], x),
        Math.min(box[1], y),
        Math.max(box[2], x),
        Math.max(box[3], y),
      ]
    : [x, y, x, y];

/** The box of a glyph in its own units, or null when it draws nothing. */
export function glyphBox(ops: GlyphOps, OPS: GlyphOperators): Box | null {
  let box: Box | null = null;
  let at = [1, 0, 0, 1, 0, 0];
  const saved: number[][] = [];
  const add = ([x0, y0, x1, y1]: Box) => {
    for (const [x, y] of [
      [x0, y0],
      [x1, y0],
      [x0, y1],
      [x1, y1],
    ] as [number, number][])
      box = widen(
        box,
        at[0]! * x + at[2]! * y + at[4]!,
        at[1]! * x + at[3]! * y + at[5]!,
      );
  };
  for (let i = 0; i < ops.fnArray.length; i++) {
    const args = ops.argsArray[i] ?? [];
    switch (ops.fnArray[i]) {
      case OPS.setCharWidthAndBounds: {
        // pdf.js has left out a box without a height already.
        const [, , x0, y0, x1, y1] = Array.from(args as ArrayLike<number>);
        return [
          Math.min(x0!, x1!),
          Math.min(y0!, y1!),
          Math.max(x0!, x1!),
          Math.max(y0!, y1!),
        ];
      }
      case OPS.save:
        saved.push(at);
        break;
      case OPS.restore:
        at = saved.pop() ?? at;
        break;
      case OPS.transform:
        at = times(at, Array.from(args as ArrayLike<number>));
        break;
      case OPS.constructPath: {
        // The path itself: beside a small bitmap pdf.js made a path of, the
        // reach it gives is in pixels, and its path in parts of the picture.
        const path = piecesOf(args[1]);
        for (const outline of (path && readPath(path)?.boxes) ?? [])
          add(outline);
        break;
      }
      case OPS.paintImageMaskXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageXObject:
        add([0, 0, 1, 1]);
        break;
    }
  }
  return box;
}

/** What a glyph's outlines are: each one's box, and its straight strokes. */
interface Outlines {
  boxes: Box[];
  /** Straight pieces that go up more than across: how far, and across. */
  strokes: { up: number; across: number }[];
  numbers: number;
}

/** pdf.js's own numbers for the pieces of a path (`DrawOPS`). */
const PIECE_LENGTH = [2, 2, 6, 4, 0];

/** The numbers of a path; null: it was drawn already, and they are gone. */
function piecesOf(arg: unknown): ArrayLike<number> | null {
  const path = (arg as ArrayLike<unknown> | null | undefined)?.[0];
  return ArrayBuffer.isView(path) || Array.isArray(path)
    ? (path as unknown as ArrayLike<number>)
    : null;
}

function readPath(p: ArrayLike<number>): Outlines | null {
  const out: Outlines = { boxes: [], strokes: [], numbers: p.length };
  let x = 0;
  let y = 0;
  let box: Box | null = null;
  for (let k = 0; k < p.length;) {
    const piece = p[k++]!;
    const length = PIECE_LENGTH[piece];
    if (length === undefined || k + length > p.length) return null;
    if (length === 0) continue;
    const [nx, ny] = [p[k + length - 2]!, p[k + length - 1]!];
    if (piece === 0) {
      if (box) out.boxes.push(box);
      box = null;
    } else if (piece === 1 && Math.abs(ny - y) > 1.2 * Math.abs(nx - x))
      out.strokes.push({
        up: Math.abs(ny - y),
        across: (nx - x) * Math.sign(ny - y),
      });
    box = widen(box, nx, ny);
    [x, y] = [nx, ny];
    k += length;
  }
  if (box) out.boxes.push(box);
  return out;
}

function outlinesOf(ops: GlyphOps, OPS: GlyphOperators): Outlines | null {
  const out: Outlines = { boxes: [], strokes: [], numbers: 0 };
  for (let i = 0; i < ops.fnArray.length; i++) {
    if (ops.fnArray[i] !== OPS.constructPath) continue;
    const path = piecesOf(ops.argsArray[i]?.[1]);
    const read = path && readPath(path);
    if (!read) return null;
    out.numbers += read.numbers;
    for (const b of read.boxes) out.boxes.push(b);
    for (const stroke of read.strokes) out.strokes.push(stroke);
  }
  return out;
}

/** How far inside `outer` each side of `inner` is. */
const gapsOf = (inner: Box, outer: Box) => [
  inner[0] - outer[0],
  inner[1] - outer[1],
  outer[2] - inner[2],
  outer[3] - inner[3],
];

/**
 * Has an outline of these one `by` outside it, and one more between that and as
 * far inside? On the outside a sharp corner may jut out on one side. The inner
 * line is drawn through corners, and of a stroke thinner than the pen it comes
 * out on the far side, short of the outer one.
 */
function wentRound({ boxes }: Outlines, by: number): boolean {
  if (boxes.length % 3 !== 0) return false;
  const slack = 0.35 * by;
  return boxes.some((own, i) => {
    const outer = boxes.findIndex(
      (box) =>
        gapsOf(own, box).filter((gap) => Math.abs(gap - by) <= slack).length >=
        3,
    );
    return (
      outer >= 0 &&
      boxes.some(
        (box, k) =>
          k !== i &&
          k !== outer &&
          gapsOf(box, own).every((gap) => gap > -by && gap < by + slack),
      )
    );
  });
}

export interface Shape {
  /** Made bold by the program that wrote the page. */
  bold: boolean;
  /** Its upright strokes lean to the right. */
  italic: boolean;
}

/**
 * What the outlines of a font say of its weight and slant. `em` is its size in
 * units of text space ({@link emOf}). Null when they cannot be read.
 */
export function shapeOf(
  font: OwnUnitFont,
  em: number,
  OPS: GlyphOperators,
): Shape | null {
  const [a = 0.001, b = 0, c = 0, d = 0.001] = font.fontMatrix ?? [];
  const units = em / Math.abs(d || 0.001);
  let numbers = 0;
  let asked = 0;
  let round = 0;
  const slopes: { slope: number; weight: number }[] = [];
  for (const ops of Object.values(font.charProcOperatorList ?? {}).slice(
    0,
    MAX_GLYPHS,
  )) {
    const outlines = outlinesOf(ops, OPS);
    if (!outlines) return null;
    if ((numbers += outlines.numbers) > MAX_NUMBERS) break;
    // A stroke without a bend is one outline still, bold or not: not asked.
    if (outlines.boxes.length >= 3 && outlines.boxes.length <= MAX_OUTLINES) {
      asked++;
      if (wentRound(outlines, units / 64)) round++;
    }
    for (const { up, across } of outlines.strokes)
      if (up > units / 5)
        // As the font's matrix has it: Chrome's glyphs stand on their heads.
        slopes.push({
          slope: (a * across + c * up) / (b * across + d * up),
          weight: up,
        });
  }
  return { bold: round > 0 && round >= asked / 2, italic: leans(slopes) };
}

/** Do three fifths of the strokes lean to the right by the same amount? */
function leans(slopes: { slope: number; weight: number }[]): boolean {
  const all = slopes.reduce((sum, s) => sum + s.weight, 0);
  if (all === 0) return false;
  const right = slopes
    .filter((s) => s.slope > 0.1 && s.slope < 0.5)
    .sort((a, b) => a.slope - b.slope);
  let from = 0;
  let held = 0;
  for (const s of right) {
    held += s.weight;
    while (s.slope - right[from]!.slope > 0.04) held -= right[from++]!.weight;
    if (held >= 0.6 * all) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ *
 *  A page of pdf.js
 * ------------------------------------------------------------------ */

/** The operators a page's own list is read by. */
export interface PageOperators extends GlyphOperators {
  setFont: number;
  setGState: number;
  showText: number;
  nextLineShowText: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
  beginGroup: number;
  endGroup: number;
}
interface PageOps {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<ArrayLike<unknown> | null>;
}
interface PageGlyph {
  unicode?: unknown;
  width?: number;
  operatorListId?: string | number;
}

/** What a Type 3 font looks like. */
export interface OwnLook extends Shape {
  /** The size a person would name, in units of text space. */
  em: number;
  /** Its narrow letters are as wide as its wide ones. */
  mono: boolean;
}

/** What was found of a font before it was drawn: its outlines are gone then. */
interface Found {
  em?: number;
  mono?: boolean;
  shape?: Shape | null;
}
const known = new WeakMap<object, Found>();

const NARROW = /^[ijlI]$/;
const WIDE = /^[mwMW]$/;

/**
 * Each font id's glyphs that `ops` shows, by what they say. The font is part of
 * the state a page saves and restores.
 */
function shownBy(OPS: PageOperators, { fnArray, argsArray }: PageOps) {
  const shown = new Map<string, Map<string, PageGlyph & { unicode: string }>>();
  const saved: string[] = [];
  let font = "";
  for (let i = 0; i < fnArray.length; i++) {
    const args = argsArray[i] ?? [];
    switch (fnArray[i]) {
      case OPS.save:
      case OPS.paintFormXObjectBegin:
      case OPS.beginGroup:
        saved.push(font);
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
      case OPS.endGroup:
        font = saved.pop() ?? font;
        break;
      case OPS.setFont:
        font = String(args[0]);
        break;
      case OPS.setGState:
        for (const [key, value] of (args[0] ?? []) as [string, unknown][])
          if (key === "Font") font = String((value as unknown[])[0]);
        break;
      case OPS.showText:
      case OPS.nextLineShowText:
        for (const item of (args[0] ?? []) as (PageGlyph | number | null)[]) {
          if (!item || typeof item === "number") continue;
          const { unicode, width, operatorListId: id } = item;
          if (id === undefined || id === null || typeof unicode !== "string")
            continue;
          let glyphs = shown.get(font);
          if (!glyphs) shown.set(font, (glyphs = new Map()));
          if (glyphs.size < MAX_GLYPHS)
            glyphs.set(String(id), { unicode, width });
        }
        break;
    }
  }
  return shown;
}

/**
 * How the Type 3 fonts of one page look; null for every other kind of font. A
 * font found once keeps its size on every later page.
 */
export function ownLooks(
  OPS: PageOperators,
  ops: PageOps,
): (font: OwnUnitFont | null | undefined) => OwnLook | null {
  let shown: ReturnType<typeof shownBy> | undefined;
  return (font) => {
    if (!font?.isType3Font) return null;
    let found = known.get(font);
    if (!found) known.set(font, (found = {}));
    // Flattened to a line, or to nothing: no one sees these letters.
    const fm = font.fontMatrix;
    if (fm && !(fm[0]! * fm[3]! - fm[1]! * fm[2]!))
      return { em: 0, mono: false, bold: false, italic: false };
    let { em, mono } = found;
    if (em === undefined || mono === undefined) {
      const perUnit = font.fontMatrix?.[3] || 0.001;
      const letters: LetterBox[] = [];
      shown ??= shownBy(OPS, ops);
      const glyphs =
        shown.get(font.loadedName ?? "") ?? new Map<string, never>();
      for (const [glyph, { unicode: text }] of glyphs) {
        const drawn = font.charProcOperatorList?.[glyph];
        const box = drawn && glyphBox(drawn, OPS);
        if (!box) continue;
        letters.push(letterBox(text, box, perUnit));
      }
      const across = Math.abs(font.fontMatrix?.[0] || 0.001);
      em = emOf(
        perUnit,
        letters,
        [...glyphs.values()].map(({ unicode: text, width = 0 }) => ({
          text,
          width: width * across,
        })),
      );
      const wide = new Map<string, number | undefined>();
      for (const { unicode, width } of glyphs.values())
        if (/^[A-Za-z]$/.test(unicode)) wide.set(unicode, width);
      const texts = [...wide.keys()];
      // Four letters as wide as an "i" are chance in no face but such a one.
      mono =
        texts.some((t) => NARROW.test(t)) &&
        (texts.some((t) => WIDE.test(t)) || texts.length > 4) &&
        new Set(wide.values()).size === 1;
      if (letters.some((l) => ANY_LETTER.test(l.text) || FIGURE.test(l.text)))
        Object.assign(found, { em, mono });
    }
    if (found.shape === undefined) found.shape = shapeOf(font, em, OPS);
    return {
      em,
      mono,
      bold: !!found.shape?.bold,
      italic: !!found.shape?.italic,
    };
  };
}

/** The lean of a text matrix past which its words are slanted: 6 degrees. */
const LEAN = 0.1;

/**
 * Does `m` slant what is drawn in it to the right, as Chrome does for an italic
 * the font has not got? To the right of its own line: a mirrored one too.
 */
export function leansRight(m: readonly number[]): boolean {
  const [a, b, c, d] = m as [number, number, number, number];
  const lean = (a * c + b * d) / Math.abs(a * d - b * c);
  return lean > LEAN && lean < 1;
}
