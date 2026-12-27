/**
 * The step before a Ghostscript run: the file it is given, when a picture in
 * it needs the little that `./repair-pictures` can be certain of.
 *
 * It can only help. A file with neither in it costs one look at its bytes
 * and no process; one that cannot be read goes to Ghostscript as it
 * came, and `./after-ghostscript` looks at the page either way.
 */
import { rethrowIfAttemptAbort } from "../attempt-abort";

/** The part of a run's time the repair may take: the rest is Ghostscript's. */
const REPAIR_SHARE = 1 / 4;

export interface RepairOptions {
  /** The most it may take. */
  timeoutMs: number;
  signal?: AbortSignal;
}

/** Reads the upload; null when there is nothing to put right. */
export type PictureRepairer = (
  pdf: Uint8Array,
  options: RepairOptions,
) => Promise<Uint8Array | null>;

/** The repairer where it is called: tests and local development. */
export const repairHere: PictureRepairer = async (pdf) => {
  const { repairPictures } = await import("./repair-pictures");
  return repairPictures(pdf);
};

const has = (pdf: Uint8Array, part: string | Buffer) =>
  Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength).includes(part);

/** A stream that starts as a JPEG 2000 codestream does; one in a JP2 file is inside a box. */
const BARE_CODESTREAM = Buffer.from([0x0a, 0xff, 0x4f, 0xff, 0x51]);

const isLetter = (byte: number | undefined) =>
  byte !== undefined && /[A-Za-z]/.test(String.fromCharCode(byte));

/**
 * May the file show a picture? A stream's own entries are never packed away.
 * `/ImageB` and the like do not count: many a page without one lists them.
 */
export function mayHavePictures(pdf: Uint8Array): boolean {
  const name = "/Image";
  const bytes = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength);
  let at = bytes.indexOf(name);
  while (at !== -1 && isLetter(bytes[at + name.length]))
    at = bytes.indexOf(name, at + name.length);
  return at !== -1;
}

export async function withReadablePictures(
  pdf: Uint8Array,
  /** `timeoutMs`: what the whole run has. */
  options: RepairOptions & { repair: PictureRepairer },
): Promise<Uint8Array> {
  const { repair, ...run } = options;
  if (
    has(pdf, "/Encrypt") ||
    !(has(pdf, "/Crypt") || has(pdf, BARE_CODESTREAM))
  )
    return pdf;
  try {
    const timeoutMs = Math.max(1, Math.floor(run.timeoutMs * REPAIR_SHARE));
    return (await repair(pdf, { ...run, timeoutMs })) ?? pdf;
  } catch (error) {
    rethrowIfAttemptAbort(error);
    return pdf;
  }
}
