import { answeredFields } from "./form-answers";
import { PdfPartMissingError, rethrowPartMissing } from "./part-missing";
import { loadPdfjs } from "./pdfjs";
import {
  extractedTextToMarkdown,
  MARKDOWN_LINK_SCHEMES,
  type LinkWords,
  type MarkdownLink,
  type MarkdownTable,
  type PdfToMarkdownInput,
  type PdfToMarkdownOptions,
  type PdfToMarkdownResult,
} from "./pdf-to-markdown";
import { tablesOfPage } from "./pdf-to-markdown-tables";
import { fontStyleOf, type FontStyle } from "./pdf-to-markdown-emphasis";
import {
  extractPdfLines,
  type PageAlsoRead,
  type PageReadControl,
  type PdfTextReader,
  type TextItemLike,
} from "./text";

/**
 * PDF to Markdown's reader: each page's lines through `extractPdfLines` (the
 * route PDF to Text's reading-order fixtures run), plus the links on that
 * page, read from the same open pdf.js page.
 *
 * Its own module, because `./text` is shared with PDF to Text, Compare and
 * the AI tools, none of which read links; only this tool's chunk imports it.
 */

/**
 * A word is inside a link when at least this share of its letters' centres
 * fall inside the link's box. Letter positions are ESTIMATED (an item's width
 * spread evenly over its characters), so a word on the edge of the box is
 * decided by its majority rather than by one letter's guessed position.
 */
const WORD_INSIDE_SHARE = 0.5;

/** What pdf.js's `getAnnotations()` gives for an annotation, as read here. */
export interface AnnotationLike {
  subtype?: unknown;
  url?: unknown;
  rect?: unknown;
  quadPoints?: unknown;
}

interface Rect {
  left: number;
  right: number;
  bottom: number;
  top: number;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function rectOf(values: ArrayLike<unknown>, at = 0, count = 4): Rect | null {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = at; i < at + count * 2; i += 2) {
    const x = values[i];
    const y = values[i + 1];
    if (!finite(x) || !finite(y)) return null;
    xs.push(x);
    ys.push(y);
  }
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    bottom: Math.min(...ys),
    top: Math.max(...ys),
  };
}

/** A link's boxes: its QuadPoints when it has them (one per line), else its Rect. */
function linkBoxes(annotation: AnnotationLike): Rect[] {
  const quads = annotation.quadPoints;
  if (
    quads &&
    typeof quads === "object" &&
    "length" in quads &&
    typeof quads.length === "number" &&
    quads.length > 0 &&
    quads.length % 8 === 0
  ) {
    const boxes: Rect[] = [];
    for (let i = 0; i < quads.length; i += 8) {
      const box = rectOf(quads as ArrayLike<unknown>, i);
      if (box) boxes.push(box);
    }
    if (boxes.length) return boxes;
  }
  const rect = annotation.rect;
  if (rect && typeof rect === "object" && "length" in rect) {
    const box = rectOf(rect as ArrayLike<unknown>, 0, 2);
    if (box) return [box];
  }
  return [];
}

function safeUrl(url: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  try {
    const parsed = new URL(url);
    return (MARKDOWN_LINK_SCHEMES as readonly string[]).includes(
      parsed.protocol,
    )
      ? url
      : null;
  } catch {
    return null;
  }
}

/**
 * The words each web link on a page covers, in the order pdf.js stores the
 * text, with the link's vertical extent so the converter can match it to the
 * block it sits in.
 *
 * Only upright text is read: a rotated item's width does not run along x.
 */
export function linksFromPage(
  items: readonly TextItemLike[],
  annotations: readonly AnnotationLike[],
): MarkdownLink[] {
  const links: MarkdownLink[] = [];
  for (const annotation of annotations) {
    if (annotation.subtype !== "Link") continue;
    const url = safeUrl(annotation.url);
    if (!url) continue;
    const words = linkWords(items, annotation);
    if (words) links.push({ ...words, url });
  }
  return links;
}

/** The words one link annotation covers and where they sit, or null. */
export function linkWords(
  items: readonly TextItemLike[],
  annotation: AnnotationLike,
): LinkWords | null {
  const boxes = linkBoxes(annotation);
  if (!boxes.length) return null;
  const words: string[] = [];
  for (const item of items) {
    words.push(...wordsInside(item, boxes));
  }
  const text = words.join(" ").trim();
  if (!text) return null;
  return {
    text,
    top: Math.max(...boxes.map((b) => b.top)),
    bottom: Math.min(...boxes.map((b) => b.bottom)),
  };
}

/** The words of one item that sit inside any of `boxes`. */
function wordsInside(item: TextItemLike, boxes: readonly Rect[]): string[] {
  const str = item.str;
  const t = item.transform;
  if (typeof str !== "string" || !str.trim() || !Array.isArray(t)) return [];
  const [a, b, c, d, x, y] = t as unknown[];
  if (!finite(a) || !finite(d) || !finite(x) || !finite(y)) return [];
  if (b !== 0 || c !== 0 || a <= 0) return [];
  const width = finite(item.width) && item.width > 0 ? item.width : 0;
  if (!width) return [];
  const height =
    finite(item.height) && item.height > 0 ? item.height : Math.abs(d);
  // Where the letters sit vertically: a little above the baseline.
  const mid = y + height * 0.35;
  const rows = boxes.filter((box) => mid >= box.bottom && mid <= box.top);
  if (!rows.length) return [];

  const chars = [...str];
  const pitch = width / chars.length;
  // In reading order a letter is not where the item's width says it is.
  const centers = item.place?.centers.filter(
    (_, i) => !/[\udc00-\udfff]/.test(str[i]!),
  );
  const inside = chars.map((_, i) => {
    const cx = centers?.[i] ?? x + pitch * (i + 0.5);
    return rows.some((box) => cx >= box.left && cx <= box.right);
  });

  const words: string[] = [];
  let i = 0;
  while (i < chars.length) {
    if (/\s/.test(chars[i]!)) {
      i += 1;
      continue;
    }
    let end = i;
    while (end < chars.length && !/\s/.test(chars[end]!)) end += 1;
    const span = inside.slice(i, end);
    if (span.filter(Boolean).length >= span.length * WORD_INSIDE_SHARE) {
      // Trim punctuation the box does not cover ("here." → "here"); letters
      // are kept whatever their estimated position.
      let s = i;
      let e = end;
      while (s < e && !inside[s] && /\p{P}/u.test(chars[s]!)) s += 1;
      while (e > s && !inside[e - 1] && /\p{P}/u.test(chars[e - 1]!)) e -= 1;
      words.push(chars.slice(s, e).join(""));
    }
    i = end;
  }
  return words;
}

/** A Type 3 font's weight and slant, given its page's operators. */
type OwnStyle = (font: object, ops: unknown) => Promise<FontStyle | null>;

/**
 * {@link OwnStyle} for the file `bytes`. The part that reads such fonts is
 * loaded when the first one is met: most files have none.
 */
function ownStyleIn(bytes: Uint8Array, loadReader: PdfTextReader): OwnStyle {
  let reader: Promise<OwnStyle> | undefined;
  return async (font, ops) => {
    const missing = (cause: unknown): never => {
      throw new PdfPartMissingError({ cause });
    };
    reader ??= import("./named-letters").then(
      (m) =>
        m.ownStyles(bytes, loadReader, () =>
          m.loadNamedLettersParts().catch(missing),
        ),
      missing,
    );
    return (await reader)(font, ops);
  };
}

/** What the reader needs of a pdf.js page to learn its fonts' styles. */
interface FontPageLike {
  getOperatorList?: (params?: { listOnly: true }) => Promise<unknown>;
  commonObjs?: { has(id: string): boolean; get(id: string): unknown };
}

/**
 * Each font id on a page with its weight and slant (audit
 * pdf-to-markdown#7). pdf.js fills a page's font objects only while it builds
 * the page's operator list, so that is built here — and only on a page whose
 * text uses two or more fonts, since one font alone has nothing to set apart.
 * A page that cannot be read this way gets no styles, never a failure.
 *
 * `ownStyle` is asked about a Type 3 font. Chrome writes one for every bold it
 * makes itself, and its name does not say so (`./own-unit-styles`).
 */
export async function fontStylesOfPage(
  page: unknown,
  items: readonly TextItemLike[],
  ownStyle?: OwnStyle,
): Promise<Record<string, FontStyle>> {
  const ids = [
    ...new Set(
      items.flatMap((item) =>
        typeof item.fontName === "string" &&
        typeof item.str === "string" &&
        item.str.trim()
          ? [item.fontName]
          : [],
      ),
    ),
  ];
  const p = page as FontPageLike;
  if (ids.length < 2 || !p.getOperatorList || !p.commonObjs) return {};
  let ops: unknown;
  try {
    ops = await p.getOperatorList({ listOnly: true });
  } catch (err) {
    rethrowPartMissing(err);
    return {};
  }
  const styles: Record<string, FontStyle> = {};
  for (const id of ids) {
    try {
      if (!p.commonObjs.has(id)) continue;
      const font = p.commonObjs.get(id) as Parameters<typeof fontStyleOf>[0] & {
        isType3Font?: boolean;
      };
      const named = fontStyleOf(font);
      const own = font.isType3Font && (await ownStyle?.(font, ops));
      styles[id] = own
        ? { bold: named.bold || own.bold, italic: named.italic || own.italic }
        : named;
    } catch (err) {
      rethrowPartMissing(err);
      // An unresolved font has no style to read.
    }
  }
  return styles;
}

/**
 * What another writer of the same reading (`./reflow-read`) reads beside it,
 * from the same open pages and document.
 */
export interface MarkdownReadExtra {
  page?: (
    page: Parameters<PageAlsoRead>[0],
    items: TextItemLike[],
    pageNumber: number,
    annotations: AnnotationLike[],
  ) => Promise<void>;
  control?: PageReadControl;
}

/** Read every page of `bytes` for the converter: its lines and its links. */
export async function readPdfForMarkdown(
  bytes: Uint8Array,
  /** See {@link PdfTextReader}; tests pass pdfjs's legacy build. */
  loadReader: PdfTextReader = loadPdfjs,
  extra: MarkdownReadExtra = {},
): Promise<PdfToMarkdownInput> {
  const links: MarkdownLink[][] = [];
  const tables: MarkdownTable[][] = [];
  const fontStyles: Record<string, FontStyle>[] = [];
  const ownStyle = ownStyleIn(bytes, loadReader);
  const extracted = await extractPdfLines(
    bytes,
    async (page, items, pageNumber) => {
      const annotations = (await page.getAnnotations({
        intent: "display",
      })) as AnnotationLike[];
      tables[pageNumber - 1] = tablesOfPage(items, pageNumber);
      links[pageNumber - 1] = linksFromPage(items, annotations);
      fontStyles[pageNumber - 1] = await fontStylesOfPage(
        page,
        items,
        ownStyle,
      );
      await extra.page?.(page, items, pageNumber, annotations);
    },
    loadReader,
    { runs: true },
    extra.control,
  );
  return {
    ...extracted,
    pages: extracted.pages.map((page, i) => ({
      ...page,
      links: links[i] ?? [],
      tables: tables[i] ?? [],
      fontStyles: fontStyles[i] ?? {},
    })),
  };
}

/**
 * The runner's whole chain: read the PDF, then convert what was read.
 * `formAnswers` counts the filled fields, whose answers are not in it.
 */
export async function pdfToMarkdown(
  bytes: Uint8Array,
  options: PdfToMarkdownOptions = {},
  loadReader: PdfTextReader = loadPdfjs,
): Promise<PdfToMarkdownResult & { formAnswers: number }> {
  const answered = answeredFields();
  const read = await readPdfForMarkdown(bytes, loadReader, {
    page: async (_page, _items, _pageNumber, annotations) =>
      answered.add(annotations),
  });
  return {
    ...extractedTextToMarkdown(read, options),
    formAnswers: answered.count,
  };
}
