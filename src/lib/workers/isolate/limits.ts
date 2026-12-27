/**
 * The hard limits of the process that reads a visitor's PDF (`./runner`).
 *
 * They are the second line. The engines have deadlines of their own
 * (`../pdf-office-export/scan-deadline`), but those are asked between pages,
 * so a loop inside one page never meets them. These are enforced by the
 * PARENT, with SIGKILL, whatever the child is doing.
 *
 * THE LEASE. The executor claims a job for 30 s and renews every 10 s; what
 * keeps a long job's lease alive is that the parent's event loop stays free
 * to renew. The queue's own ceiling (`DEFAULT_LEASE_SECONDS`, 300 s) is the
 * outer bound, and start plus wall stays below it (`limits.test.ts`).
 *
 * One import, itself import-free, so a page can read a figure from here.
 */
import { PDF_READING_LIMIT_MS } from "../pdf-office-export/scan-deadline";

/**
 * The most one job may run in the child, from the moment it is handed over:
 * the figure the PDF to PowerPoint page states, derived and never typed.
 *
 * It is also the limit of each read by a tool that changes a PDF. In the
 * worker image, on two processors, those took about 0.1 ms per object of the
 * file: 25 s to repack 10,000 pages in 230,000 objects, 2 s for a 200 MB
 * scan. A shorter limit would refuse a long book that works.
 */
export const ISOLATED_WALL_MS = PDF_READING_LIMIT_MS;

/** The most a child may take to load and say it is ready. */
export const ISOLATED_START_MS = 30_000;

/**
 * The child's V8 heap, in MB: about what the daemon's own heap was on the
 * worker host (V8 gives a 12 GB machine about 2 GB), so no file that was
 * converted in the daemon runs out here.
 */
export const ISOLATED_HEAP_MB = 2048;

/**
 * The resident memory of the child and its helpers, in MB. V8's limit does not see decoded
 * pictures or the canvas, which live outside its heap.
 */
export const ISOLATED_RSS_MB = 4096;

/** How often the parent reads that memory. */
export const RSS_POLL_MS = 250;

/** The most an ending child waits to collect the helpers it started. */
export const RETIRE_MS = 250;

/** How long after a child's end its pipes may still be held open. */
export const PIPE_GRACE_MS = 1_000;

/**
 * What a child loads before its job arrives. pdf.js and its canvas are half
 * of a full start and of its memory, and only PDF to Word and PDF to
 * PowerPoint use them (`preloadFor` in `./protocol`).
 */
export type Preload = "pdf-lib" | "pdfjs";

/**
 * How many loaded children the daemon keeps waiting, of each kind. OCR first
 * uses up to three in one job, and a batch takes the next as soon as the last
 * is done. In the worker image one with pdf.js holds about 150 MB at rest and
 * one without about 80 MB, so these six hold less than the three that waited
 * until 2026-12-23, which held about 235 MB each.
 */
export const SPARE_CHILDREN: Readonly<Record<Preload, number>> = {
  "pdf-lib": 4,
  pdfjs: 2,
};

/**
 * Without the plain file (`./bundle`) each holds the 235 MB again, so half as
 * many wait: the three of before. Development, or an image whose file was
 * refused.
 */
export const SPARE_CHILDREN_FROM_SOURCE: typeof SPARE_CHILDREN = {
  "pdf-lib": 2,
  pdfjs: 1,
};

/**
 * How many of them load at once. A start is all processor time, so more
 * together make the job that waits for the first wait for all of them.
 */
export const SPARES_LOADING_AT_ONCE = 2;

/**
 * The limits of the short reads OCR first makes of the same upload
 * (`../ocr-native`): seconds on a large file, so far under the job's own.
 */
export const HELPER_WALL_MS = {
  stripInvisibleText: 120_000,
  pictureUnderWords: 30_000,
  countPages: 30_000,
  opensWithoutPassword: 30_000,
  readEncryption: 30_000,
  // After Ghostscript, out of what its job has left.
  restoreLetters: 60_000,
  // Before it, and out of the same time.
  repairPictures: 60_000,
} as const;

/** The longest line the child may send; a longer one is a broken child. */
export const MAX_RESULT_LINE_BYTES = 4 * 1024 * 1024;

/** How much of the child's stderr is kept, to tell memory from a crash. */
export const STDERR_TAIL_BYTES = 64 * 1024;
