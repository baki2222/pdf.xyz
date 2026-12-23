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
 * The child's resident memory, in MB. V8's limit does not see decoded
 * pictures or the canvas, which live outside its heap.
 */
export const ISOLATED_RSS_MB = 4096;

/** How often the parent reads the child's resident memory. */
export const RSS_POLL_MS = 250;

/**
 * The limits of the short reads OCR first makes of the same upload
 * (`../ocr-native`): seconds on a large file, so far under the job's own.
 */
export const HELPER_WALL_MS = {
  stripInvisibleText: 120_000,
  countPages: 30_000,
  opensWithoutPassword: 30_000,
} as const;

/** The longest line the child may send; a longer one is a broken child. */
export const MAX_RESULT_LINE_BYTES = 4 * 1024 * 1024;

/** How much of the child's stderr is kept, to tell memory from a crash. */
export const STDERR_TAIL_BYTES = 64 * 1024;
