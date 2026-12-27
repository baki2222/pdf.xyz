/**
 * The step after every Ghostscript run that hands a PDF to a visitor
 * (Compress PDF's deep, gray and target-size runs, PDF to PDF/A), and after the
 * one that changes print colours for PDF to SVG: the letters of the original,
 * put back (`./restore-letters`).
 *
 * It can only help. A file it cannot read, a limit it meets or a process that
 * dies leaves Ghostscript's file as it is, which is what a visitor got before
 * this step existed; it never fails a job. Only a lost attempt passes
 * through. Its time is what the job has left.
 */
import { looksLikePdf } from "../compression/engine";
import { rethrowIfAttemptAbort } from "../attempt-abort";

export interface LettersOptions {
  /** The most it may take. */
  timeoutMs: number;
  signal?: AbortSignal;
}

/**
 * Reads both files; null when there is nothing to change. The daemon's runs
 * in a process of its own (`../isolate/deps`).
 */
export type LettersReader = (
  original: Uint8Array,
  written: Uint8Array,
  options: LettersOptions,
) => Promise<Uint8Array | null>;

/** The reader where it is called: tests, proofs and local development. */
export const restoreHere: LettersReader = async (original, written) => {
  const { restoreLetters } = await import("./restore-letters");
  return (await restoreLetters(original, written)).bytes;
};

/**
 * Could the file have letters to put right? Ghostscript writes its
 * dictionaries plain, so a scan or a drawing is told from its bytes and costs
 * no process.
 */
function hasLetters(written: Uint8Array): boolean {
  const bytes = Buffer.from(
    written.buffer,
    written.byteOffset,
    written.byteLength,
  );
  return bytes.includes("/ToUnicode") || bytes.includes("/Type0");
}

export async function withOriginalLetters(
  original: Uint8Array,
  written: Uint8Array,
  options: LettersOptions & {
    read: LettersReader;
    /** A file larger than this would be refused; Ghostscript's stays. */
    maxBytes: number;
  },
): Promise<Uint8Array> {
  const { read, maxBytes, timeoutMs, signal } = options;
  if (timeoutMs < 1 || !looksLikePdf(written) || !hasLetters(written))
    return written;
  try {
    const bytes = await read(original, written, {
      timeoutMs,
      ...(signal ? { signal } : {}),
    });
    return bytes && bytes.byteLength <= maxBytes && looksLikePdf(bytes)
      ? bytes
      : written;
  } catch (error) {
    rethrowIfAttemptAbort(error);
    return written;
  }
}
