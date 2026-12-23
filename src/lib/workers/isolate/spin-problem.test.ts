// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  PROBE_MAX_STALL_MS,
  PROBE_STALL_TRIES,
  spinProblem,
} from "./capability";
import { stopIsolation } from "./runner";

/** A cold child on a busy machine; each case is bounded by its own limits. */
const SLOW = 60_000;

let base: string;
beforeAll(() => {
  base = mkdtempSync(path.join(tmpdir(), "isolate-spin-"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));
afterEach(() => stopIsolation());

/*
 * The start-up proof asks the same of the running image, beside jobs since
 * 2026-12-23: an Excel job's page setup held this thread for 943 ms, and one
 * that fell inside the proof made it say no until the next restart.
 */
describe("the start-up proof's own question", () => {
  /** Hold this thread, as a job would, in the first `times` of its tries. */
  async function beside(times: number) {
    const env = { ...process.env, PDFXYZ_PDF_TEXT_TMPDIR: base };
    let tries = 0;
    const held = new Int32Array(new SharedArrayBuffer(4));
    const real = globalThis.setInterval;
    // Each try starts one timer of its own, and is held once while it runs.
    const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(((
      tick: () => void,
      ms: number,
    ) => {
      if (ms === 20 && ++tries <= times)
        setTimeout(
          () => Atomics.wait(held, 0, 0, PROBE_MAX_STALL_MS + 200),
          100,
        );
      return real(tick, ms);
    }) as typeof setInterval);
    try {
      return { problem: await spinProblem(env), tries };
    } finally {
      spy.mockRestore();
    }
  }

  it(
    "a job that held this thread once is not the child's doing",
    async () => {
      expect(await beside(0)).toEqual({ problem: null, tries: 1 });
      expect(await beside(1)).toEqual({ problem: null, tries: 2 });
    },
    SLOW,
  );

  it(
    "a thread that is held every time still fails it",
    async () => {
      expect(await beside(Infinity)).toEqual({
        problem: "this process stalled with it",
        tries: PROBE_STALL_TRIES,
      });
    },
    SLOW,
  );
});
