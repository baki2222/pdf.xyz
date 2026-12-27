/**
 * Does THIS worker image give the letters of a page back after Ghostscript
 * (`lettersKept` in the heartbeat)?
 *
 * Ghostscript 10.00.0 writes wrong letters for the glyphs it copies
 * (`./gs-letters`), and `./restore-letters` puts the original's back. What
 * the pages say about selecting and copying text after Compress PDF,
 * Grayscale PDF and PDF to PDF/A rests on that, and the worker image ships
 * apart from the pages (CLAUDE.md rule 5).
 *
 * A small PDF (`./letters-probe`) goes through this image's own Ghostscript
 * twice, on the deps the daemon's jobs get: Compress PDF's runner, asked
 * directly because its engine hands the upload back when that is smaller, and
 * a whole PDF to PDF/A job in the executor's order. The text is read back by
 * poppler, which is no part of the repair. The image proofs
 * (`worker:compress-kept`, `worker:pdfa-proof`) also run it with the step
 * taken out, and must see it fail there.
 */
import { proveThroughExecutorOrder } from "../capability-chain";
import type { CompressionDeps } from "../compression/engine";
import {
  isolatedCompressionDeps,
  isolatedPdfArchiveDeps,
} from "../isolate/deps";
import type { PdfArchiveDeps } from "../pdf-archive/engine";
import { resolveNativePdfTextReader } from "../pdf-text/native";
import { createProcessorRegistry } from "../processor";
import { LETTERS_PROBE_BASE64 } from "./letters-probe";

type Env = Record<string, string | undefined>;

/** Words of each page, which the damage would break. */
export const LETTERS_PROBE_WORDS = [
  ["কৃষ্ণ"],
  ["Каждое", "школа", "гимн"],
  ["школа"],
  ["fifth"],
] as const;

/** Two real conversions of four small pages; generous on a slow host. */
export const LETTERS_PROBE_TIMEOUT_MS = 60_000;

export const lettersProbePdf = () =>
  new Uint8Array(Buffer.from(LETTERS_PROBE_BASE64, "base64"));

export interface LettersProofSeams {
  compression?: CompressionDeps;
  pdfArchive?: PdfArchiveDeps;
  readText?: (pdf: Uint8Array) => Promise<string>;
}

/** The first word that is not on its page, or null. */
export function missingWord(text: string): string | null {
  const pages = text.split("\f");
  for (const [n, words] of LETTERS_PROBE_WORDS.entries())
    for (const word of words)
      if (!pages[n]?.includes(word)) return `${word} on page ${n + 1}`;
  return null;
}

/** Compress PDF's deep step. Why it fails, or null. */
export async function compressLettersProblem(
  env: Env = process.env,
  seams: LettersProofSeams = {},
): Promise<string | null> {
  const compression = seams.compression ?? isolatedCompressionDeps(env);
  const read = seams.readText ?? resolveNativePdfTextReader(env);
  if (!compression.native || !compression.tools.ghostscript || !read)
    return "no Ghostscript or no text reader";
  const output = await compression.native(lettersProbePdf(), {
    engine: "ghostscript",
    options: { profile: "deep", targetDpi: 150 },
  });
  const missing = missingWord(await read(output));
  return missing && `Compress PDF lost ${missing}`;
}

/** PDF to PDF/A. Why it fails, or null. */
export async function pdfaLettersProblem(
  env: Env = process.env,
  seams: LettersProofSeams = {},
): Promise<string | null> {
  const pdfArchive = seams.pdfArchive ?? isolatedPdfArchiveDeps(env);
  const read = seams.readText ?? resolveNativePdfTextReader(env);
  if (!pdfArchive.ghostscript || !read)
    return "no Ghostscript or no text reader";
  const artifact = await proveThroughExecutorOrder({
    tool: "pdf-to-pdfa",
    input: {
      bytes: lettersProbePdf(),
      filename: "probe.pdf",
      contentType: "application/pdf",
    },
    options: { standard: "PDF/A-2b" },
    registry: createProcessorRegistry({ pdfArchive }),
    env,
  });
  if (!artifact) return "PDF to PDF/A did not deliver";
  const missing = missingWord(await read(artifact.bytes));
  return missing && `PDF to PDF/A lost ${missing}`;
}

export async function provesLettersKept(
  env: Env = process.env,
  seams: LettersProofSeams = {},
  timeoutMs: number = LETTERS_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  const run = async () =>
    (await compressLettersProblem(env, seams)) ??
    (await pdfaLettersProblem(env, seams));
  try {
    return (await Promise.race([run(), timedOut])) === null;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
