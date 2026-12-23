import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MAX_IDLE_SLEEP_MS } from "./backoff";
import { createWorkerDaemon } from "./daemon";
import {
  createStopSignal,
  FORCED_STOP_EXIT,
  listenForStop,
} from "./stop-signal";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the daemon's answer to a stop signal", () => {
  it("remembers the first and says so once; the second exits", () => {
    const said: string[] = [];
    const exits: number[] = [];
    const stop = createStopSignal({
      onStop: (signal) => said.push(signal),
      exit: (code) => exits.push(code),
    });
    expect(stop.stopping()).toBe(false);
    stop.request("SIGTERM");
    expect(stop.stopping()).toBe(true);
    expect(exits).toEqual([]);
    stop.request("SIGINT");
    expect(exits).toEqual([FORCED_STOP_EXIT]);
    expect(said).toEqual(["SIGTERM"]);
  });

  it("waits the whole time when nobody asks", async () => {
    const stop = createStopSignal({ onStop: () => {} });
    let woke = false;
    void stop.sleep(1_000).then(() => (woke = true));
    await vi.advanceTimersByTimeAsync(999);
    expect(woke).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(woke).toBe(true);
  });

  it("an idle daemon ends at once, not after its longest wait", async () => {
    const stop = createStopSignal({ onStop: () => {} });
    const daemon = createWorkerDaemon({
      executor: {
        runOnce: async () => ({ outcome: "idle" }),
        drain: async () => [],
      },
      shouldStop: stop.stopping,
      sleep: stop.sleep,
    });
    let reason: string | undefined;
    void daemon
      .run({ mode: "loop", idleSleepMs: DEFAULT_MAX_IDLE_SLEEP_MS })
      .then((summary) => (reason = summary.reason));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reason).toBeUndefined();
    stop.request("SIGTERM");
    await vi.advanceTimersByTimeAsync(0);
    expect(reason).toBe("stopped");
    // And a wait that begins after the signal is no wait.
    await stop.sleep(60_000);
  });

  it("hears SIGTERM, which a container platform sends, and SIGINT", () => {
    const before = {
      SIGINT: process.listeners("SIGINT"),
      SIGTERM: process.listeners("SIGTERM"),
    };
    const said: string[] = [];
    listenForStop({
      stopping: () => false,
      request: (signal) => said.push(signal),
      sleep: async () => {},
    });
    try {
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        const added = process
          .listeners(signal)
          .filter((one) => !before[signal].includes(one));
        expect(added).toHaveLength(1);
        added[0]!(signal);
        process.removeListener(signal, added[0]!);
      }
      expect(said).toEqual(["SIGINT", "SIGTERM"]);
    } finally {
      for (const signal of ["SIGINT", "SIGTERM"] as const)
        for (const one of process.listeners(signal))
          if (!before[signal].includes(one))
            process.removeListener(signal, one);
    }
  });
});
