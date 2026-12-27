/**
 * Does THIS worker image see a picture that its Ghostscript left out
 * (`picturesKept` in the heartbeat)?
 *
 * What Compress PDF and PDF to PDF/A say of the check rests on this image's
 * own Ghostscript, whose words start it, and its own poppler, which draws
 * both files; and the worker image ships apart from the pages (CLAUDE.md
 * rule 5). Three one-page PDFs (`./pictures-probe`) go through both tools on
 * the deps the daemon's jobs get. A good one must pass, or the check would
 * refuse good files; the one with the lost picture must not; and Compress PDF
 * must deliver the one that is made readable first.
 *
 * The image proofs (`worker:compress-kept`, `worker:pdfa-proof`) also run it
 * with the check taken out, where the file without its picture must come
 * through: otherwise this Ghostscript no longer loses it and the probe proves
 * nothing.
 */
import type { CompressionDeps } from "../compression/engine";
import {
  isolatedCompressionDeps,
  isolatedPdfArchiveDeps,
} from "../isolate/deps";
import { runPdfToPdfA, type PdfArchiveDeps } from "../pdf-archive/engine";
import { PictureLostError } from "./lost-error";
import {
  pictureCopied,
  pictureLeftOut,
  pictureRepaired,
} from "./pictures-probe";

type Env = Record<string, string | undefined>;

/** Five conversions of one small page; generous on a slow host. */
export const PICTURES_PROBE_TIMEOUT_MS = 60_000;

/** What a control sees: the file without its picture was handed over. */
export const NOT_SEEN = "handed over a copy without its picture";

/** Compress PDF's Ghostscript step. Why it fails, or null. */
export async function compressPicturesProblem(
  env: Env = process.env,
  compression: CompressionDeps = isolatedCompressionDeps(env),
): Promise<string | null> {
  const { native, tools } = compression;
  if (!native || !tools.ghostscript) return "no Ghostscript";
  const copy = (pdf: Uint8Array) =>
    native(pdf, {
      engine: "ghostscript",
      options: { profile: "deep", targetDpi: 150 },
    });
  try {
    await copy(pictureLeftOut());
    return `Compress PDF ${NOT_SEEN}`;
  } catch (error) {
    if (!(error instanceof PictureLostError)) throw error;
  }
  for (const good of [pictureCopied(), pictureRepaired()])
    try {
      await copy(good);
    } catch (error) {
      if (!(error instanceof PictureLostError)) throw error;
      return "Compress PDF refused a good copy";
    }
  return null;
}

/** PDF to PDF/A. Why it fails, or null. */
export async function pdfaPicturesProblem(
  env: Env = process.env,
  pdfArchive: PdfArchiveDeps = isolatedPdfArchiveDeps(env),
): Promise<string | null> {
  if (!pdfArchive.ghostscript) return "no Ghostscript";
  const lost = await runPdfToPdfA(pictureLeftOut(), pdfArchive);
  if (lost.ok) return `PDF to PDF/A ${NOT_SEEN}`;
  if (lost.kind !== "picture_lost") return `PDF to PDF/A: ${lost.kind}`;
  const good = await runPdfToPdfA(pictureCopied(), pdfArchive);
  return good.ok ? null : `PDF to PDF/A refused a good copy: ${good.kind}`;
}

export async function provesPicturesKept(
  env: Env = process.env,
  seams: { compression?: CompressionDeps; pdfArchive?: PdfArchiveDeps } = {},
  timeoutMs: number = PICTURES_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  const run = async () =>
    (await compressPicturesProblem(env, seams.compression)) ??
    (await pdfaPicturesProblem(env, seams.pdfArchive));
  try {
    return (await Promise.race([run(), timedOut])) === null;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
