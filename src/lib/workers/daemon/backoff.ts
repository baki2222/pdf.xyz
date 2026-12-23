/**
 * How long an idle `loop` worker waits before claiming again.
 *
 * A flat one-second poll is right when work is arriving and ruinous when it is
 * not: an idle worker issues 86,400 queue reads a day and does nothing with any
 * of them. On a request-metered broker that is not a rounding error — it is the
 * whole budget. A staging worker sat idle for nineteen days on Upstash's
 * 500,000-request free tier and exhausted it in under a week, after which every
 * Redis command failed, the liveness heartbeat could not be written, and the web
 * layer correctly reported a worker it could no longer see.
 *
 * So: hold the fast cadence while work is plausibly still coming, then back off
 * geometrically to a cap. A queue that just went quiet still gets sub-second
 * pickup — the case where a user is waiting — while a worker that has been alone
 * for minutes stops paying to hear silence.
 *
 * That trade is only worth making where silence costs money. The first visitor
 * after a quiet minute waited up to the whole cap for their job to start: 16 of
 * the 24 seconds of a six-page OCR, measured on 2026-12-23. By then the queue
 * had long moved to a broker of our own, which charges nothing for a request.
 * So the cap depends on the broker: see {@link maxIdleSleepMsFor}.
 */

/** Consecutive idle ticks that keep the base cadence before backoff starts. */
export const IDLE_GRACE_TICKS = 30;

/**
 * Ceiling for the backed-off wait where each request is charged for, and
 * wherever the broker answers with errors.
 */
export const DEFAULT_MAX_IDLE_SLEEP_MS = 15_000;

/** Ceiling where it is not: nobody waits longer than the base pace. */
export const UNMETERED_MAX_IDLE_SLEEP_MS = 1_000;

/** A quiet loop says so about this often. Work and errors are always logged. */
export const QUIET_LOG_EVERY_MS = 60_000;

/** Hosts of the Redis REST services that charge for each request. */
const METERED_BROKER_HOST = /\.(?:upstash\.io|vercel-storage\.com)$/i;

/**
 * The longest idle wait for the broker at `origin`. An unknown broker gets the
 * long one: a slow start is a smaller fault than a used-up plan.
 */
export function maxIdleSleepMsFor(origin: string | undefined): number {
  if (!origin || !URL.canParse(origin)) return DEFAULT_MAX_IDLE_SLEEP_MS;
  return METERED_BROKER_HOST.test(new URL(origin).hostname)
    ? DEFAULT_MAX_IDLE_SLEEP_MS
    : UNMETERED_MAX_IDLE_SLEEP_MS;
}

/**
 * Wait before the next claim, given how many consecutive idle/error ticks have
 * happened. `consecutiveIdle` is 1 on the first idle tick.
 *
 * Pure and total: callers pass their own base/cap so this stays unit-testable
 * and the daemon keeps a single source of timing truth.
 */
export function idleBackoffMs(
  baseMs: number,
  maxMs: number,
  consecutiveIdle: number,
): number {
  const cap = Math.max(baseMs, maxMs);
  if (consecutiveIdle <= IDLE_GRACE_TICKS) return baseMs;

  // Doubling starts at the first tick past the grace window.
  const doublings = consecutiveIdle - IDLE_GRACE_TICKS;
  // Guard the shift: 2**n overflows to Infinity long before a real worker gets
  // here, and Infinity * 0 would be NaN if baseMs were ever 0.
  if (doublings >= 32) return cap;

  const grown = baseMs * 2 ** doublings;
  return Number.isFinite(grown) ? Math.min(grown, cap) : cap;
}

/** What a tick did, as far as the next wait is concerned. */
export type PacedOutcome = "idle" | "error" | "work";

/** The wait after a tick, and whether the tick and the wait are worth a line. */
export interface IdleWait {
  readonly sleepMs: number;
  readonly log: boolean;
}

/**
 * The waits of one `loop` run, in order. It counts quiet ticks and errors
 * apart, so that one error on a quiet night is not taken for an outage and a
 * broker that stays down is left alone whatever it charges.
 *
 * It also decides what is logged. The worker's log keeps 30 MB, and two lines
 * for each one-second poll would fill it in about a day; the days before a
 * fault would be gone when someone came to read them. So a quiet tick is logged
 * when the quiet begins, when the wait changes, and once in
 * {@link QUIET_LOG_EVERY_MS}. The tick number in the line shows how many went
 * by.
 */
export function createIdlePacer(
  baseMs: number,
  maxMs: number,
): (outcome: PacedOutcome) => IdleWait {
  let idle = 0;
  let errors = 0;
  let loggedSleepMs: number | undefined;
  let quietMs = 0;
  return (outcome) => {
    if (outcome === "work") {
      idle = errors = 0;
      loggedSleepMs = undefined;
      return { sleepMs: 0, log: true };
    }
    if (outcome === "error") {
      errors += 1;
      loggedSleepMs = undefined;
      const sleepMs = idleBackoffMs(baseMs, DEFAULT_MAX_IDLE_SLEEP_MS, errors);
      return { sleepMs, log: true };
    }
    idle += 1;
    errors = 0;
    const sleepMs = idleBackoffMs(baseMs, maxMs, idle);
    const log = sleepMs !== loggedSleepMs || quietMs >= QUIET_LOG_EVERY_MS;
    if (log) {
      loggedSleepMs = sleepMs;
      quietMs = 0;
    }
    quietMs += sleepMs;
    return { sleepMs, log };
  };
}
