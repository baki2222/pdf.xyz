/**
 * Long work on the worker's one thread, done in steps.
 *
 * The daemon runs one job at a time in one process, so a loop over a visitor's
 * file that takes seconds holds the heartbeat, the lease renewal and the answer to
 * a cancel for as long. Work whose size a full-size file can make seconds long is
 * written as a generator that yields now and then; {@link inTurns} runs it and
 * lets the event loop have a turn whenever a slice has been used up.
 *
 * This is for work that is long because the FILE is large. Work that is long
 * because it grows faster than its input wants a better loop, not more turns.
 */

import { throwIfAttemptAborted } from "./attempt-abort";

/** How long a run of steps may hold the thread before it gives way. */
export const SLICE_MS = 40;

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Run `steps` to the end, giving the event loop a turn every {@link SLICE_MS}. A
 * turn is when a cancel arrives: once `signal` has aborted, no more steps are run.
 */
export async function inTurns<T>(
  steps: Generator<void, T>,
  signal?: AbortSignal,
): Promise<T> {
  let since = performance.now();
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    if (performance.now() - since < SLICE_MS) continue;
    await turn();
    throwIfAttemptAborted(signal);
    since = performance.now();
  }
}

/** Run `steps` to the end in one go, for a caller that cannot wait. */
export function atOnce<T>(steps: Generator<void, T>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
