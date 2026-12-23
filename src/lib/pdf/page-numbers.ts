import type { isolatePageContent as IsolatePageContent } from "./content-isolation";
import { loadPdfLib } from "./pdf-lib";
import { PdfEngineError } from "./engine";
import { outputName } from "./files";
import {
  numberingPlan as countedPlan,
  type NumberingPlan,
  type PagePlanOptions,
} from "./page-plan";
import { PageRangeError, parsePageList } from "./ranges";
import {
  formatNumeral,
  NUMERAL_MAX,
  NUMERAL_NO_PADDING,
  NUMERALS,
  numeralRangeProblem,
  type Numeral,
} from "./numerals";

export { formatNumeral, NUMERAL_MAX, NUMERALS, type Numeral };
import {
  applyTokens,
  clamp,
  embedStampFont,
  INK,
  loadPdf,
  placeStamp,
  resolveAlign,
  stampProducer,
  toRgb,
  visibleBox,
  type HAlign,
  type RGB,
  type StampFontFamily,
  type StampPosition,
} from "./stamp";

/**
 * Content isolation (`./content-isolation`) runs only when a page is written,
 * so it is imported at call time: a static import put it in the first load of
 * every page whose runner imports this engine (hostile lane l06, 2026-11-08).
 */
const isolatePageContent = async (
  page: Parameters<typeof IsolatePageContent>[0],
): ReturnType<typeof IsolatePageContent> =>
  (await import("./content-isolation")).isolatePageContent(
    page,
    await loadPdfLib(),
  );

/**
 * Stamp page numbers onto an existing PDF, fully in-browser. Position defaults
 * to bottom-center with a "Page {n} of {total}" template; numbering can start
 * on a later page and from an arbitrary first value, leave the cover page or
 * the last pages unnumbered, and mirror left/right positions on even pages for
 * a printed, facing-pages layout.
 */

export const DEFAULT_PAGE_NUMBER_FORMAT = "Page {n} of {total}";

/** The margin presets the runner offers, in points from the page edge. */
export const PAGE_NUMBER_MARGINS = {
  small: 18,
  medium: 36,
  large: 60,
} as const;

export type PageNumberMargin = keyof typeof PAGE_NUMBER_MARGINS;

/** The margin used when none is given — the "medium" preset. */
export const DEFAULT_PAGE_NUMBER_MARGIN = PAGE_NUMBER_MARGINS.medium;

export interface PageNumberOptions {
  /**
   * Template with `{n}` / `{total}` tokens, and `{n:6}` / `{total:6}` for a
   * number zero-padded to that many digits. Defaults to "Page {n} of {total}".
   */
  format?: string;
  /** Where on the page to stamp. Defaults to bottom-center. */
  position?: StampPosition;
  /** Font size in points. Defaults to 11. */
  fontSize?: number;
  /** Margin from the page edge in points. Defaults to 36. */
  margin?: number;
  /** 1-based physical page numbering begins on (skips earlier pages). Default 1. */
  startPage?: number;
  /** First number to display. Defaults to 1. */
  startAt?: number;
  /**
   * Leave the first page of the file without a number while still counting
   * it, so page 2 shows the number after First number. Default false.
   */
  skipCover?: boolean;
  /**
   * Leave this many pages at the end without a number. They are not counted,
   * so {total} is still the last number printed. Default 0.
   */
  skipLast?: number;
  /**
   * Facing pages: on even-numbered pages of the file, swap left and right, so
   * a number at the outer edge stays at the outer edge of a printed spread.
   * Default false.
   */
  facing?: boolean;
  /** Type family. Defaults to Helvetica. */
  font?: StampFontFamily;
  /** Regular (default) or bold (audit page-numbers#7). */
  weight?: "regular" | "bold";
  /**
   * Set in the family's own italic (audit page-numbers#7): the slanted face
   * the PDF format builds in for Helvetica, Times and Courier. A label those
   * cannot draw (Bengali) is set in a downloaded face that has no italic, and
   * stays upright. Default false.
   */
  italic?: boolean;
  /**
   * The last number of a sequence that runs on past this file (a batch that
   * continues from file to file): what {total} prints. Absent means this
   * file's own last number.
   */
  sequenceTotal?: number;
  /** Ink color (0–1 channels). Defaults to a dark slate. */
  color?: RGB;
  /**
   * A filled box drawn behind each number, so it stays readable over a
   * full-bleed scan or a dark footer. Absent means no box, as before.
   */
  background?: PageNumberBackground;
  /** How the numbers are written. Defaults to figures (1, 2, 3). */
  numeral?: Numeral;
  /**
   * The first `pages` pages of the file numbered as their own run, from 1, in
   * `numeral` (i, ii, iii for a thesis's front matter); the main run then
   * starts at First number on the next page, or on Start on page if later.
   */
  frontMatter?: { pages: number; numeral: Numeral };
  /**
   * Which pages get a number, as typed ("3-10, 14"), read by the same parser
   * as Extract and Remove pages. The other pages are counted as usual but
   * left blank (audit page-numbers#5). Empty or absent means every page.
   */
  pageList?: string;
}

/** The box behind a number: its fill and how opaque it is (0–1). */
export interface PageNumberBackground {
  /** Fill colour. Defaults to white. */
  color?: RGB;
  /** 0.1–1. Defaults to 1 (solid). */
  opacity?: number;
}

/** White, the box's default fill. */
export const PAGE_NUMBER_BOX_COLOR: RGB = { r: 1, g: 1, b: 1 };

/** Room between the number and the box's edge, as a share of the font size. */
export const PAGE_NUMBER_BOX_PADDING = 0.35;

/**
 * The runner's two numbering styles, by their on-screen labels. "Bates
 * number" builds the template from a prefix and a digit count
 * (`batesFormat`), counting from First number; it is not a preset, because
 * its template is typed text. Here rather
 * than in the runner so the Bates guide can name "Bates number" from the list
 * the button is drawn from: a renamed style fails the guide's build instead
 * of leaving it pointing at a button that is gone.
 */
export const NUMBER_STYLES = [
  { value: "pages", label: "Page numbers" },
  { value: "bates", label: "Bates number" },
] as const;
export type NumberStyle = (typeof NUMBER_STYLES)[number]["value"];

/** The widest zero-padding a `{n:W}` token may ask for. */
export const BATES_MAX_DIGITS = 12;

/** The largest First number: nine digits, past any set a browser batch holds. */
export const FIRST_NUMBER_MAX = 999_999_999;

/** The Bates style's starting digit count: ACME-000001. */
export const DEFAULT_BATES_DIGITS = 6;

/**
 * `{n:6}`, `{page:6}`, `{total:6}`, `{pages:6}`: the number, zero-padded to
 * that many digits (case-insensitive, like the plain tokens). Resolved HERE,
 * before `applyTokens`, so the width token costs only the page-numbers chunk
 * and not every stamp tool that shares `stamp.ts`.
 */
const WIDTH_TOKEN = /\{(n|page|total|pages|pagecount):(\d+)\}/gi;

/** `{pagecount}`: the file's own page count, whatever is numbered. */
const PAGECOUNT_TOKEN = /\{pagecount\}/gi;

/** The value a width or numeral token stands for. */
function tokenValue(
  key: string,
  n: number,
  total: number,
  pageCount: number,
): number {
  if (/^(n|page)$/i.test(key)) return n;
  if (/^pagecount$/i.test(key)) return pageCount;
  return total;
}

/**
 * The label one page shows: width tokens padded, then the plain tokens. The
 * width is capped here as well as refused by `validatePageNumberFormat`: the
 * runner previews every keystroke, and `{n:99999999}` must not allocate a
 * hundred-megabyte string on the way to its error message.
 */
function formatLabel(
  format: string,
  n: number,
  total: number,
  numeral: Numeral = "arabic",
  pageCount: number = total,
): string {
  if (numeral !== "arabic") {
    // A numeral has no zero padding (validatePageNumberFormat refuses it);
    // the width token is read as the plain one so a preview never pads.
    const plain = format.replace(WIDTH_TOKEN, (_, key: string) => `{${key}}`);
    // The same token list the format is validated against, so a token added
    // there is filled here too.
    const tokens = new RegExp(`\\{(${PAGE_NUMBER_TOKENS.join("|")})\\}`, "gi");
    return plain.replace(tokens, (_, key: string) =>
      formatNumeral(tokenValue(key, n, total, pageCount), numeral),
    );
  }
  const padded = format.replace(WIDTH_TOKEN, (_, key: string, width: string) =>
    String(tokenValue(key, n, total, pageCount)).padStart(
      Math.min(Number(width), BATES_MAX_DIGITS),
      "0",
    ),
  );
  // `applyTokens` (shared with Header & Footer) does not know {pagecount};
  // it is filled here so the token costs only this chunk.
  return applyTokens(padded.replace(PAGECOUNT_TOKEN, String(pageCount)), {
    n,
    total,
  });
}

/**
 * The Bates style's template: a prefix, then the number padded to `digits`
 * (ACME- and 6 give ACME-000001). The first value is First number.
 */
export function batesFormat(prefix: string, digits: number): string {
  const width = clamp(Math.floor(digits), 1, BATES_MAX_DIGITS);
  return `${prefix}{n:${width}}`;
}

/**
 * The tokens a page-number format can use; every other `{word}` is refused.
 * `{pagecount}` is the file's own page count (audit page-numbers#5), where
 * `{total}` is the last number printed.
 */
export const PAGE_NUMBER_TOKENS = [
  "n",
  "total",
  "page",
  "pages",
  "pagecount",
] as const;

/**
 * Anything shaped like a token: a word in braces, optionally padded. Literal
 * braces that hold no word (`{1}`, `{ }`) are text, not a token.
 */
const ANY_TOKEN = /\{([a-z][a-z0-9_]*)(?::\d+)?\}/gi;

export function validatePageNumberFormat(
  format: string,
  numeral: Numeral = "arabic",
): void {
  if (
    numeral !== "arabic" &&
    /\{(n|page|total|pages|pagecount):\d+\}/i.test(format)
  ) {
    throw new PdfEngineError(NUMERAL_NO_PADDING);
  }
  if (format.trim().length === 0) {
    throw new PdfEngineError(
      'Add a page-number format, for example "Page {n} of {total}".',
    );
  }
  // `applyTokens` (shared with Header & Footer) also knows {date}, which page
  // numbers never fill: it was erased to nothing. And a token from another
  // tool ({p}) printed as typed. Both are refused before the run.
  for (const [token, word] of format.matchAll(ANY_TOKEN)) {
    if (
      !(PAGE_NUMBER_TOKENS as readonly string[]).includes(word!.toLowerCase())
    ) {
      const known = PAGE_NUMBER_TOKENS.map((t) => `{${t}}`).join(", ");
      throw new PdfEngineError(
        `Page numbers cannot fill "${token}". Use ${known}, or a padded one like {n:6}.`,
      );
    }
  }
  for (const [token, , width] of format.matchAll(WIDTH_TOKEN)) {
    const digits = Number(width);
    if (digits < 1 || digits > BATES_MAX_DIGITS) {
      throw new PdfEngineError(
        `Pick a width from 1 to ${BATES_MAX_DIGITS} digits, like {n:6} for 000001. "${token}" asks for ${digits}.`,
      );
    }
  }
}

export function numberedOutputName(sourceName: string): string {
  return outputName(sourceName || "document", "numbered");
}

/**
 * Preview the label a given page would show, without touching any PDF.
 * `pageCount` fills {pagecount}; it defaults to `total`.
 */
export function previewPageNumber(
  format: string,
  n: number,
  total: number,
  numeral: Numeral = "arabic",
  pageCount: number = total,
): string {
  return formatLabel(format, n, total, numeral, pageCount);
}

/**
 * The 0-based pages a typed list names, or undefined for every page; a
 * mistake in it is thrown in the parser's own words.
 */
export function pageNumberPageIndices(
  pageList: string | undefined,
  pageCount: number,
): number[] | undefined {
  if (pageList === undefined || pageList.trim() === "") return undefined;
  try {
    return parsePageList(pageList, pageCount);
  } catch (error) {
    if (error instanceof PageRangeError)
      throw new PdfEngineError(error.message);
    throw error;
  }
}

/** The style each stamp of a plan is written in. */
function numeralFor(
  stamp: { front?: true },
  options: Pick<PageNumberOptions, "numeral" | "frontMatter">,
): Numeral {
  return stamp.front
    ? (options.frontMatter?.numeral ?? "roman")
    : (options.numeral ?? "arabic");
}

/** The plan options a run's settings make, front matter and page list included. */
function planOptions(options: PageNumberOptions, pageCount: number) {
  const pages = pageNumberPageIndices(options.pageList, pageCount);
  return {
    startPage: options.startPage,
    startAt: options.startAt,
    skipCover: options.skipCover,
    skipLast: options.skipLast,
    frontMatter: options.frontMatter?.pages ?? 0,
    ...(pages ? { pages } : {}),
  };
}

/**
 * Why a run with these settings cannot be drawn, in plain words, or null: the
 * format's own problem, then any number a chosen style cannot write (Roman
 * and letters have no zero, and stop at {@link NUMERAL_MAX}). The runner shows
 * it before Run; the engine throws it.
 */
export function pageNumberPlanProblem(
  pageCount: number,
  options: PageNumberOptions,
): string | null {
  const format = options.format ?? DEFAULT_PAGE_NUMBER_FORMAT;
  let plan: ReturnType<typeof numberingPlan>;
  try {
    validatePageNumberFormat(format, options.numeral ?? "arabic");
    if (options.frontMatter)
      validatePageNumberFormat(format, options.frontMatter.numeral);
    plan = numberingPlan(pageCount, planOptions(options, pageCount));
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  const countsPages = /\{pagecount(:\d+)?\}/i.test(format);
  for (const stamp of plan.stamps) {
    const numeral = numeralFor(stamp, options);
    if (numeral === "arabic") continue;
    const last = stamp.front
      ? plan.frontTotal
      : (options.sequenceTotal ?? plan.total);
    for (const n of countsPages
      ? [stamp.n, last, pageCount]
      : [stamp.n, last]) {
      const problem = numeralRangeProblem(n, numeral);
      if (problem) return problem;
    }
  }
  return null;
}

/**
 * Which pages carry which number. The counting is `page-plan.ts`'s, shared
 * with Header & Footer, so the two tools cannot disagree about what Start on
 * page, First number, a blank cover or skipped last pages mean.
 *
 * `pages` is Add Page Numbers' own (audit page-numbers#5, 2026-11-06): only
 * these pages (0-based) carry a number; the others are counted as before but
 * left blank, so a listed page shows the number it would have had, and
 * {total} is the last number printed on a listed page. It is applied here,
 * not in `page-plan.ts`: in `page-plan.ts` it rode Header & Footer's first
 * load too (+116 B gz on that page's shared chunk, measured lane w5b).
 */
export function numberingPlan(
  pageCount: number,
  options: PagePlanOptions & { pages?: readonly number[] } = {},
): NumberingPlan {
  const plan = countedPlan(pageCount, options);
  if (!options.pages) return plan;
  const listed = new Set(options.pages);
  const stamps = plan.stamps.filter((s) => listed.has(s.index));
  const main = stamps.filter((s) => !s.front);
  return {
    ...plan,
    stamps,
    total: main.length > 0 ? main[main.length - 1]!.n : plan.total,
  };
}
export type { NumberingPlan };

const MIRROR: Record<HAlign, HAlign> = {
  left: "right",
  center: "center",
  right: "left",
};

/**
 * Where a number sits across the page on 0-based page `index`: with facing
 * pages, physical page 2, 4, 6… is a left-hand page in a printed spread, so
 * left and right swap there. Shared by the run and its page preview.
 */
export function pageNumberAlign(
  h: HAlign,
  index: number,
  facing: boolean | undefined,
): HAlign {
  return facing === true && (index + 1) % 2 === 0 ? MIRROR[h] : h;
}

/**
 * The plan a run's settings make and the label each stamp shows (its run's
 * own style and own {total}), and every non-empty label: shared by the run
 * and its page preview (audit page-numbers#7), so the preview draws the
 * text the file will carry.
 */
export function pageNumberLabels(
  pageCount: number,
  options: PageNumberOptions,
) {
  const format = options.format ?? DEFAULT_PAGE_NUMBER_FORMAT;
  const plan = numberingPlan(pageCount, planOptions(options, pageCount));
  const labelOf = (stamp: (typeof plan.stamps)[number]) =>
    formatLabel(
      format,
      stamp.n,
      stamp.front ? plan.frontTotal : (options.sequenceTotal ?? plan.total),
      numeralFor(stamp, options),
      pageCount,
    );
  const labels = plan.stamps
    .map(labelOf)
    .filter((text) => text.trim().length > 0);
  return { plan, labelOf, labels };
}

/**
 * The face a run's labels are set in: `embedStampFont`'s, or the family's
 * italic, whose table is fetched only when Italic is ticked. Shared by the
 * run and its page preview.
 */
export async function embedPageNumberFont(
  doc: Parameters<typeof embedStampFont>[0],
  labels: readonly string[],
  { weight = "regular", italic, font }: PageNumberOptions,
) {
  return italic
    ? (await import("./stamp-italic")).embedItalicStampFont(
        doc,
        labels,
        weight,
        font,
      )
    : embedStampFont(doc, labels, weight, font);
}

export async function addPageNumbers(
  bytes: Uint8Array,
  options: PageNumberOptions = {},
): Promise<Uint8Array> {
  const format = options.format ?? DEFAULT_PAGE_NUMBER_FORMAT;
  validatePageNumberFormat(format);

  const position = options.position ?? "bottom-center";
  const fontSize = clamp(options.fontSize ?? 11, 6, 96);
  const margin = clamp(options.margin ?? DEFAULT_PAGE_NUMBER_MARGIN, 0, 240);
  const { h, v } = resolveAlign(position);
  const { degrees, rgb } = await loadPdfLib();
  const color = toRgb(rgb, options.color ?? INK);

  const doc = await loadPdf(bytes);
  const pages = doc.getPages();
  // An empty plan draws nothing, as a Start on page past the end always did;
  // the runner disables its button when the plan is empty.
  const problem = pageNumberPlanProblem(pages.length, options);
  if (problem) throw new PdfEngineError(problem);
  const { plan, labelOf, labels } = pageNumberLabels(pages.length, options);

  // Every label this run will draw, substituted, BEFORE a font is chosen. The
  // template is not the text: "Page {n} of {total}" is pure ASCII while
  // "পৃষ্ঠা {n}" is not, and a font picked from the template would be picked
  // from the wrong set. Choosing up front also means a refusal arrives before
  // page one is touched rather than part-way through the loop.
  const font = await embedPageNumberFont(doc, labels, options);

  for (const stamp of plan.stamps) {
    const { index } = stamp;
    const page = pages[index]!;
    const text = labelOf(stamp);
    if (text.trim().length === 0) continue;
    await isolatePageContent(page);

    const textWidth = font.widthOfTextAtSize(text, fontSize);
    const textHeight = font.heightAtSize(fontSize);
    const placement = placeStamp({
      box: visibleBox(page),
      pageRotation: page.getRotation().angle,
      textWidth,
      textHeight,
      h: pageNumberAlign(h, index, options.facing),
      v,
      margin,
    });

    if (options.background) {
      // The box in the text's own frame: from just left of the first glyph
      // to just right of the last, from the descender to the ascender, plus
      // padding. Then turned with the text, about the text's origin, so it
      // still holds the number on a /Rotate page.
      const pad = fontSize * PAGE_NUMBER_BOX_PADDING;
      const ascent = font.heightAtSize(fontSize, { descender: false });
      const descent = textHeight - ascent;
      const lx = -pad;
      const ly = -descent - pad;
      const theta = (placement.rotate * Math.PI) / 180;
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      page.drawRectangle({
        x: placement.x + lx * cos - ly * sin,
        y: placement.y + lx * sin + ly * cos,
        width: textWidth + 2 * pad,
        height: textHeight + 2 * pad,
        color: toRgb(rgb, options.background.color ?? PAGE_NUMBER_BOX_COLOR),
        opacity: clamp(options.background.opacity ?? 1, 0.1, 1),
        rotate: degrees(placement.rotate),
      });
    }

    page.drawText(text, {
      x: placement.x,
      y: placement.y,
      size: fontSize,
      font,
      color,
      rotate: degrees(placement.rotate),
    });
  }

  stampProducer(doc);
  return doc.save();
}
