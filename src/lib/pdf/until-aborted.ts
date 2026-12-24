/**
 * `work`, or an `AbortError` as soon as `signal` aborts. For a wait that
 * nothing else ends: pdf.js reads a page only when the character map it asked
 * for has come, and a Cancel that waits for the page waits for the map. What
 * `work` does later is dropped; closing the document ends it.
 */
export async function untilAborted<T>(
  work: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return work;
  let stop = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(new DOMException("Aborted", "AbortError"));
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
