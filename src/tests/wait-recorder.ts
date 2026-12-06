import { configure, getConfig } from "@testing-library/react";
import type { WaitRecord } from "./time-bound-core";

/**
 * Times every testing-library wait (`findBy*`, `findAllBy*`, `waitFor`,
 * `waitForElementToBeRemoved`) and hands the records to the test's meta, so
 * `TimeoutHeadroomReporter` can list the waits that came close to their
 * timeout (the audit's class c: 1,023 waits on the 1 s default, 439 with a
 * timeout of their own).
 *
 * How: every one of those goes through testing-library's
 * `getConfig().asyncWrapper`, synchronously from the test's own call, so a
 * wrapper around it sees the call site on the stack and the elapsed time of
 * the whole wait. The reporter reads the call site's own `timeout:` from
 * source and compares against THAT (critic P6) — the wrapper cannot see
 * per-call options.
 *
 * Recorded in a `finally`, so a wait that times out is recorded too (CLAUDE.md
 * rule 3: the failure path carries the measurement).
 *
 * Under `isolate: false`, `setup.ts` runs once per FILE in one realm, so the
 * wrapper is marked and installed once; the buffer lives on `globalThis` for
 * the same reason, and each file's `afterEach` drains it into its test.
 *
 * `vi.waitFor` (59 call sites on 2026-11-21) does not go through
 * testing-library, so `installViWaitRecorder` wraps it the same way, held
 * to vitest's 1000 ms default when the call passes no timeout of its own.
 *
 * HISTORY: on f8d48720 this comment said "the guard's sleep and deadline
 * rules see" `vi.waitFor` and `expect.poll`. They did not — nothing did
 * (reviewer, 2026-11-21): a comment standing in for a guard. Still not
 * covered: vitest's `expect.poll`, used once in the tree
 * (`poll-leak-guard.test.ts`, a planted control with no timeout of its own).
 */

const MARK = Symbol.for("pdfxyz.waitRecorder");
const BUFFER = Symbol.for("pdfxyz.waitRecords");

type Wrapper = ((cb: () => Promise<unknown>) => Promise<unknown>) & {
  [MARK]?: true;
};

function buffer(): WaitRecord[] {
  const g = globalThis as unknown as Record<symbol, WaitRecord[] | undefined>;
  return (g[BUFFER] ??= []);
}

const INTENDED = Symbol.for("pdfxyz.waitIntended");
type IntendedSlot = Record<symbol, string | undefined>;

/** The reason set by the `intendTimeout` call now running, if any. */
function intendedNow(): string | undefined {
  return (globalThis as unknown as IntendedSlot)[INTENDED];
}

/**
 * Starts waits that are MEANT to time out: every wait whose call starts
 * while `start` runs (synchronously) is recorded with `intended: reason`,
 * and the report says "timed out as intended" for it instead of "TIMED
 * OUT" — or, if it did not time out, names it as a self-test gone blind.
 * Returns what `start` returns (typically the wait's promise, unawaited).
 *
 * Scoped to the synchronous start on purpose: both recorders read the call
 * site from the stack before their first `await`, and they read this slot
 * at the same moment, so a wait started later, by anything, is an ordinary
 * one. On a global slot, like the buffer, for the same reason (one realm
 * per worker under `isolate: false`).
 */
export function intendTimeout<T>(reason: string, start: () => T): T {
  const slot = globalThis as unknown as IntendedSlot;
  const before = slot[INTENDED];
  slot[INTENDED] = reason;
  try {
    return start();
  } finally {
    slot[INTENDED] = before;
  }
}

/** The first frame in a test file, or under src/tests or e2e, that is not this machinery. */
export function waitCallSite(
  stack: string,
): { file: string; line: number; column: number } | null {
  for (const frame of stack.split("\n").slice(1)) {
    // `at fn (loc)` or a bare `at [async ]loc`: the location is the
    // parenthesised part, else what follows `at `. (The old single pattern
    // took "at /home/..." as the file on Linux, where a path has no drive
    // letter to anchor it: CI run 44917160721.)
    const t = frame.trim().replace(/^at\s+(?:async\s+)?/, "");
    const loc = /\(([^()]+)\)\s*$/.exec(t)?.[1] ?? t;
    const m = /^(.+):(\d+):(\d+)$/.exec(loc.trim());
    if (!m) continue;
    // file:///home/x keeps its root; file:///E:/x drops the slash before
    // the drive letter.
    const file = m[1]!
      .replace(/^file:\/\//, "")
      .replace(/^\/([A-Za-z]:)/, "$1")
      .replace(/\\/g, "/");
    if (/node_modules|wait-recorder\.ts|\/setup\.ts$/.test(file)) continue;
    if (
      /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) ||
      /\/src\/tests\//.test(file) ||
      /\/e2e\//.test(file)
    )
      return { file, line: Number(m[2]), column: Number(m[3]) };
  }
  return null;
}

/** Wraps testing-library's asyncWrapper once per realm; returns whether it installed. */
export function installWaitRecorder(): boolean {
  const inner = getConfig().asyncWrapper as Wrapper;
  if (inner[MARK]) return false;
  const wrapper: Wrapper = async (cb) => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 40;
    const stack = new Error().stack ?? "";
    Error.stackTraceLimit = limit;
    const site = waitCallSite(stack);
    const intended = intendedNow();
    const defaultTimeoutMs = getConfig().asyncUtilTimeout;
    const started = performance.now();
    let rejected = true;
    try {
      const out = await inner(cb);
      rejected = false;
      return out;
    } finally {
      if (site)
        buffer().push({
          ms: performance.now() - started,
          ...site,
          defaultTimeoutMs,
          rejected,
          ...(intended === undefined ? {} : { intended }),
        });
    }
  };
  wrapper[MARK] = true;
  configure({ asyncWrapper: wrapper });
  return true;
}

const VI_MARK = Symbol.for("pdfxyz.viWaitRecorder");

/** vitest's own default for `vi.waitFor`. */
export const VI_WAIT_FOR_DEFAULT_MS = 1000;

type ViWaitFor = ((...args: unknown[]) => Promise<unknown>) & {
  [VI_MARK]?: true;
};

/** Wraps `vi.waitFor` once per realm; returns whether it installed. */
export function installViWaitRecorder(v: { waitFor: unknown }): boolean {
  const inner = v.waitFor as ViWaitFor;
  if (inner[VI_MARK]) return false;
  const wrapper: ViWaitFor = async (...args) => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 40;
    const stack = new Error().stack ?? "";
    Error.stackTraceLimit = limit;
    const site = waitCallSite(stack);
    const intended = intendedNow();
    const started = performance.now();
    let rejected = true;
    try {
      const out = await inner(...args);
      rejected = false;
      return out;
    } finally {
      if (site)
        buffer().push({
          ms: performance.now() - started,
          ...site,
          defaultTimeoutMs: VI_WAIT_FOR_DEFAULT_MS,
          rejected,
          via: "vi.waitFor",
          ...(intended === undefined ? {} : { intended }),
        });
    }
  };
  wrapper[VI_MARK] = true;
  v.waitFor = wrapper;
  return true;
}

/**
 * The records since the last drain, left in place for the report: a test
 * that checks its own wait's record (drop-sheets-live.test.tsx) reads them
 * here, and `afterEach` still drains them into the test's meta.
 */
export function peekWaitRecords(): readonly WaitRecord[] {
  return [...buffer()];
}

/** The records since the last drain (one test's worth, from `afterEach`). */
export function drainWaitRecords(): WaitRecord[] {
  return buffer().splice(0);
}
