/**
 * The step after every Ghostscript run that hands a PDF to a visitor: is a
 * picture missing that the original shows?
 *
 * Ghostscript 10.00.0 leaves a picture out when its data is damaged or
 * unusual, and still ends with 0 and the right number of pages. Neither its
 * words nor the number of pictures says whether anything is missing on the
 * page, so they only decide whether to look; the page decides
 * (`./lost-picture`), drawn by poppler from both files.
 *
 * It claims a loss only when it saw one. A drawing that fails, a limit it
 * meets or an image without poppler leaves the file as it is; PDF to SVG is
 * told the pages this concerns ({@link pagesWithoutTheirPictures}).
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { rethrowIfAttemptAbort, throwIfAttemptAborted } from "../attempt-abort";
import { PictureLostError } from "./lost-error";
import { DRAW_DPI, LOST_PIXELS, lostPixels, readPgm } from "./lost-picture";

/** Runs one poppler tool and gives what it wrote on stdout. */
export type PopplerExec = (
  command: "pdftoppm" | "pdfimages",
  args: readonly string[],
  options: {
    timeout: number;
    maxBuffer: number;
    windowsHide: boolean;
    encoding: "buffer";
    signal?: AbortSignal;
  },
) => Promise<{ stdout: Uint8Array }>;

const runFile = promisify(execFile);
export const popplerExec: PopplerExec = (command, args, options) =>
  runFile(command, [...args], options);

export interface PictureCheck {
  /** The upload and Ghostscript's file, on disk. */
  original: string;
  copy: string;
  /** All that Ghostscript said. */
  said: string;
  /**
   * Also compare which pictures each page has, by their size in pixels. For
   * a run that keeps those sizes and whose words are not all heard (PDF/A
   * runs with `-dQUIET`, `../pdf-archive/native`).
   */
  compareSizes?: boolean;
  /** What the job has left. */
  timeoutMs: number;
  signal?: AbortSignal;
  exec?: PopplerExec;
}

/** The most pages drawn, and the most time spent, for one file. */
export const MAX_PAGES_DRAWN = 200;
export const PICTURES_MAX_MS = 30_000;
/**
 * Of a larger page the top left part is drawn, this many pixels each way: A0
 * at {@link DRAW_DPI} is 1,685 high. It is what bounds poppler's memory too.
 */
export const MAX_DRAWING_SIDE = 1_700;
const MAX_DRAWING_BYTES = 3_000_000;
const MAX_LIST_BYTES = 16 * 1024 * 1024;

/** What Ghostscript says when it could not read a picture whole. */
const PICTURE_TROUBLE =
  /recoverable image error|error in image|unknown filter|ignoring zlib error/;

/** The sizes of the pictures of each page, from `pdfimages -list`. */
export function picturesByPage(list: string): Map<number, string[]> {
  const pages = new Map<number, string[]>();
  for (const line of list.split("\n")) {
    const m = /^\s*(\d+)\s+\d+\s+(?:image|stencil)\s+(\d+)\s+(\d+)\s/.exec(
      line,
    );
    if (!m) continue;
    const page = Number(m[1]);
    const size = `${m[2]}x${m[3]}`;
    const sizes = pages.get(page);
    if (sizes) sizes.push(size);
    else pages.set(page, [size]);
  }
  return pages;
}

/** Is a picture of `before` not among `after`'s? */
function lacksOne(before: readonly string[], after: readonly string[]) {
  const left = new Map<string, number>();
  for (const size of after) left.set(size, (left.get(size) ?? 0) + 1);
  return before.some((size) => {
    const more = left.get(size) ?? 0;
    left.set(size, more - 1);
    return more < 1;
  });
}

/** "unknown" when a drawing did not come or the two cannot be compared. */
type Look = "lost" | "kept" | "undrawn" | "unknown";

interface TwoFiles {
  /** Ghostscript could not read a picture whole. */
  trouble: boolean;
  /** Poppler's list of the original's pictures; null when it did not come. */
  before: Map<number, string[]> | null;
  after: Map<number, string[]>;
  /** Has the page a picture less, or one of another size, in the copy? */
  fewer: (page: number) => boolean;
  look: (page: number) => Promise<Look>;
}

/**
 * The two files side by side, or null when there is no reason to look.
 * `pages`: the only ones that will be asked about.
 */
async function twoFiles(
  check: PictureCheck,
  pages: readonly number[] = [],
): Promise<TwoFiles | null> {
  const { original, copy, said, compareSizes, signal } = check;
  const exec = check.exec ?? popplerExec;
  const trouble = PICTURE_TROUBLE.test(said);
  if (!trouble && !compareSizes) return null;
  // Never more than half of what is left: the letters come after this step,
  // and the lower rungs of a target size after them.
  const until =
    performance.now() + Math.min(check.timeoutMs / 2, PICTURES_MAX_MS);

  /** What one tool wrote, or null when it failed or the time is up. */
  const read = async (
    command: "pdftoppm" | "pdfimages",
    args: readonly string[],
    maxBuffer: number,
  ): Promise<Uint8Array | null> => {
    throwIfAttemptAborted(signal);
    const timeout = Math.floor(until - performance.now());
    if (timeout < 1) return null;
    try {
      const { stdout } = await exec(command, args, {
        timeout,
        maxBuffer,
        windowsHide: true,
        encoding: "buffer",
        ...(signal ? { signal } : {}),
      });
      return stdout;
    } catch (error) {
      rethrowIfAttemptAbort(error);
      return null;
    }
  };
  const list = async (file: string) => {
    const range =
      pages.length > 0
        ? ["-f", String(Math.min(...pages)), "-l", String(Math.max(...pages))]
        : [];
    const bytes = await read(
      "pdfimages",
      ["-list", ...range, file],
      MAX_LIST_BYTES,
    );
    return bytes && picturesByPage(Buffer.from(bytes).toString("latin1"));
  };
  const draw = async (file: string, page: number) => {
    const n = String(page);
    const side = String(MAX_DRAWING_SIDE);
    const bytes = await read(
      "pdftoppm",
      // The crop box is what a reader shows: a picture outside it is not one
      // that the visitor's PDF shows.
      [
        ...["-r", String(DRAW_DPI), "-gray", "-cropbox"],
        ...["-x", "0", "-y", "0", "-W", side, "-H", side],
        ...["-f", n, "-l", n, file],
      ],
      MAX_DRAWING_BYTES,
    );
    return bytes && readPgm(bytes);
  };

  const before = await list(original);
  // Nothing to miss: no list of the copy is asked for.
  const after =
    before && !before.size
      ? new Map<number, string[]>()
      : ((await list(copy)) ?? new Map<number, string[]>());
  return {
    trouble,
    before,
    after,
    fewer: (page) => {
      const was = before?.get(page) ?? [];
      const is = after.get(page) ?? [];
      return compareSizes ? lacksOne(was, is) : was.length > is.length;
    },
    look: async (page) => {
      const a = await draw(original, page);
      if (!a) return "undrawn";
      const b = await draw(copy, page);
      const pixels = b && lostPixels(a, b);
      if (pixels === null) return "unknown";
      return pixels >= LOST_PIXELS ? "lost" : "kept";
    },
  };
}

/** The first page seen to have lost a picture, or null. */
export async function pageWithoutItsPicture(
  check: PictureCheck,
): Promise<number | null> {
  const files = await twoFiles(check);
  if (!files) return null;
  const { trouble, look } = files;
  const pages = [...(files.before?.keys() ?? [])];
  const fewer = pages.filter(files.fewer);
  const seen = new Set<number>();
  // First the pages that have fewer pictures than they had. Where only words
  // were heard, any page may be meant, and a picture inside a pattern is in
  // no list: the pages with pictures, then the rest.
  for (const page of trouble ? [...fewer, ...pages] : fewer) {
    if (seen.size >= MAX_PAGES_DRAWN) return null;
    if (seen.has(page)) continue;
    seen.add(page);
    if ((await look(page)) === "lost") return page;
  }
  for (let page = 1; trouble && seen.size < MAX_PAGES_DRAWN; page += 1) {
    if (seen.has(page)) continue;
    seen.add(page);
    const answer = await look(page);
    // The original has no such page, or none that can be drawn.
    if (answer === "undrawn") return null;
    if (answer === "lost") return page;
  }
  return null;
}

export interface PagesWithoutPictures {
  /** Seen to have lost a picture. */
  lost: number[];
  /** They may have lost one, and nothing here could tell. */
  unsure: number[];
}

/**
 * All of these pages that lost a picture, for a tool that hands over pages one
 * by one and can leave one out. What {@link pageWithoutItsPicture} passes over
 * in silence is named here, so that the tool can say so.
 */
export async function pagesWithoutTheirPictures(
  check: PictureCheck,
  pages: readonly number[],
): Promise<PagesWithoutPictures> {
  const lost: number[] = [];
  const unsure: number[] = [];
  const files = await twoFiles(check, pages);
  if (files) {
    const { trouble, before, after, fewer, look } = files;
    const listed = (page: number) => before?.get(page)?.length ?? 0;
    const urgency = (page: number) =>
      fewer(page) ? 0 : listed(page) > 0 ? 1 : 2;
    // Without a list or after trouble any page may be meant.
    const suspects = pages
      .filter((page) => trouble || before === null || fewer(page))
      .sort((a, b) => urgency(a) - urgency(b) || a - b);
    for (const [n, page] of suspects.entries()) {
      const answer = n < MAX_PAGES_DRAWN ? await look(page) : "unknown";
      if (answer === "lost") lost.push(page);
      else if (
        answer !== "kept" ||
        // Ghostscript gave a picture up, one is gone from this page, and
        // poppler does not draw it either: another reader may.
        (trouble && listed(page) > (after.get(page)?.length ?? 0))
      )
        unsure.push(page);
    }
  }
  const inOrder = (a: number, b: number) => a - b;
  return { lost: lost.sort(inOrder), unsure: unsure.sort(inOrder) };
}

/** As {@link pageWithoutItsPicture}; throws {@link PictureLostError} for one. */
export async function requireItsPictures(check: PictureCheck): Promise<void> {
  const page = await pageWithoutItsPicture(check);
  if (page !== null) throw new PictureLostError(page);
}
