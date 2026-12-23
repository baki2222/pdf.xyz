/**
 * The daemon's answer to being asked to stop: finish the job in hand, take no
 * other, and end.
 *
 * The first SIGINT or SIGTERM is remembered, and the loop reads it before
 * every tick (`shouldStop`). It also ends the wait between two empty polls,
 * which grows to 15 s: a worker with nothing to do must not use up half the
 * platform's grace asleep. A second signal is the way out for an operator who
 * will not wait: it exits at once.
 *
 * A module of its own so that the in-image stop proof
 * (`scripts/worker-stop-stand-in.ts`) stops with the daemon's code and not
 * with a copy of it.
 */

/** What a second signal exits with: 128 + SIGINT, as a shell reports it. */
export const FORCED_STOP_EXIT = 130;

export interface StopSignal {
  /** Has a stop been asked for? */
  stopping(): boolean;
  /** Ask for one. The second call exits. */
  request(signal: string): void;
  /** Wait `ms`, or until a stop is asked for, whichever is first. */
  sleep(ms: number): Promise<void>;
}

export function createStopSignal(deps: {
  onStop: (signal: string) => void;
  exit?: (code: number) => void;
}): StopSignal {
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  let stopping = false;
  let wake = () => {};
  return {
    stopping: () => stopping,
    request(signal) {
      if (stopping) return exit(FORCED_STOP_EXIT);
      stopping = true;
      deps.onStop(signal);
      wake();
    },
    sleep(ms) {
      if (stopping) return Promise.resolve();
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    },
  };
}

/** Hear the two signals a terminal and a container platform send. */
export function listenForStop(stop: StopSignal): void {
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => stop.request(signal));
}
