/**
 * The ONE memo of which target languages this worker has proven it can print
 * as a reflowed PDF (`./pdf-capability`), and its two readers: the heartbeat
 * (`translatePdfLanguages(env)`, awaited by the daemon) and the engine
 * (`translateDeps(env).pdf.languages`, awaited before every render).
 *
 * A leaf on purpose: `./native` reads the settled value and `./pdf-capability`
 * builds its proof from `./native`, so the state cannot live in either
 * without an import cycle. One definition, two readers — a second memo would
 * let the heartbeat advertise a language the engine refuses, or the reverse.
 */
import type { TranslateLanguage } from "@/lib/jobs/translate-pdf";

let memo: Promise<TranslateLanguage[]> | null = null;
let settled: ReadonlySet<TranslateLanguage> | null = null;
/** What the running proof has found so far, and who waits for which. */
const found = new Map<TranslateLanguage, boolean>();
const waiting = new Map<() => void, TranslateLanguage>();

/** How to start the proof, in a worker that has said it will run it. */
let pledged: (() => Promise<unknown>) | null = null;

/**
 * This worker will run the proof, beside its jobs
 * (`daemon/warm-start.ts`). A translation that gets here first starts it: the
 * proofs give way to a running job, so it would otherwise be waiting for a
 * proof that waits for it.
 */
export function pledgeTranslatePdfLanguages(
  prove: () => Promise<unknown>,
): void {
  pledged = prove;
}

/** How long a finished, paid translation waits for the proof, at most. */
export const LANGUAGES_WAIT_MS = 90_000;

/**
 * The settled set, or null when there is none: nothing has run or will run
 * the proof here, it took longer than {@link LANGUAGES_WAIT_MS}, or the job
 * was stopped. Never rejects: the job's paid work is done by now.
 *
 * A job names the `language` it needs. That one is proved next
 * ({@link nextLanguage}) and is all it waits for: the proof of all 21 took
 * over two minutes in a container with two processors (2026-12-23).
 */
export async function provenTranslatePdfLanguages(
  signal?: AbortSignal,
  language?: TranslateLanguage,
): Promise<ReadonlySet<TranslateLanguage> | null> {
  const known = () => language !== undefined && found.has(language);
  if (settled === null && !known() && (memo ?? pledged) && !signal?.aborted) {
    let done = () => {};
    const enough = new Promise<void>((resolve) => (done = resolve));
    const timer = setTimeout(done, LANGUAGES_WAIT_MS);
    signal?.addEventListener("abort", done, { once: true });
    if (language !== undefined) waiting.set(done, language);
    (memo ?? Promise.resolve().then(pledged)).then(done, done);
    await enough;
    clearTimeout(timer);
    waiting.delete(done);
    signal?.removeEventListener("abort", done);
  }
  if (settled === null && known())
    return new Set([...found].filter(([, ok]) => ok).map(([l]) => l));
  return settled;
}

/** The one a job waits for, or the first that is left. */
export function nextLanguage(
  left: readonly TranslateLanguage[],
): TranslateLanguage {
  const wanted = new Set(waiting.values());
  return left.find((language) => wanted.has(language)) ?? left[0]!;
}

/** The proof has judged one. */
export function languageProved(language: TranslateLanguage, ok: boolean): void {
  found.set(language, ok);
  for (const [done, wanted] of [...waiting]) if (wanted === language) done();
}

/**
 * Run `prove` once per process and remember its answer. A throw is an
 * answer too: no language is proven, and the job gets the ZIP alone.
 */
export function memoTranslatePdfLanguages(
  prove: () => Promise<TranslateLanguage[]>,
): Promise<TranslateLanguage[]> {
  memo ??= prove().then(
    (languages) => {
      settled = new Set(languages);
      return languages;
    },
    () => {
      settled = new Set();
      return [];
    },
  );
  return memo;
}

/** Tests only: forget the memo. */
export function resetTranslatePdfLanguagesForTests(): void {
  memo = null;
  settled = null;
  pledged = null;
  found.clear();
  waiting.clear();
}
