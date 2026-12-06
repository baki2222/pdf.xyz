// @vitest-environment node
/**
 * The time-bound helper, its core and the reporter's new blocks, unit by
 * unit. The composed chain (helper → meta → reporter → stdout) is checked
 * through a real child vitest in `time-bound-chain.test.ts`.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  brokenPipeLines,
  callTimeoutAt,
  headroomLines,
  hookBudgets,
  hookReport,
  parseTimeBoundLines,
  shareOf,
  timeBoundLine,
  timeBoundReport,
  waitReport,
  type TimeBound,
  type WaitRecord,
} from "./time-bound-core";
import {
  expectAtLeast,
  expectFasterThan,
  expectRatioBelow,
  measureTime,
} from "./time-bound";
import { TimeoutHeadroomReporter, headroomReport } from "./timeout-headroom";
import {
  drainWaitRecords,
  installWaitRecorder,
  intendTimeout,
  waitCallSite,
} from "./wait-recorder";

const bound = (over: Partial<TimeBound>): TimeBound => ({
  id: "x",
  kind: "ceiling",
  measured: 400,
  bound: 1000,
  mode: "assert",
  file: "/r/src/a.ts",
  test: "t",
  line: 3,
  ...over,
});

describe("the core", () => {
  it("a share is measured/bound, (a/b)/bound, or bound/measured", () => {
    expect(shareOf(bound({}))).toBeCloseTo(0.4);
    expect(
      shareOf(bound({ kind: "ratio", measured: 300, control: 200, bound: 2 })),
    ).toBeCloseTo(0.75);
    expect(
      shareOf(bound({ kind: "floor", measured: 400, bound: 100 })),
    ).toBeCloseTo(0.25);
  });

  it("the line keeps the grep convention and carries the whole record back out of a log", () => {
    const rec = bound({ id: "decode", instance: "nup", detail: "2 attempts" });
    const line = timeBoundLine(rec);
    expect(line).toMatch(
      /^\[time-bound\] decode nup: 400 ms of 1000 ms \(40%\) — 2 attempts json=\{/,
    );
    const log = `2026-11-21T10:00:00.000Z stdout | x\n2026-11-21T10:00:00.001Z ${line}\n[time-bound] an old line without a record\n`;
    expect(parseTimeBoundLines(log)).toEqual([rec]);
    expect(
      timeBoundLine(
        bound({ kind: "ratio", measured: 612, control: 400, bound: 2.2 }),
      ),
    ).toContain("1.53x of 2.2x (612 / 400) (70%)");
    expect(timeBoundLine(bound({ mode: "measure", witness: "n" }))).toContain(
      "(40%) [measure]",
    );
  });

  it("reads a call site's own timeout: literal, same-file const, unresolved, default", () => {
    const src = [
      `const SETTLE_MS = 4_000;`,
      `await screen.findByText("a");`,
      `await screen.findByText("b", {}, { timeout: 2_500 });`,
      `await waitFor(() => go(), { timeout: SETTLE_MS });`,
      `await waitFor(() => go(), { timeout: base + 1000 });`,
      `await expect`,
      `  .poll(() => n(), { timeout: 7000 })`,
      `  .toBe(1);`,
      `await expect(x).toBeVisible({ timeout });`,
    ].join("\n");
    expect(callTimeoutAt(src, 2)).toEqual({ kind: "default" });
    expect(callTimeoutAt(src, 3)).toEqual({ kind: "explicit", ms: 2500 });
    expect(callTimeoutAt(src, 4)).toEqual({ kind: "explicit", ms: 4000 });
    // The whole expression now (the textual scan stopped at `base`).
    expect(callTimeoutAt(src, 5)).toEqual({
      kind: "unresolved",
      text: "timeout: base + 1000",
    });
    // Playwright places the step at the matcher, two lines below the timeout.
    expect(callTimeoutAt(src, 8, 3, { backToExpect: true })).toEqual({
      kind: "explicit",
      ms: 7000,
    });
    expect(callTimeoutAt(src, 9).kind).toBe("unresolved");
  });

  it("never reads a matcher's positional number as its timeout (CI e2e, run 44917160721)", () => {
    // `toBeCloseTo(100, 0)`: the 0 is the precision. The e2e expect block
    // printed "inf% … Expect "toBeCloseTo" took 1 ms of 0 ms (its own
    // timeout)" for editor-wysiwyg.spec.ts:154. A matcher takes its
    // timeout only in an options object.
    const src = [
      `const DIGITS = 2;`,
      `expect(drawn.x).toBeCloseTo(100, 0);`,
      `expect(drawn.y).toBeCloseTo(1, DIGITS);`,
      `await expect(row).toHaveText("a", { timeout: 4_000 });`,
      `await vi.waitFor(() => go(), 2_000);`,
    ].join("\n");
    expect(callTimeoutAt(src, 2, 1, { backToExpect: true })).toEqual({
      kind: "default",
    });
    expect(callTimeoutAt(src, 3, 1, { backToExpect: true })).toEqual({
      kind: "default",
    });
    // Positive controls: an options object on a matcher, and vi.waitFor's
    // bare number, are still read.
    expect(callTimeoutAt(src, 4, 7, { backToExpect: true })).toEqual({
      kind: "explicit",
      ms: 4000,
    });
    expect(callTimeoutAt(src, 5, 7)).toEqual({ kind: "explicit", ms: 2000 });
  });

  it("takes the INNERMOST call at the position, never the test that encloses it (C2)", () => {
    // Every other control here is a one-line source with no enclosing
    // test, so picking the OUTERMOST call stayed green (verifier,
    // 2026-11-21: `if (contains && !inner)` held this wait to its test's
    // 30000 ms timeout).
    const src = [
      `it("x", async () => {`,
      `  await waitFor(() => go());`,
      `  await screen.findByText("y", {}, { timeout: 2_500 });`,
      `}, 30000);`,
    ].join("\n");
    expect(callTimeoutAt(src, 2, 9)).toEqual({ kind: "default" });
    expect(callTimeoutAt(src, 3, 9)).toEqual({ kind: "explicit", ms: 2500 });
    // Positive control: the enclosing test's own timeout IS read when the
    // position is the test call itself.
    expect(callTimeoutAt(src, 1, 1)).toEqual({ kind: "explicit", ms: 30000 });
  });

  it("reads the timeout from the call's own options argument, by the AST, not the first `timeout:` in the text", () => {
    // Each of these borrowed a wrong timeout from the textual scan on
    // f8d48720: a `timeout:` inside the callback, and an apostrophe in a
    // regex literal read as an unclosed string, so the scan ran on to the
    // next call's timeout (html-source-area.test.tsx:143 took line 177's).
    const src = [
      `await waitFor(() => { spy({ timeout: 30000 }); check(); });`,
      `await waitFor(() => expect(screen.getByText(/can't open/)).toBeTruthy());`,
      `await screen.findByText("later", {}, { timeout: 8000 });`,
      `await waitFor(cb, opts);`,
      `const OPTS = { timeout: 2_000 };`,
      `await waitFor(cb, OPTS);`,
      `await screen.findByText(/isn't a file/);`,
    ].join("\n");
    expect(callTimeoutAt(src, 1, 7)).toEqual({ kind: "default" });
    expect(callTimeoutAt(src, 2, 7)).toEqual({ kind: "default" });
    expect(callTimeoutAt(src, 3, 14)).toEqual({ kind: "explicit", ms: 8000 });
    expect(callTimeoutAt(src, 4, 7)).toEqual({
      kind: "unresolved",
      text: "options: opts",
    });
    expect(callTimeoutAt(src, 6, 7)).toEqual({ kind: "explicit", ms: 2000 });
    expect(callTimeoutAt(src, 7, 14)).toEqual({ kind: "default" });
  });

  it("a wait that rejects before its timeout is labelled as rejected, not timed out", () => {
    const lines = waitReport(
      [
        {
          ms: 12,
          file: "/r/a.ts",
          line: 1,
          column: 7,
          defaultTimeoutMs: 1000,
          rejected: true,
        },
        {
          ms: 1004,
          file: "/r/a.ts",
          line: 1,
          column: 7,
          defaultTimeoutMs: 1000,
          rejected: true,
        },
      ],
      {
        github: false,
        root: "/r",
        source: () => `await waitForElementToBeRemoved(() => el());\n`,
      },
    ).join("\n");
    expect(lines).toContain("1 timed out, 1 rejected before its timeout");
    expect(lines).toContain("12 ms of 1000 ms (default; REJECTED early)");
    expect(lines).toContain("1004 ms of 1000 ms (default; TIMED OUT)");
  });

  it("a wait MEANT to time out reads as intended, and one that was meant to but did not is named (F4)", () => {
    // drop-sheets-live.test.tsx lets a sheet's wait run out on purpose; on
    // CI it printed "; TIMED OUT" beside the real ones. The real-timeout
    // control is the test above ("1004 ms of 1000 ms (default; TIMED OUT)")
    // and time-bound-chain.test.ts's child-vitest wait.
    const wait = (over: Partial<WaitRecord>): WaitRecord => ({
      ms: 4_001,
      file: "/r/src/tests/h.ts",
      line: 1,
      column: 7,
      defaultTimeoutMs: 2000,
      rejected: true,
      ...over,
    });
    const lines = waitReport(
      [
        wait({ intended: "the self-test's sheet never gets an engine" }),
        // Meant to time out, but resolved: the self-test no longer tests
        // what it says, and the report must not call it fine.
        wait({ ms: 30, rejected: false, intended: "x never arrives" }),
        // Positive control in the same report: a real timeout.
        wait({ ms: 4_002 }),
      ],
      {
        github: false,
        root: "/r",
        source: () => `await waitFor(() => go(), { timeout: 4_000 });\n`,
      },
    ).join("\n");
    expect(lines).toContain(
      "1 timed out, 1 timed out as intended, 1 meant to time out and did not",
    );
    expect(lines).toContain(
      "4001 ms of 4000 ms (its own timeout; timed out as intended: the self-test's sheet never gets an engine)",
    );
    expect(lines).toContain(
      "30 ms of 4000 ms (its own timeout; MEANT TO TIME OUT, did not: x never arrives)",
    );
    expect(lines).toContain("4002 ms of 4000 ms (its own timeout; TIMED OUT)");
    expect(lines).toContain(
      "wait headroom: 1 wait timed out as its test intended (not counted as timed out):",
    );
  });

  it("an intended timeout is never annotated or listed as a wait near its timeout, on CI (F4, review finding 7)", () => {
    // At 100% of its timeout by design: the docblock in waitReport says it
    // is counted and labelled only. With github: true, as CI runs it, the
    // real timeout beside it is the positive control: it IS annotated and
    // listed, so an empty result cannot pass for a filter.
    const wait = (over: Partial<WaitRecord>): WaitRecord => ({
      ms: 4_001,
      file: "/r/src/tests/h.ts",
      line: 1,
      column: 7,
      defaultTimeoutMs: 2000,
      rejected: true,
      ...over,
    });
    const lines = waitReport(
      [
        wait({ line: 1, intended: "a planted wait that never succeeds" }),
        wait({ line: 2, ms: 4_002 }),
      ],
      {
        github: true,
        root: "/r",
        source: () =>
          [
            `await waitFor(() => go(), { timeout: 4_000 });`,
            `await waitFor(() => go(), { timeout: 4_000 });`,
          ].join("\n"),
      },
    );
    const warnings = lines.filter((l) => l.startsWith("::warning"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("line=2");
    expect(lines[0]).toContain("1 of 2 waits");
    // The worst-five list ranks near-timeout waits: the intended one is not
    // in it, the real one is.
    const worst = lines.slice(
      lines.indexOf("wait headroom, worst five whatever their share:") + 1,
    );
    expect(worst.join("\n")).toContain("src/tests/h.ts:2");
    expect(worst.join("\n")).not.toContain("src/tests/h.ts:1");
    // It is still reported, in its own block.
    expect(lines.join("\n")).toContain(
      "src/tests/h.ts:1: 4001 ms of 4000 ms (its own timeout; timed out as intended: a planted wait that never succeeds)",
    );
  });

  it("annotates only the worst three of a block; the rest are printed plainly (GitHub shows ten per step)", () => {
    const items = [0.9, 0.8, 0.7, 0.6, 0.55].map((share, i) => ({
      share,
      text: `t${i}`,
      file: "src/a.ts",
      line: i + 1,
    }));
    const lines = headroomLines(items, { github: true, title: "T" });
    expect(lines.filter((l) => l.startsWith("::warning"))).toHaveLength(3);
    expect(lines.filter((l) => !l.startsWith("::warning"))).toHaveLength(6);
    expect(lines.at(-1)).toBe(
      "        (2 more over the threshold are not annotated: GitHub shows at most 10 annotations per step)",
    );
  });

  it("the hook line holds a file's hooks to their own timeouts and never annotates", () => {
    const src = [
      `const LONG = 180_000;`,
      `beforeAll(async () => { await big(); }, 300_000);`,
      `afterAll(() => {}, LONG);`,
    ].join("\n");
    expect(hookBudgets(src, 10_000)).toEqual([300_000, 180_000]);
    expect(hookBudgets(`beforeAll(() => {});`, 10_000)).toEqual([10_000]);
    expect(hookBudgets(`it("x", () => {});`, 10_000)).toEqual([]);
    const lines = hookReport(
      [
        // wall-clock-bounds.test.ts on f8d48720: 318% of the GLOBAL 10 s,
        // with its own beforeAll at 300 s.
        {
          file: "/r/a-hooks.ts",
          moduleMs: 31_817,
          testsMs: 0,
          budgets: [300_000],
        },
        { file: "/r/b-hooks.ts", moduleMs: 8_000, testsMs: 0, budgets: [] },
      ],
      10_000,
      { github: true, root: "/r" },
    );
    expect(lines[0]).toMatch(/^hook headroom: 1 of 2 files/);
    expect(lines.join("\n")).not.toContain("::warning");
    expect(lines.join("\n")).not.toContain("a-hooks.ts:");
    expect(lines.join("\n")).toContain(
      "b-hooks.ts: 8000 ms in beforeAll/afterAll (module total less its tests; an upper bound on any one hook) against 10000 ms, the largest timeout of its hooks (none of its own; hookTimeout)",
    );
  });

  it("holds a file's hook total to the LARGEST of its hooks' timeouts, not the smallest (F3, CI 47544571719)", () => {
    // native.chromium.test.ts on main: a default-timeout afterAll (10 s)
    // beside `beforeAll(warmUp, 180_000)`. The 23191 ms the file spent in
    // hooks was held to the 10 s afterAll and printed as 232%, though the
    // browser launch it measures runs under the beforeAll's 180 s.
    const native = hookReport(
      [
        {
          file: "/r/native-chromium-hooks.ts",
          moduleMs: 23_191,
          testsMs: 0,
          budgets: [10_000, 180_000],
        },
      ],
      10_000,
      { github: false, root: "/r" },
    ).join("\n");
    expect(native).toMatch(/^hook headroom: 0 of 1 files/);
    expect(native).not.toContain("232%");
    // Positive controls: a hook that really runs close to its own budget
    // still reports, alone or beside a smaller one.
    const near = hookReport(
      [
        {
          file: "/r/one-hook.ts",
          moduleMs: 23_191,
          testsMs: 0,
          budgets: [10_000],
        },
        {
          file: "/r/two-hooks.ts",
          moduleMs: 150_000,
          testsMs: 0,
          budgets: [10_000, 180_000],
        },
      ],
      10_000,
      { github: false, root: "/r" },
    );
    expect(near[0]).toMatch(/^hook headroom: 2 of 2 files/);
    expect(near.join("\n")).toContain(
      "232%  one-hook.ts: 23191 ms in beforeAll/afterAll",
    );
    expect(near.join("\n")).toContain(
      "83%  two-hooks.ts: 150000 ms in beforeAll/afterAll (module total less its tests; an upper bound on any one hook) against 180000 ms, the largest timeout of its hooks (2 of its own: 10000, 180000 ms)",
    );
  });

  it("the hook figure's two known errors, as hookReport's docblock states them (review of 13abe2a9, findings 3 and 9)", () => {
    const report = (budgets: number[], moduleMs: number) =>
      hookReport(
        [{ file: "/r/hooks-case.ts", moduleMs, testsMs: 0, budgets }],
        10_000,
        { github: false, root: "/r" },
      ).join("\n");
    // OVER-REPORTS: two 180 s hooks of 150 s each, neither near its own
    // timeout, read as 167%. The figure is not "only over 100% if a hook
    // could have run out".
    expect(report([180_000, 180_000], 300_000)).toContain(
      "167%  hooks-case.ts: 300000 ms",
    );
    // MISSES: a 10 s hook that took 9.5 s beside an idle 180 s one reads 5%.
    expect(report([10_000, 180_000], 9_500)).toMatch(
      /^hook headroom: 0 of 1 files/,
    );
  });

  it("the time-bound block counts assert-mode bounds over half and lists measure-only ones apart", () => {
    const lines = timeBoundReport(
      [
        bound({ id: "near", measured: 800 }),
        bound({ id: "roomy", measured: 100 }),
        bound({ id: "proposed", measured: 700, mode: "measure", witness: "n" }),
      ],
      { github: true, root: "/r" },
    );
    expect(lines[0]).toBe(
      "time-bound headroom: 1 of 2 wall-clock bounds used more than 50% of their bound (worst: near 80%)",
    );
    expect(lines).toContain(
      "::warning file=src/a.ts,line=3,title=Time bound near its limit::src/a.ts > t > near: 800 ms of 1000 ms",
    );
    expect(lines.join("\n")).not.toMatch(/::warning[^\n]*proposed/);
    expect(lines).toContain(
      "time-bound measure-only: 1 bounds recorded, not asserted (worst vs proposed: proposed 70%)",
    );
  });

  it("mixed defaults: the headline names both, and an unreadable timeout is judged by its own default, in either order (#400 review)", () => {
    // Since Phase 0b, testing-library's default is 2000 and vi.waitFor's
    // 1000. The report took the FIRST record's default for both, so the
    // line and the "could not read" list changed with test order.
    const src = `await vi.waitFor(() => a(), opts);\nawait findByText("b", {}, opts);\n`;
    const vi = {
      ms: 800,
      file: "/r/a.ts",
      line: 1,
      column: 7,
      defaultTimeoutMs: 1000,
      rejected: false,
      via: "vi.waitFor" as const,
    };
    const library = {
      ms: 800,
      file: "/r/a.ts",
      line: 2,
      column: 7,
      defaultTimeoutMs: 2000,
      rejected: false,
    };
    const report = (waits: WaitRecord[]) =>
      waitReport(waits, { github: false, root: "/r", source: () => src });
    const viFirst = report([vi, library]);
    const libraryFirst = report([library, vi]);
    for (const lines of [viFirst, libraryFirst]) {
      expect(lines[0]).toBe(
        "wait headroom: 0 of 2 waits (testing-library and vi.waitFor) took more than 50% of their timeout (default asyncUtilTimeout 2000 ms, vi.waitFor 1000 ms; 0 timed out)",
      );
      // 800 of an unread timeout that is at least 1000: over half, listed.
      // 800 of one that is at least 2000: not.
      const listed = lines.filter((l) => l.startsWith("        a.ts:"));
      expect(listed).toEqual([
        "        a.ts:1: 800 ms of ? ms (options: opts)",
      ]);
    }
    // Health: with no vi.waitFor record the headline has no vi part, and
    // with no testing-library record it says so, rather than inventing one.
    expect(report([library])[0]).toContain(
      "(default asyncUtilTimeout 2000 ms; 0 timed out)",
    );
    expect(report([vi])[0]).toContain(
      "(no testing-library wait, vi.waitFor 1000 ms; 0 timed out)",
    );
  });

  it("the wait block holds each wait to its own timeout, and says when it cannot read one", () => {
    const src = `a();\nawait waitFor(() => b(), { timeout: 4000 });\nawait findByText("c");\nawait waitFor(() => d(), { timeout: later });\n`;
    const lines = waitReport(
      [
        {
          ms: 900,
          file: "/r/a.ts",
          line: 2,
          column: 7,
          defaultTimeoutMs: 1000,
          rejected: false,
        },
        {
          ms: 700,
          file: "/r/a.ts",
          line: 3,
          column: 7,
          defaultTimeoutMs: 1000,
          rejected: false,
        },
        {
          ms: 800,
          file: "/r/a.ts",
          line: 4,
          column: 7,
          defaultTimeoutMs: 1000,
          rejected: true,
        },
      ],
      { github: false, root: "/r", source: () => src },
    );
    expect(lines[0]).toBe(
      "wait headroom: 1 of 3 waits (testing-library and vi.waitFor) took more than 50% of their timeout (default asyncUtilTimeout 1000 ms; 0 timed out, 1 rejected under a timeout it could not read)",
    );
    expect(lines.join("\n")).toContain("a.ts:3: 700 ms of 1000 ms (default)");
    expect(lines.join("\n")).toContain(
      "a.ts:2: 900 ms of 4000 ms (its own timeout)",
    );
    expect(lines.join("\n")).toContain(
      "1 slow waits pass a timeout this report could not read from source",
    );
  });

  it("the pipe check compares lines printed with records received, and falls back on size", () => {
    expect(
      brokenPipeLines({
        printed: 3,
        recorded: 3,
        testsSeen: 9000,
        github: false,
      }),
    ).toEqual([]);
    expect(
      brokenPipeLines({
        printed: 3,
        recorded: 1,
        testsSeen: 10,
        github: false,
      })[0],
    ).toMatch(/3 \[time-bound\] lines were printed but only 1 records/);
    // On GitHub the plain message is printed TOO: the step summary keeps
    // only lines that are not workflow commands, and on f8d48720 the pipe
    // check printed nothing else, so it never reached the summary.
    expect(
      brokenPipeLines({
        printed: 0,
        recorded: 0,
        testsSeen: 6000,
        github: true,
      }),
    ).toEqual([
      "time-bound pipe broken: 6000 tests ran and no time-bound record reached the reporter",
      "::warning title=time-bound pipe::time-bound pipe broken: 6000 tests ran and no time-bound record reached the reporter",
    ]);
    expect(headroomReport(0, [], true)).toEqual([
      "timeout headroom: saw no test results, so it checked nothing",
      "::warning title=timeout headroom::the headroom reporter saw no test results, so it checked nothing",
    ]);
  });
});

/**
 * HISTORY: on f8d48720 these called the helpers through an object
 * (`helper.expectFasterThan`) so the guard's routed scan would not see
 * them, and the passing calls (`unit-floor` at 83%, `unit-measure`) reached
 * CI's real report on every run — a planted number describing a fixture.
 * The guard now refuses any use of a helper but a call it reads, and the
 * calls that RECORD moved to the child run (`time-bound-chain.fixture.ts`,
 * "chain: the helper returns the record it printed"), whose report is the
 * child's own. What stays here throws before anything is recorded; each
 * measured value is a literal, so it measures nothing and needs no
 * calibration.
 */
describe("the vitest helper", () => {
  it("refuses a broken measurement and a dead control before recording or comparing anything", () => {
    expect(() => expectFasterThan("unit-nan", Number.NaN, 1000)).toThrow(
      /not a finite time/,
    );
    expect(() => expectFasterThan("unit-neg", -1, 1000)).toThrow(
      /not a finite time/,
    );
    expect(() => expectRatioBelow("unit-dead", 5, 0, 2)).toThrow(
      /the control did no work/,
    );
  });

  it("measure mode needs a witness or a pending entry, and the witness cannot be named as a time", () => {
    expect(() => measureTime("unit-blind", 10, 1000)).toThrow(
      /needs a witness/,
    );
    expect(() =>
      expectFasterThan("unit-blind-2", 10, 1000, { mode: "measure" }),
    ).toThrow(/needs a witness/);
    expect(() =>
      measureTime("unit-ms-witness", 10, 1000, { witness: "ms" }),
    ).toThrow(/named as a time/);
    expect(() =>
      measureTime("unit-took-witness", 10, 1000, { witness: "tookMs" }),
    ).toThrow(/named as a time/);
  });

  describe("outside a test", () => {
    let error: unknown;
    beforeAll(() => {
      try {
        expectAtLeast("unit-hook", 1, 10);
      } catch (e) {
        error = e;
      }
    });
    it("throws 'call inside a test'", () => {
      expect(String(error)).toMatch(/call inside a test/);
    });
  });
});

describe("the wait recorder", () => {
  it("is installed once per realm by setup.ts", () => {
    expect(installWaitRecorder()).toBe(false);
  });

  it("stamps a wait STARTED inside intendTimeout as intended, and no other (F4)", async () => {
    drainWaitRecords();
    let meant: Promise<unknown> | undefined;
    const started = intendTimeout("a planted wait that never succeeds", () => {
      meant = vi.waitFor(
        () => {
          throw new Error("never");
        },
        { timeout: 50, interval: 10 },
      );
      return "started";
    });
    // The start's own value comes back, and the scope closes with it.
    expect(started).toBe("started");
    await expect(meant).rejects.toThrow("never");
    // Positive control: a wait started after the scope is an ordinary one.
    await vi.waitFor(() => true, { timeout: 50 });
    const records = drainWaitRecords();
    expect(records.map((r) => [r.rejected, r.intended])).toEqual([
      [true, "a planted wait that never succeeds"],
      [false, undefined],
    ]);
  });

  it("takes the call site from the first test or support frame", () => {
    const stack = [
      "Error",
      "    at wrapper (E:/r/src/tests/wait-recorder.ts:60:19)",
      "    at waitForWrapper (E:/r/node_modules/@testing-library/dom/dist/wait-for.js:166:10)",
      "    at E:/r/src/tests/a-helper.ts:41:20",
    ].join("\n");
    expect(waitCallSite(stack)).toEqual({
      file: "E:/r/src/tests/a-helper.ts",
      line: 41,
      column: 20,
    });
    expect(
      waitCallSite("Error\n    at x (E:/r/node_modules/y.js:1:1)"),
    ).toBeNull();
  });

  it("reads a POSIX frame without parentheses as the path, never with its `at ` (CI, run 44917160721)", () => {
    // On Linux an anonymous frame is `at /home/...:105:9`: with no drive
    // letter the old pattern took "at /home/..." as the file, the source
    // was never found, and every wait was held to the default — a 300 ms
    // wait that timed out read as "rejected early" at 10% (seen only on
    // GitHub; Windows frames start with a drive letter).
    const frames = [
      "    at /home/runner/work/r/r/src/tests/a.fixture.ts:105:9",
      "    at async /home/runner/work/r/r/src/tests/a.fixture.ts:105:9",
      "    at fn (/home/runner/work/r/r/src/tests/a.fixture.ts:105:9)",
      "    at async fn (file:///home/runner/work/r/r/src/tests/a.fixture.ts:105:9)",
    ];
    for (const f of frames)
      expect(waitCallSite(`Error\n${f}`), f).toEqual({
        file: "/home/runner/work/r/r/src/tests/a.fixture.ts",
        line: 105,
        column: 9,
      });
    // A Windows path with a space, parenthesised and bare.
    for (const f of [
      "    at fn (C:/My Repo/src/tests/b-helper.ts:7:3)",
      "    at C:/My Repo/src/tests/b-helper.ts:7:3",
    ])
      expect(waitCallSite(`Error\n${f}`), f).toEqual({
        file: "C:/My Repo/src/tests/b-helper.ts",
        line: 7,
        column: 3,
      });
  });
});

describe("the reporter collects meta from passed AND failed tests", () => {
  it("lists a failing test's bound and its waits", () => {
    const r = new TimeoutHeadroomReporter({
      root: "/r",
      github: false,
      stepSummary: "",
    });
    const testCase = (state: string, meta: object) => ({
      name: state,
      options: { timeout: 5000 },
      module: { moduleId: "/r/src/a.ts" },
      diagnostic: () => ({ duration: 100 }),
      result: () => ({ state }),
      meta: () => meta,
    });
    r.onTestCaseResult(
      testCase("failed", {
        timeBounds: [bound({ id: "red", measured: 1200 })],
      }),
    );
    r.onTestCaseResult(
      testCase("passed", {
        timeBounds: [bound({ id: "green", measured: 100 })],
      }),
    );
    r.onTestCaseResult(
      testCase("skipped", { timeBounds: [bound({ id: "never" })] }),
    );
    const lines = r.report();
    expect(lines).toContain(
      "time-bound headroom: 1 of 2 wall-clock bounds used more than 50% of their bound (worst: red 120%)",
    );
    expect(lines.join("\n")).not.toContain("never");
    expect(lines.some((l) => l.startsWith("time-bound pending:"))).toBe(true);
    expect(lines.some((l) => l.startsWith("hook headroom:"))).toBe(true);
  });
});
