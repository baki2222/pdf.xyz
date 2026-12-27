/**
 * PDF to SVG: one SVG for each page (audit catalogue-missing-tools#4 and
 * search-demand#9, 2026-12-27).
 *
 * mutool draws the page (`./native`), `./page-svg` writes it anew. All of it
 * runs in the process that reads one visitor's PDF (`../isolate/child-entry`).
 *
 * A PAGE THAT FAILS DOES NOT FAIL THE JOB. The others are delivered and the
 * result names the page. mutool stops at such a page without saying which one
 * it was, so the rule is: a run that brought no page blames the first it was
 * asked for; a run that brought some is followed by one that starts at the
 * first page missing.
 */
import JSZip from "jszip";
import {
  MAX_LEFT_OUT_LISTED,
  type LeftOutReason,
  type PdfToSvgResultMeta,
} from "@/lib/jobs/pdf-to-svg-results";
import type {
  PdfToSvgOptions,
  SvgLetters,
} from "@/lib/jobs/pdf-to-svg-options";
import { PDF_NEEDS_PASSWORD_MESSAGE } from "@/lib/pdf/encryption";
import { UNREADABLE_PDF_MESSAGE } from "@/lib/pdf/engine-errors";
import { countPdfPagesDetailed } from "@/lib/pdf/page-count";
import { svgPageFileName } from "@/lib/pdf/svg-file-names";
import { PageRangeError, parsePageList } from "@/lib/pdf/ranges";
import { rethrowIfAttemptAbort, throwIfAttemptAborted } from "../attempt-abort";
import { hasEncryptEntry } from "../pdf-text/errors";
import { readyForMutool } from "./for-mutool";
import {
  hasOutlinedLetters,
  LetterPaints,
  LetterScales,
} from "./letter-outlines";
import { SVG_LIMITS, type SvgLimits } from "./limits";
import { cleanPageSvg } from "./page-svg";
import { inScreenColours, type ToScreenColours } from "./print-colours";
import { PageRefusedError } from "./scan";

export const PDF_TO_SVG_ENGINE = "mutool-svg" as const;

/** How one mutool ended. */
export type DrawEnd =
  /** By itself, content with its work. */
  | "done"
  /** By itself, with an error. */
  | "failed"
  /** By us: past its time. */
  | "timeout"
  /** By us: past its room on the disk. */
  | "full";

export interface DrawnPages {
  /** The first pages asked for, in order; null for one past the page limit. */
  pages: (string | null)[];
  end: DrawEnd;
}

/** One PDF, ready to be drawn. */
export interface SvgSource {
  draw(
    pages: readonly number[],
    timeoutMs: number,
    letters?: SvgLetters,
  ): Promise<DrawnPages>;
  /**
   * Which of these pages show nothing. `original` is the PDF before anything
   * was changed in it, drawn as a picture: an empty SVG says what our steps
   * left, not what the page has. A page that cannot be judged is not in it.
   */
  blank(
    original: Uint8Array,
    pages: readonly number[],
    timeoutMs: number,
  ): Promise<number[]>;
  close(): Promise<void>;
}
export type OpenSvgSource = (
  pdf: Uint8Array,
  letters: SvgLetters,
  limits: SvgLimits,
  signal?: AbortSignal,
) => Promise<SvgSource>;

export interface PdfToSvgRequest extends PdfToSvgOptions {
  /** What the files are called, without an ending. */
  stem: string;
}

export interface PdfToSvgDeps {
  /** mutool, where it is installed. */
  open?: OpenSvgSource;
  /**
   * Ghostscript, where it is installed: print colours become screen colours.
   * Without it the tool still runs, and names a file that has them.
   */
  toScreenColours?: ToScreenColours;
  /** This engine in a process of its own (`../isolate/deps`). */
  isolated?: typeof runPdfToSvg;
  limits?: { maxInputBytes?: number };
  /** Tests: smaller limits, and a clock. */
  bounds?: Partial<SvgLimits>;
  now?: () => number;
}

export type PdfToSvgRun =
  | {
      ok: true;
      output: Uint8Array;
      filenameExt: "svg" | "zip";
      contentType: "image/svg+xml" | "application/zip";
      meta: {
        engine: typeof PDF_TO_SVG_ENGINE;
        pageCount: number;
        made: number;
        inputBytes: number;
        outputBytes: number;
      };
      findings: PdfToSvgResultMeta;
    }
  | {
      ok: false;
      kind:
        | "unsupported"
        | "too_large"
        | "password_protected"
        | "unreadable"
        /** The typed pages are not pages of this PDF. */
        | "bad_pages"
        /** Every chosen page was left out. */
        | "no_page"
        | "timeout"
        | "out_of_memory"
        | "failed";
      message: string;
    };
export type PdfToSvgFailure = Extract<PdfToSvgRun, { ok: false }>;

const failure = (
  kind: PdfToSvgFailure["kind"],
  message: string,
): PdfToSvgFailure => ({ ok: false, kind, message });

export const SVG_UNSUPPORTED = failure(
  "unsupported",
  "PDF to SVG isn't available on this worker.",
);
export const SVG_TIMEOUT = failure(
  "timeout",
  "This PDF took too long to draw, so no SVG was made, and trying again would take just as long. Choose fewer pages, or split the PDF first with Split PDF.",
);
export const SVG_OUT_OF_MEMORY = failure(
  "out_of_memory",
  "This PDF needed more memory than our server gives one file, so no SVG was made, and trying again would need just as much. Choose fewer pages. If one page is the cause, PDF to PNG can still make a picture of it.",
);
export const SVG_FAILED = failure(
  "failed",
  "The PDF could not be turned into SVG.",
);
const NO_PAGE: Readonly<Record<LeftOutReason, PdfToSvgFailure>> = {
  tooLarge: failure(
    "no_page",
    "No SVG was made: the page is too large or too detailed for one. PDF to PNG can make a picture of it instead.",
  ),
  unreadable: failure(
    "no_page",
    "No SVG was made: the page could not be drawn in full. Repair PDF may help, or make a picture of it with PDF to PNG.",
  ),
  notReached: SVG_TIMEOUT,
};

/** A PDF past the worker's size limit, or null: asked before anything reads it. */
export const svgInputTooLarge = (
  input: Uint8Array,
  most: number | undefined,
): PdfToSvgFailure | null =>
  most !== undefined && input.byteLength > most
    ? failure("too_large", "The PDF input exceeds the worker's size limit.")
    : null;

/**
 * The file without its lock, when it opens without a password (its author only
 * restricted it): the page count is read by pdf-lib, which cannot read a locked
 * one, and mutool then never meets a lock. Null when it needs a password.
 */
async function withoutLock(input: Uint8Array): Promise<Uint8Array | null> {
  if (!hasEncryptEntry(input)) return input;
  const { decryptDocument, openHandler, writePlain } =
    await import("@/lib/pdf/security/document");
  try {
    const { handler, xref } = await openHandler(input, "");
    if (!handler) return null;
    return await writePlain(await decryptDocument(input, handler, xref));
  } catch {
    // Not encrypted after all, or damaged: the count below decides.
    return input;
  }
}

async function packed(
  files: readonly { page: number; svg: string }[],
  stem: string,
  pageCount: number,
): Promise<
  Pick<
    Extract<PdfToSvgRun, { ok: true }>,
    "output" | "filenameExt" | "contentType"
  >
> {
  if (files.length === 1)
    return {
      output: new TextEncoder().encode(files[0]!.svg),
      filenameExt: "svg",
      contentType: "image/svg+xml",
    };
  const zip = new JSZip();
  for (const { page, svg } of files)
    zip.file(svgPageFileName(stem, page, pageCount), svg);
  return {
    output: await zip.generateAsync({
      type: "uint8array",
      compression: "DEFLATE",
    }),
    filenameExt: "zip",
    contentType: "application/zip",
  };
}

/** A page's other drawing, "unknown" when it did not come, null for no need. */
type OtherDrawing = { svg: string } | "unknown" | null;

/**
 * These pages with the other kind of letters: neither drawing says all about a
 * letter with a line (`./letter-outlines`). As shapes the first drawing shows
 * which pages have one; as text it cannot, so `outlines` says whether to ask.
 */
async function otherDrawings(
  source: SvgSource,
  letters: SvgLetters,
  outlines: boolean,
  drawn: readonly (readonly [page: number, svg: string | null])[],
  timeoutMs: number,
): Promise<OtherDrawing[]> {
  const asked = drawn.flatMap(([page, svg]) =>
    svg !== null && (letters === "text" ? outlines : hasOutlinedLetters(svg))
      ? [page]
      : [],
  );
  const other =
    asked.length > 0 && timeoutMs > 0
      ? (
          await source.draw(
            asked,
            timeoutMs,
            letters === "text" ? "shapes" : "text",
          )
        ).pages
      : [];
  return drawn.map(([page]) => {
    const n = asked.indexOf(page);
    if (n === -1) return null;
    const svg = other[n];
    return svg ? { svg } : "unknown";
  });
}

/** What the other drawing says, read when its page is written. */
function lettersFrom(
  other: OtherDrawing,
  letters: SvgLetters,
): LetterPaints | LetterScales | null {
  if (other === null || other === "unknown") return null;
  try {
    return letters === "text"
      ? new LetterPaints(other.svg)
      : new LetterScales(other.svg);
  } catch (error) {
    if (error instanceof PageRefusedError) return null;
    throw error;
  }
}

export async function runPdfToSvg(
  input: Uint8Array,
  deps: PdfToSvgDeps,
  signal: AbortSignal | undefined,
  request: PdfToSvgRequest,
): Promise<PdfToSvgRun> {
  if (!deps.open) return SVG_UNSUPPORTED;
  const tooLarge = svgInputTooLarge(input, deps.limits?.maxInputBytes);
  if (tooLarge) return tooLarge;
  const limits: SvgLimits = { ...SVG_LIMITS, ...deps.bounds };
  const now = deps.now ?? (() => performance.now());

  const pdf = await withoutLock(input);
  if (!pdf) return failure("password_protected", PDF_NEEDS_PASSWORD_MESSAGE);
  const counted = await countPdfPagesDetailed(pdf, Number.POSITIVE_INFINITY);
  if (!counted.ok) return failure("unreadable", UNREADABLE_PDF_MESSAGE);
  const pageCount = counted.count;

  let chosen: number[];
  try {
    chosen = request.pages
      ? parsePageList(request.pages, pageCount).map((index) => index + 1)
      : Array.from({ length: pageCount }, (_, index) => index + 1);
  } catch (error) {
    if (error instanceof PageRangeError)
      return failure("bad_pages", error.message);
    throw error;
  }

  const leftOut: Record<LeftOutReason, number[]> = {
    tooLarge: [],
    unreadable: [],
    // One past the most a result lists, so its sentence can say "and more".
    notReached: chosen.slice(limits.pages).slice(0, MAX_LEFT_OUT_LISTED),
  };
  let files: { page: number; svg: string }[] = [];
  const pictureOnly: number[] = [];
  let empty: number[] = [];
  const compare: number[] = [];
  let maybePictureless: ReadonlySet<number> = new Set();
  let printColours: PdfToSvgResultMeta["printColours"];
  let room = limits.jobBytes;
  let queue = chosen.slice(0, limits.pages);

  const take = (
    page: number,
    raw: string | null,
    last: number,
    tilesCut: boolean,
    other: OtherDrawing,
  ) => {
    if (raw === null) return void leftOut.tooLarge.push(page);
    const from = now();
    // Drawn, but the job has no time or room left to write it anew.
    if (from >= last || room < 0) return void leftOut.notReached.push(page);
    const own = from + limits.cleanMs;
    const letters = lettersFrom(other, request.letters);
    let made;
    try {
      made = cleanPageSvg(
        raw,
        limits.pageBytes,
        () => now() > Math.min(own, last),
        letters,
      );
    } catch (error) {
      if (!(error instanceof PageRefusedError)) throw error;
      const why =
        error.why === "unreadable"
          ? "unreadable"
          : error.why === "too_slow" && last < own
            ? "notReached"
            : "tooLarge";
      return void leftOut[why].push(page);
    }
    // The first page past the job's room is not in it, nor is any after it.
    room -= made.svg.length;
    if (room < 0) return void leftOut.notReached.push(page);
    files.push({ page, svg: made.svg });
    // As text the drawing alone does not show that a letter has a line.
    const unasked =
      other !== null && letters === null && made.svg.includes("<text ");
    if (
      (made.patterned && !tilesCut) ||
      unasked ||
      made.outlinesUnsure ||
      maybePictureless.has(page)
    )
      compare.push(page);
    if (made.shapes === 0) (made.pictures > 0 ? pictureOnly : empty).push(page);
  };

  try {
    throwIfAttemptAborted(signal);
    const end = now() + limits.drawMs;
    // First the colours, on the PDF as it came: Ghostscript leaves out a
    // picture that has the filter `readyForMutool` gives it.
    const screen = await inScreenColours(
      pdf,
      queue,
      Math.min(limits.screenColoursMs, limits.drawMs),
      deps.toScreenColours,
      signal,
    );
    printColours = screen.printColours;
    // No page goes out without a picture that the PDF shows.
    const { lost: pictureless = [], unsure = [] } = screen.pictures ?? {};
    leftOut.unreadable.push(...pictureless);
    queue = queue.filter((page) => !pictureless.includes(page));
    maybePictureless = new Set(unsure);
    throwIfAttemptAborted(signal);
    const ready = await readyForMutool(screen.pdf);
    const source = await deps.open(ready.pdf, request.letters, limits, signal);
    try {
      while (queue.length > 0) {
        const left = end - now();
        if (left <= 0 || room < 0) {
          leftOut.notReached.push(...queue);
          break;
        }
        const asked = queue.slice(0, limits.pagesPerRun);
        const drawn = await source.draw(asked, Math.min(left, limits.runMs));
        throwIfAttemptAborted(signal);
        const others = await otherDrawings(
          source,
          request.letters,
          screen.outlines,
          drawn.pages.map((svg, index) => [asked[index]!, svg]),
          Math.min(end - now(), limits.runMs),
        );
        throwIfAttemptAborted(signal);
        drawn.pages.forEach((raw, index) =>
          take(
            asked[index]!,
            raw,
            end + limits.cleanMs,
            ready.tilesCut,
            others[index]!,
          ),
        );
        queue = queue.slice(drawn.pages.length);
        if (drawn.end === "done") {
          // mutool found fewer pages in the file than its page tree names.
          const missing = asked.slice(drawn.pages.length);
          leftOut.unreadable.push(...missing);
          queue = queue.slice(missing.length);
        } else if (drawn.pages.length === 0) {
          const page = queue.shift()!;
          if (drawn.end === "failed") leftOut.unreadable.push(page);
          // Its own time was up, or only what the job had left of it.
          else if (drawn.end === "timeout" && left < limits.runMs)
            leftOut.notReached.push(page);
          else leftOut.tooLarge.push(page);
        }
      }
      if (empty.length > 0) {
        const most = Math.min(end + limits.cleanMs - now(), limits.runMs);
        const blank = await source.blank(pdf, empty, most);
        throwIfAttemptAborted(signal);
        // Something is on the page and nothing of it came.
        const lost = empty.filter((page) => !blank.includes(page));
        leftOut.unreadable.push(...lost);
        files = files.filter(({ page }) => !lost.includes(page));
        empty = blank;
      }
    } finally {
      // A folder that stays must not cost the visitor the finished pages.
      await source.close().catch(() => {});
    }
  } catch (error) {
    rethrowIfAttemptAbort(error);
    return SVG_FAILED;
  }

  for (const pages of Object.values(leftOut)) pages.sort((a, b) => a - b);
  if (files.length === 0)
    return leftOut.tooLarge.length > 0
      ? NO_PAGE.tooLarge
      : leftOut.unreadable.length > 0
        ? NO_PAGE.unreadable
        : NO_PAGE.notReached;

  const { output, ...kind } = await packed(files, request.stem, pageCount);
  return {
    ok: true,
    output,
    ...kind,
    meta: {
      engine: PDF_TO_SVG_ENGINE,
      pageCount,
      made: files.length,
      inputBytes: input.byteLength,
      outputBytes: output.byteLength,
    },
    findings: {
      pageCount,
      letters: request.letters,
      made: files.map((file) => file.page),
      pictureOnly,
      ...(empty.length > 0 ? { empty } : {}),
      ...(compare.length > 0 ? { compare } : {}),
      leftOut,
      ...(printColours ? { printColours } : {}),
    },
  };
}
