import { describe, expect, it } from "vitest";
import {
  createIdlePacer,
  DEFAULT_MAX_IDLE_SLEEP_MS,
  IDLE_GRACE_TICKS,
  idleBackoffMs,
  maxIdleSleepMsFor,
  type PacedOutcome,
  QUIET_LOG_EVERY_MS,
  UNMETERED_MAX_IDLE_SLEEP_MS,
} from "./backoff";

const BASE = 1_000;
const MAX = DEFAULT_MAX_IDLE_SLEEP_MS;

describe("idleBackoffMs", () => {
  it("holds the base cadence through the grace window", () => {
    for (const n of [1, 2, IDLE_GRACE_TICKS - 1, IDLE_GRACE_TICKS]) {
      expect(idleBackoffMs(BASE, MAX, n)).toBe(BASE);
    }
  });

  it("doubles once past the grace window", () => {
    expect(idleBackoffMs(BASE, MAX, IDLE_GRACE_TICKS + 1)).toBe(2_000);
    expect(idleBackoffMs(BASE, MAX, IDLE_GRACE_TICKS + 2)).toBe(4_000);
    expect(idleBackoffMs(BASE, MAX, IDLE_GRACE_TICKS + 3)).toBe(8_000);
  });

  it("never exceeds the cap, however long it stays quiet", () => {
    for (const n of [IDLE_GRACE_TICKS + 4, 100, 10_000, 1e6]) {
      expect(idleBackoffMs(BASE, MAX, n)).toBe(MAX);
    }
  });

  it("treats a cap below the base as the base", () => {
    expect(idleBackoffMs(5_000, 1_000, IDLE_GRACE_TICKS + 9)).toBe(5_000);
  });

  it("stays finite for absurd idle counts", () => {
    const result = idleBackoffMs(BASE, MAX, Number.MAX_SAFE_INTEGER);
    expect(Number.isFinite(result)).toBe(true);
    expect(result).toBe(MAX);
  });

  it("cuts an idle day's polling by well over an order of magnitude", () => {
    // The whole point: a worker left alone must stop paying to hear silence.
    // Before, every idle tick cost one base-cadence poll, all day long.
    const flatPollsPerDay = 86_400_000 / BASE;

    let ms = 0;
    let ticks = 0;
    while (ms < 86_400_000) {
      ticks += 1;
      ms += idleBackoffMs(BASE, MAX, ticks);
    }

    expect(flatPollsPerDay).toBe(86_400);
    expect(ticks).toBeLessThan(flatPollsPerDay / 10);
  });
});

describe("maxIdleSleepMsFor", () => {
  it("keeps the long wait for a broker that charges for each request", () => {
    for (const origin of [
      "https://eu1-calm-owl-12345.upstash.io",
      "https://EU1-CALM-OWL.UPSTASH.IO:443",
      "https://calm-owl-12345.kv.vercel-storage.com",
    ])
      expect(maxIdleSleepMsFor(origin), origin).toBe(MAX);
  });

  it("keeps a visitor waiting no longer than the base pace on any other", () => {
    for (const origin of [
      "https://queue.example.com",
      "http://127.0.0.1:8079",
      // Only the end of the host names the provider.
      "https://upstash.io.example.com",
      "https://notupstash.io",
    ])
      expect(maxIdleSleepMsFor(origin), origin).toBe(
        UNMETERED_MAX_IDLE_SLEEP_MS,
      );
    expect(UNMETERED_MAX_IDLE_SLEEP_MS).toBeLessThanOrEqual(1_000);
  });

  it("keeps the long wait when the broker is not known", () => {
    expect(maxIdleSleepMsFor(undefined)).toBe(MAX);
    expect(maxIdleSleepMsFor("not an address")).toBe(MAX);
  });
});

/** A pacer on a clock that the waits, and the polls themselves, move on. */
function pacer(maxMs: number, pollMs = 0) {
  let clock = 0;
  const after = createIdlePacer(BASE, maxMs, () => clock);
  return {
    clock: () => clock,
    after: (outcome: PacedOutcome) => {
      clock += pollMs;
      const wait = after(outcome);
      clock += wait.sleepMs;
      return wait;
    },
  };
}

describe("createIdlePacer", () => {
  it("never waits longer than the ceiling it was given", () => {
    const { after } = pacer(UNMETERED_MAX_IDLE_SLEEP_MS);
    for (let n = 0; n < 5_000; n += 1)
      expect(after("idle").sleepMs).toBe(UNMETERED_MAX_IDLE_SLEEP_MS);
  });

  it("logs about one line a minute while nothing comes, whatever the pace, the poll or the answers", () => {
    // The worker's log keeps 30 MB. Two lines for each one-second poll would
    // fill it in about a day, and the week before a fault would be gone.
    const day = 86_400_000;
    const answers: Record<string, (n: number) => PacedOutcome> = {
      quiet: () => "idle",
      "half errors": (n) => (n % 2 ? "error" : "idle"),
      "one error in twenty": (n) => (n % 20 ? "idle" : "error"),
      down: () => "error",
    };
    for (const maxMs of [UNMETERED_MAX_IDLE_SLEEP_MS, MAX])
      for (const pollMs of [40, 10_000])
        for (const [kind, answer] of Object.entries(answers)) {
          const { after, clock } = pacer(maxMs, pollMs);
          const name = `${kind}, ceiling ${maxMs}, a poll takes ${pollMs}`;
          let lines = 0;
          let last = 0;
          let gap = 0;
          for (let n = 0; clock() < day; n += 1) {
            const wait = after(answer(n));
            if (!wait.log) continue;
            lines += 1;
            gap = Math.max(gap, clock() - last);
            last = clock();
          }
          // Two kinds of answer, each once a minute at most, and the few
          // lines of the first half minute.
          const kinds = kind === "quiet" || kind === "down" ? 1 : 2;
          expect(lines, name).toBeLessThan(
            (kinds * day) / QUIET_LOG_EVERY_MS + 20,
          );
          // And it is never silent for long: a stuck loop must stand out.
          expect(gap, name).toBeLessThan(QUIET_LOG_EVERY_MS + pollMs + 2 * MAX);
        }
  });

  it("logs the first quiet wait after work and each change of length", () => {
    const { after } = pacer(MAX);
    expect(after("idle")).toEqual({ sleepMs: BASE, log: true });
    expect(after("idle")).toEqual({ sleepMs: BASE, log: false });
    after("work");
    const logged: number[] = [];
    for (let n = 0; n < IDLE_GRACE_TICKS + 5; n += 1) {
      const wait = after("idle");
      if (wait.log) logged.push(wait.sleepMs);
    }
    expect(logged).toEqual([BASE, 2_000, 4_000, 8_000, MAX]);
  });

  it("is quick again after work, however long the quiet or the outage before it", () => {
    const kinds = ["idle", "error"] as const;
    for (const before of kinds)
      for (const next of kinds) {
        const { after } = pacer(MAX);
        for (let n = 0; n < 200; n += 1) after(before);
        expect(after(before).sleepMs, before).toBe(MAX);
        expect(after("work")).toEqual({ sleepMs: 0, log: true });
        expect(after(next), `${before}, work, ${next}`).toEqual({
          sleepMs: BASE,
          log: true,
        });
      }
  });

  it("backs away from a broker that answers with errors, whatever it charges", () => {
    const { after } = pacer(UNMETERED_MAX_IDLE_SLEEP_MS);
    const waits = Array.from({ length: IDLE_GRACE_TICKS + 5 }, () =>
      after("error"),
    );
    expect(waits.filter((wait) => wait.log).map((w) => w.sleepMs)).toEqual([
      BASE,
      2_000,
      4_000,
      8_000,
      MAX,
    ]);
    expect(waits.at(-1)!.sleepMs).toBe(MAX);
    // It is back: the next wait is short again, and the log says so.
    expect(after("idle")).toEqual({ sleepMs: BASE, log: true });
  });

  it("does not take one error on a quiet night for an outage", () => {
    const { after } = pacer(UNMETERED_MAX_IDLE_SLEEP_MS);
    for (let n = 0; n < 500; n += 1) after("idle");
    expect(after("error")).toEqual({ sleepMs: BASE, log: true });
    expect(after("idle").sleepMs).toBe(BASE);
  });

  it("polls a broker that charges no more often because it sometimes fails", () => {
    const { after } = pacer(MAX);
    for (let n = 0; n < 100; n += 1) after(n % 2 ? "error" : "idle");
    for (let n = 0; n < 100; n += 1)
      expect(after(n % 2 ? "error" : "idle").sleepMs).toBe(MAX);
  });
});
