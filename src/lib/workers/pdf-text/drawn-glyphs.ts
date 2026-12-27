/**
 * Where a page draws each of its glyphs, by pdf.js under Node: what
 * `./drawn-stretches` reads words by (2026-12-27).
 *
 * The page reader of the Office exports (`../pdf-office-export/page-scan`) is
 * not used for this. It leaves out what a crop or a clip hides and glyphs the
 * file names no letter for, and it knows neither a glyph's code nor its text
 * object. It also runs after the words are read, on another copy of the
 * document, and only for two of the three tools that need this. So a page of
 * PDF to Word with an Indian script is walked twice, and any other once.
 *
 * It runs where that reader runs: in the process of its own that a visitor's
 * PDF is read in (`../isolate/runner`), and never decodes a picture.
 */
import { ownLooks, type OwnUnitFont } from "@/lib/pdf/own-unit-fonts";
import { openNodePdf, type NodePdfPage } from "../pdf-office-export/pdfjs-node";
import type { DrawnGlyph } from "./drawn-stretches";

/** So many glyphs on one page are read; a page with more stays as it is. */
export const MAX_PAGE_GLYPHS = 50_000;

/** A page to read, by its number, and its size as poppler gives it. */
export interface PageOfWords {
  pageNumber: number;
  width: number;
  height: number;
}

/** A page's glyphs as drawn; `null` for one on no upright line. */
export type PageGlyphs = (DrawnGlyph | null)[];

/**
 * Reads `pages` one at a time and hands each to `give`, or null where a page
 * has too many glyphs or cannot be placed. Stops at `deadline`.
 */
export type GlyphReader = (
  bytes: Uint8Array,
  pages: readonly PageOfWords[],
  deadline: number,
  give: (pageNumber: number, glyphs: PageGlyphs | null) => Promise<void>,
) => Promise<void>;

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const mul = (a: readonly number[], b: readonly number[]): Matrix => [
  a[0]! * b[0]! + a[2]! * b[1]!,
  a[1]! * b[0]! + a[3]! * b[1]!,
  a[0]! * b[2]! + a[2]! * b[3]!,
  a[1]! * b[2]! + a[3]! * b[3]!,
  a[0]! * b[4]! + a[2]! * b[5]! + a[4]!,
  a[1]! * b[4]! + a[3]! * b[5]! + a[5]!,
];

/** What this reads of a font and a glyph of pdf.js. */
interface FontLike extends OwnUnitFont {
  vertical?: boolean;
}
interface GlyphLike {
  width?: number;
  isSpace?: boolean;
  unicode?: unknown;
  originalCharCode?: number;
}

interface TextState {
  ctm: Matrix;
  font: FontLike | null;
  /** The font's size, and 1 or -1 for the way it runs. */
  size: number;
  way: number;
  hScale: number;
  charSpacing: number;
  wordSpacing: number;
  leading: number;
  rise: number;
  matrix: readonly number[];
  x: number;
  y: number;
  lineX: number;
  lineY: number;
}

const freshState = (ctm: Matrix): TextState => ({
  ctm,
  font: null,
  size: 0,
  way: 1,
  hScale: 1,
  charSpacing: 0,
  wordSpacing: 0,
  leading: 0,
  rise: 0,
  matrix: IDENTITY,
  x: 0,
  y: 0,
  lineX: 0,
  lineY: 0,
});

type Ops = Awaited<ReturnType<typeof openNodePdf>>["pdfjs"]["OPS"];
interface OpList {
  fnArray: number[];
  argsArray: (unknown[] | null)[];
}

/** The ids of the fonts a page's operators ask for. */
function fontIds(OPS: Ops, { fnArray, argsArray }: OpList): Set<string> {
  const ids = new Set<string>();
  fnArray.forEach((fn, i) => {
    const args = argsArray[i];
    if (fn === OPS.setFont) ids.add(String(args?.[0]));
    if (fn !== OPS.setGState) return;
    for (const [key, value] of (args?.[0] ?? []) as [string, unknown][])
      if (key === "Font") ids.add(String((value as unknown[])[0]));
  });
  return ids;
}

/** The fonts themselves: pdf.js hands them over a moment after the operators. */
async function fontsOf(page: NodePdfPage, ids: ReadonlySet<string>) {
  const pool = page.commonObjs as unknown as {
    get(id: string, use: (font: FontLike | null) => void): unknown;
  };
  const fonts = new Map<string, FontLike | null>();
  await Promise.all(
    [...ids].map(
      (id) =>
        new Promise<void>((resolve) => {
          pool.get(id, (font) => {
            fonts.set(id, font);
            resolve();
          });
        }),
    ),
  );
  return fonts;
}

/** Every glyph the operators draw, in order; null when there are too many. */
function walk(
  OPS: Ops,
  { fnArray, argsArray }: OpList,
  base: Matrix,
  fonts: ReadonlyMap<string, FontLike | null>,
  most: number,
): PageGlyphs | null {
  const out: PageGlyphs = [];
  let st = freshState(base);
  let stack: TextState[] = [];
  let object = 0;
  const lookOf = ownLooks(OPS, { fnArray, argsArray });

  const show = (list: readonly unknown[]): boolean => {
    const { font } = st;
    if (!font || !st.size) return true;
    const perUnit = font.fontMatrix ?? [0.001, 0, 0, 0.001, 0, 0];
    const widths = st.size * perUnit[0]!;
    const across = st.hScale * st.way;
    const t = mul(st.ctm, st.matrix);
    // Only a Type 3 font has units of its own.
    const em = lookOf(font)?.em ?? Math.abs(perUnit[3]!) * 1000;
    const size = st.size * em * Math.hypot(t[2], t[3]);
    const upright =
      !font.vertical &&
      t[0] * across > 0 &&
      Math.abs(t[1]) <= 1e-3 * Math.abs(t[0]) &&
      size > 0 &&
      Number.isFinite(size);
    const name = font.loadedName ?? "";
    let x = 0;
    for (const item of list) {
      if (typeof item === "number") {
        x += ((font.vertical ? 1 : -1) * item * st.size) / 1000;
        continue;
      }
      if (!item) continue;
      if (out.length >= most) return false;
      const g = item as GlyphLike;
      const width = (g.width ?? 0) * widths;
      const at = st.x + x * across;
      const y = st.y + st.rise;
      const start = t[0] * at + t[2] * y + t[4];
      const end = start + t[0] * width * across;
      out.push(
        upright && Number.isFinite(start) && Number.isFinite(end)
          ? {
              object,
              x: start,
              end,
              y: t[1] * at + t[3] * y + t[5],
              size,
              text: typeof g.unicode === "string" ? g.unicode : "",
              shape: `${name} ${g.originalCharCode}`,
              font: name,
            }
          : null,
      );
      const spacing = (g.isSpace ? st.wordSpacing : 0) + st.charSpacing;
      x += width + (font.vertical ? -spacing : spacing) * st.way;
    }
    if (font.vertical) st.y -= x;
    else st.x += x * across;
    return true;
  };
  const moveBy = (x: number, y: number) => {
    st.x = st.lineX += x;
    st.y = st.lineY += y;
  };
  const save = () => {
    stack.push(st);
    st = { ...st };
  };
  const restore = () => {
    st = stack.pop() ?? st;
  };
  const takeFont = (id: unknown, size: number) => {
    st.font = fonts.get(String(id)) ?? null;
    st.size = Math.abs(size);
    st.way = size < 0 ? -1 : 1;
  };
  const turnBy = (m: unknown) => {
    if (m) st.ctm = mul(st.ctm, m as number[]);
  };

  for (const [i, fn] of fnArray.entries()) {
    const args = (argsArray[i] ?? []) as never[];
    switch (fn) {
      case OPS.save:
        save();
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
      case OPS.endGroup:
        restore();
        break;
      case OPS.transform:
        turnBy(args);
        break;
      case OPS.paintFormXObjectBegin:
        save();
        turnBy(args[0]);
        break;
      case OPS.beginGroup:
        save();
        turnBy((args[0] as { matrix?: number[] } | undefined)?.matrix);
        break;
      case OPS.beginAnnotation:
        // Each starts from the page itself: a form field's text is read too.
        stack = [];
        st = freshState(base);
        save();
        turnBy(args[2]);
        turnBy(args[3]);
        break;
      case OPS.beginText:
        object += 1;
        st.matrix = IDENTITY;
        st.x = st.y = st.lineX = st.lineY = 0;
        break;
      case OPS.setCharSpacing:
        st.charSpacing = args[0]!;
        break;
      case OPS.setWordSpacing:
        st.wordSpacing = args[0]!;
        break;
      case OPS.setHScale:
        st.hScale = args[0]! / 100;
        break;
      case OPS.setLeading:
        st.leading = -args[0]!;
        break;
      case OPS.setTextRise:
        st.rise = args[0]!;
        break;
      case OPS.setFont:
        takeFont(args[0], args[1]!);
        break;
      case OPS.setGState:
        for (const [key, value] of (args[0] ?? []) as [string, unknown][])
          if (key === "Font") {
            const [id, size] = value as [unknown, number];
            takeFont(id, size);
          }
        break;
      case OPS.setLeadingMoveText:
        st.leading = args[1]!;
        moveBy(args[0]!, args[1]!);
        break;
      case OPS.moveText:
        moveBy(args[0]!, args[1]!);
        break;
      case OPS.nextLine:
        moveBy(0, st.leading);
        break;
      case OPS.setTextMatrix:
        st.matrix = Array.from(
          (args.length === 1 ? args[0]! : args) as ArrayLike<number>,
        );
        st.x = st.y = st.lineX = st.lineY = 0;
        break;
      case OPS.nextLineShowText:
        moveBy(0, st.leading);
        if (!show(args[0]!)) return null;
        break;
      case OPS.showText:
        if (!show(args[0]!)) return null;
        break;
    }
  }
  return out;
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.01;

/**
 * Is a page shown by pdf.js the whole page poppler measures? It is unless a
 * crop box is smaller than the page. Poppler gives the sides unturned.
 */
const isWholePage = (
  shown: { width: number; height: number },
  { width, height }: PageOfWords,
) =>
  (near(shown.width, width) && near(shown.height, height)) ||
  (near(shown.width, height) && near(shown.height, width));

/** Each page's way from pdf.js's frame into poppler's, or null: unreadable. */
async function mediaFramesOf(
  bytes: Uint8Array,
): Promise<readonly Matrix[] | null> {
  const [{ PDFDocument }, { mediaFrames }] = await Promise.all([
    import("pdf-lib"),
    import("../pdf-office-export/page-inventory"),
  ]);
  try {
    return mediaFrames(
      await PDFDocument.load(bytes, {
        ignoreEncryption: true,
        updateMetadata: false,
        throwOnInvalidObject: false,
      }),
    ) as Matrix[] | null;
  } catch {
    return null;
  }
}

class LateError extends Error {}

/** `work`, or a throw at `deadline`. */
async function by<T>(deadline: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new LateError("the glyphs were not read in time")),
      Math.max(0, deadline - Date.now()),
    );
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** {@link GlyphReader}, with pdf.js. Throws what pdf.js throws. */
export const readDrawnGlyphs: GlyphReader = async (
  bytes,
  pages,
  deadline,
  give,
) => {
  const { pdfjs, doc, close } = await openNodePdf(bytes, { maxImageSize: 1 });
  try {
    let frames: Promise<readonly Matrix[] | null> | undefined;
    for (const asked of pages) {
      if (Date.now() >= deadline) return;
      const page = await by(deadline, doc.getPage(asked.pageNumber));
      const view = page.getViewport({ scale: 1 });
      let base = Array.from(view.transform) as Matrix;
      if (!isWholePage(view, asked)) {
        const frame = (await (frames ??= mediaFramesOf(bytes)))?.[
          asked.pageNumber - 1
        ];
        if (!frame) {
          await give(asked.pageNumber, null);
          continue;
        }
        base = mul(frame, base);
      }
      const list = (await by(deadline, page.getOperatorList())) as OpList;
      const fonts = await by(deadline, fontsOf(page, fontIds(pdfjs.OPS, list)));
      const glyphs = walk(pdfjs.OPS, list, base, fonts, MAX_PAGE_GLYPHS);
      page.cleanup();
      await give(asked.pageNumber, glyphs);
    }
  } finally {
    await close();
  }
};
