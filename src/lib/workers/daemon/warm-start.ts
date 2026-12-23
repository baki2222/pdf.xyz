/**
 * A new worker takes jobs while it proves what it can do.
 *
 * Every deploy replaces the worker. Until 2026-12-23 the new one ran every
 * proof (`./proved-capabilities`) before its first look at the queue, so every
 * visitor's job waited for all of them: two minutes on an ordinary deploy,
 * almost four with cold disks. No job needs a proof to run. A proof decides
 * what a PAGE may offer, and the engine a job runs on refuses for itself.
 *
 * So the daemon's loop starts at once and the proofs run here, one at a time,
 * beside it. Four rules:
 *
 *  - NOTHING UNPROVED IS PUBLISHED. {@link WarmStart.now} names what is still
 *    pending, and the heartbeat leaves those keys out of its capabilities.
 *  - A JOB COMES FIRST. A proof starts when no job is running, or when it has
 *    waited `yieldMs` for that. All of them together wait `yieldTotalMs` and
 *    no longer: a queue that is never empty must not keep a page's options
 *    away for much more than the proofs' own time. One that has started is not
 *    interrupted. A "no" from a proof that shared the processors with a job
 *    may be the job's doing, so that one is asked once more, after the rest.
 *  - ONE BAD PROOF COSTS ITS OWN KEY. One that throws, or that has not
 *    answered in `limitMs`, is `failed`, by name, and the next one runs. An
 *    answer that comes after all is taken.
 *  - A STOP ENDS IT. No proof starts after {@link WarmStart.stop}, and what a
 *    running one answers is dropped: its browser is about to be killed, and
 *    "no" from a killed browser proves nothing.
 *
 * The cache the HEALTHCHECK reads is written once, when every proof has
 * answered. Until then a health check finds none and publishes nothing, so it
 * cannot put a shorter record over the daemon's; with a failed one it never
 * does, and the daemon's own heartbeat stands.
 */
import os from "node:os";
import { pledgeTranslatePdfLanguages } from "@/lib/workers/translate/pdf-languages";
import {
  PROVED_CAPABILITIES,
  writeProofCache,
  type ProofCacheKey,
  type ProvedCapabilities,
  type ProvedKey,
  type Provers,
} from "./proved-capabilities";

/** See rule three. */
export const PROOF_LIMIT_MS = 5 * 60_000;
/**
 * The one that is 21 Chromium prints. In the image with 2 processors it took
 * 64 s alone, 176 s on a first run, and 289 s and 336 s beside steady jobs
 * (2026-12-23).
 */
export const LONG_PROOF_LIMIT_MS = 20 * 60_000;
const limitFor = (key: ProvedKey) =>
  key === "translatePdfLanguages" ? LONG_PROOF_LIMIT_MS : PROOF_LIMIT_MS;
/** See rule two: one proof's wait, and every proof's together. */
export const PROOF_YIELD_MS = 30_000;
export const PROOF_YIELD_TOTAL_MS = 2 * 60_000;
/** A queue with more in it is asked again at once: that is not idle yet. */
const QUIET_MS = 1_000;

export type WarmStartEvent =
  | { readonly event: "proof_started"; readonly key: ProvedKey }
  | {
      readonly event: "proof";
      readonly key: ProvedKey;
      /**
       * `yes`/`no`: it answered. `again`: it said no beside a job, and will
       * be asked once more. The other two: it did not answer.
       */
      readonly outcome: "yes" | "no" | "again" | "threw" | "timed_out";
      readonly ms: number;
    }
  | {
      readonly event: "heartbeat_proofs";
      readonly source: "proved";
      readonly cacheWritten: boolean;
      readonly ms: number;
      readonly failed: readonly ProvedKey[];
    };

export interface WarmStartOptions {
  readonly env: Record<string, string | undefined>;
  /** Null when the image has no fingerprint: nothing can be cached. */
  readonly key: ProofCacheKey | null;
  readonly dir?: string;
  readonly provers?: Provers;
  readonly log: (event: WarmStartEvent) => void;
  readonly limitMs?: number;
  readonly yieldMs?: number;
  readonly yieldTotalMs?: number;
}

export interface WarmStart {
  /** What is proved by now, and what is not. */
  now(): {
    readonly proved: Partial<ProvedCapabilities>;
    readonly pending: readonly ProvedKey[];
    readonly failed: readonly ProvedKey[];
  };
  /** Run them all, in order. Settles when the last has; never rejects. */
  run(): Promise<void>;
  /** The daemon took a job. */
  jobStarted(): void;
  /** It is done with it. Nothing when there was none. */
  jobEnded(): void;
  stop(): void;
}

export function createWarmStart(opts: WarmStartOptions): WarmStart {
  const provers = opts.provers ?? PROVED_CAPABILITIES;
  const yieldMs = opts.yieldMs ?? PROOF_YIELD_MS;
  /** What is left of every proof's waiting together. */
  let patience = opts.yieldTotalMs ?? PROOF_YIELD_TOTAL_MS;
  const keys = Object.keys(provers) as ProvedKey[];
  const proved: Record<string, unknown> = {};
  const failed = new Set<ProvedKey>();
  let stopped = false;
  let job = false;
  /** A job ran at some moment of the proof in hand. */
  let shared = false;
  /** When the last job ended; null before the first. */
  let endedAt: number | null = null;

  const cache = (): boolean =>
    opts.key !== null &&
    keys.every((key) => key in proved) &&
    writeProofCache(
      opts.dir ?? os.tmpdir(),
      opts.key,
      proved as unknown as ProvedCapabilities,
    );

  const busy = () =>
    job || (endedAt !== null && performance.now() - endedAt < QUIET_MS);

  /** Until no job runs, the wait is used up, or a stop is asked for. */
  async function untilIdle(): Promise<void> {
    const from = performance.now();
    const most = Math.min(yieldMs, patience);
    while (busy() && !stopped && performance.now() - from < most)
      await new Promise((resolve) => setTimeout(resolve, 100));
    patience -= performance.now() - from;
  }

  /**
   * One proof, until it has answered, thrown, or taken too long. `again`: ask
   * it once more later; absent when this is that time.
   */
  function prove(
    key: ProvedKey,
    all: { settled: boolean },
    again?: () => void,
  ): Promise<void> {
    const from = performance.now();
    shared = job;
    opts.log({ event: "proof_started", key });
    return new Promise((next) => {
      const say = (
        outcome: Extract<WarmStartEvent, { event: "proof" }>["outcome"],
      ) => {
        opts.log({
          event: "proof",
          key,
          outcome,
          ms: Math.round(performance.now() - from),
        });
        next();
      };
      const timer = setTimeout(
        () => {
          failed.add(key);
          say("timed_out");
        },
        opts.limitMs ?? limitFor(key),
      );
      const give = (answer?: { value: unknown }) => {
        clearTimeout(timer);
        if (stopped) return next();
        if (answer === undefined) {
          // One that had timed out is failed already, and has been logged.
          if (failed.has(key)) return;
          failed.add(key);
          return say("threw");
        }
        const { value } = answer;
        const no = value === false || (Array.isArray(value) && !value.length);
        // Late, it is not asked again: the run may be over by now.
        if (no && shared && again && !failed.has(key)) {
          again();
          return say("again");
        }
        proved[key] = value;
        failed.delete(key);
        say(no ? "no" : "yes");
        if (all.settled) cache();
      };
      // `Promise.resolve().then`: one that throws before its first `await`
      // is a proof that threw too.
      Promise.resolve()
        .then((): Promise<unknown> => provers[key].prove(opts.env))
        .then(
          (value) => give({ value }),
          () => give(),
        );
    });
  }

  return {
    now: () => ({
      proved: { ...proved } as Partial<ProvedCapabilities>,
      pending: keys.filter((key) => !(key in proved) && !failed.has(key)),
      failed: [...failed],
    }),
    async run() {
      const from = performance.now();
      const all = { settled: false };
      pledgeTranslatePdfLanguages(() =>
        provers.translatePdfLanguages.prove(opts.env),
      );
      const queue = [...keys];
      // `queue` grows while it is walked: what is asked once more comes last.
      for (const [turn, key] of queue.entries()) {
        await untilIdle();
        if (stopped) return;
        const first = turn < keys.length;
        await prove(key, all, first ? () => queue.push(key) : undefined);
      }
      if (stopped) return;
      all.settled = true;
      opts.log({
        event: "heartbeat_proofs",
        source: "proved",
        cacheWritten: cache(),
        ms: Math.round(performance.now() - from),
        failed: [...failed],
      });
    },
    jobStarted() {
      job = true;
      shared = true;
    },
    jobEnded() {
      if (!job) return;
      job = false;
      endedAt = performance.now();
    },
    stop() {
      stopped = true;
    },
  };
}
