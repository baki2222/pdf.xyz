// @vitest-environment node
/**
 * The hold at the end of a release (`scripts/deploy-hold.mjs`), on what the
 * site's operations page really says: each body below is the snapshot the
 * route builds, over a heartbeat written and read by the worker's own code.
 * That the workflow runs it is `ci-workflow.test.ts`'s.
 */
import { describe, expect, it } from "vitest";
import {
  buildHeartbeat,
  classifyLiveness,
  emptyCapabilities,
  parseHeartbeat,
  serializeHeartbeat,
  type HeartbeatCapabilities,
} from "@/lib/workers/heartbeat";
import { collectWebOperationsSnapshot } from "@/lib/workers/observability";
import {
  GONE_MINUTES,
  hold,
  LIMIT_MINUTES,
  PROOFS_MINUTES,
  STAGES,
  workerStage,
} from "../../scripts/deploy-hold.mjs";

const NEW = "0123456789ab";
const OLD = "ba9876543210";
const EVERYTHING = Object.fromEntries(
  Object.entries(emptyCapabilities()).map(([key, value]) => [
    key,
    typeof value === "boolean"
      ? true
      : key === "ocrLanguages"
        ? ["eng"]
        : ["es"],
  ]),
) as unknown as HeartbeatCapabilities;

type Beat = Partial<Parameters<typeof buildHeartbeat>[0]> | null;
/** `/api/worker/operations` after this heartbeat; null: none was seen. */
function operations(beat: Beat): unknown {
  const record =
    beat &&
    parseHeartbeat(
      serializeHeartbeat(
        buildHeartbeat({
          mode: "loop",
          capabilities: EVERYTHING,
          at: 0,
          ...beat,
        }),
      ),
    );
  return JSON.parse(
    JSON.stringify(
      collectWebOperationsSnapshot(
        {},
        {
          daemonLiveness: classifyLiveness(record, {
            now: 0,
            freshWindowMs: 45_000,
            source: "queue-broker",
          }),
        },
      ),
    ),
  );
}

const SAYS = {
  unread: null,
  old: operations({ fingerprint: OLD }),
  silent: operations(null),
  proving: operations({ fingerprint: NEW, pending: ["htmlZip"] }),
  done: operations({ fingerprint: NEW }),
  gap: operations({ fingerprint: NEW, failed: ["htmlZip"] }),
};

describe("where a release is, read off the site", () => {
  it.each([
    ["unread", "unread"],
    ["old", "pulling"],
    ["silent", "starting"],
    ["proving", "proving"],
    ["done", "done"],
    ["gap", "done"],
  ] as const)("%s: %s", (body, stage) => {
    expect(workerStage(SAYS[body], NEW).stage).toBe(stage);
  });

  it("an image too old to name its build is the old worker", () => {
    expect(workerStage(operations({}), NEW).stage).toBe("pulling");
  });

  it("a gap and a proof still running: the row says both, and it is proving", () => {
    const both = operations({
      fingerprint: NEW,
      failed: ["htmlZip"],
      pending: ["docxTables"],
    });
    expect(workerStage(both, NEW).stage).toBe("proving");
  });
});

/** A release told minute by minute: `[from this minute, what the site says]`. */
async function release(
  steps: readonly (readonly [number, unknown])[],
  webFrom = 0,
) {
  let ms = 0;
  const log: string[] = [];
  const minute = () => ms / 60_000;
  const status = await hold({
    web: "web-build",
    worker: NEW,
    ask: {
      webServes: async () => minute() >= webFrom,
      operations: async () =>
        steps.filter(([from]) => from <= minute()).at(-1)![1],
    },
    now: () => ms,
    sleep: async (wait: number) => {
      ms += wait;
    },
    log: (line: string) => log.push(line),
  });
  return { status, minute: minute(), log: log.join("\n") };
}

describe("the hold", () => {
  it("outlasts a 12-minute pull and a slow start, and says which it waits for", async () => {
    const done = await release([
      [0, SAYS.old],
      [12, SAYS.silent],
      [14, SAYS.proving],
      [18, SAYS.done],
    ]);
    expect(done.status).toBe(0);
    expect(done.minute).toBeGreaterThanOrEqual(18);
    const order = (["pulling", "starting", "proving", "done"] as const).map(
      (stage) => done.log.indexOf(STAGES[stage]),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(done.log).not.toContain("::");
  });

  it.each([
    ["old", STAGES.pulling],
    ["silent", STAGES.starting],
  ] as const)(
    "fails when the new worker never answers: %s",
    async (body, said) => {
      const lost = await release([[0, SAYS[body]]]);
      expect(lost.status).toBe(1);
      expect(lost.minute).toBeGreaterThanOrEqual(LIMIT_MINUTES);
      expect(lost.log).toContain("::error::");
      expect(lost.log.split("::error::")[1]).toContain(said);
    },
  );

  it("fails when the web build is never served, whatever the worker says", async () => {
    const lost = await release([[0, SAYS.done]], Infinity);
    expect(lost.status).toBe(1);
    expect(lost.log).toContain("the web build is not served");
  });

  it("a proof that is late or says no is a warning, not a failed release", async () => {
    const late = await release([[0, SAYS.proving]]);
    expect(late.status).toBe(0);
    expect(late.minute).toBeGreaterThan(PROOFS_MINUTES);
    expect(late.minute).toBeLessThan(LIMIT_MINUTES);
    expect(late.log).toContain("::warning::");

    const gap = await release([[0, SAYS.gap]]);
    expect(gap.status).toBe(0);
    expect(gap.log).toContain("::warning::the new worker is live.");
  });

  // Until the same day's second look, this kept the page unreadable to the end
  // and expected 0: one early answer passed a release nobody could see.
  it("a page that cannot be read for a moment does not take an answer back", async () => {
    const blip = await release([
      [0, SAYS.proving],
      [1, SAYS.unread],
      [PROOFS_MINUTES - 1, SAYS.proving],
    ]);
    expect(blip.status).toBe(0);
    expect(blip.minute).toBeLessThan(PROOFS_MINUTES + 1);

    const dark = await release([
      [0, SAYS.proving],
      [1, SAYS.unread],
    ]);
    expect(dark.status).toBe(1);
    expect(dark.log.split("::error::")[1]).toContain(STAGES.unread);
  });

  // It answers before its proofs now, so it can answer and then die of one.
  it.each([
    ["dies", SAYS.silent, STAGES.starting],
    ["is replaced by the old one", SAYS.old, STAGES.pulling],
  ])("fails when the new worker answers once and %s", async (_, then, said) => {
    const lost = await release([
      [0, SAYS.old],
      [5, SAYS.proving],
      [6, then],
    ]);
    expect(lost.status).toBe(1);
    expect(lost.log).not.toContain("both tiers are live");
    expect(lost.log.split("::error::")[1]).toContain(said);
  });

  it("fails when the new worker starts again and again", async () => {
    const loop = Array.from({ length: 60 }, (_, minute) =>
      minute % 3 === 0 ? SAYS.proving : SAYS.silent,
    ).map((says, minute) => [minute, says] as const);
    const lost = await release(loop);
    expect(lost.status).toBe(1);
    expect(lost.minute).toBeLessThan(LIMIT_MINUTES + 3);
  });

  // A beat counts as fresh for 45 s, so a quick restart leaves no "no worker".
  it("fails when it starts again so quickly that it never goes quiet", async () => {
    const all = ["htmlZip", "docxTables", "isolatedReading"] as const;
    const loop = Array.from({ length: 60 }, (_, minute) => {
      const pending = all.slice(minute % 3);
      return [minute, operations({ fingerprint: NEW, pending })] as const;
    });
    expect(loop.map(([, says]) => workerStage(says, NEW).open)).toEqual(
      loop.map((_, minute) => 3 - (minute % 3)),
    );
    const lost = await release(loop);
    expect(lost.status).toBe(1);
    expect(lost.minute).toBeLessThan(LIMIT_MINUTES + 3.5);
    expect(lost.log).not.toContain("both tiers are live");
    expect(lost.log.split("::error::")[1]).toContain("does not stay up");
  });

  it("one restart costs the release its first answer, and nothing more", async () => {
    const once = await release([
      [0, SAYS.old],
      [5, SAYS.proving],
      [6, operations({ fingerprint: NEW, pending: ["htmlZip", "docxTables"] })],
      [7, SAYS.proving],
      [9, SAYS.done],
    ]);
    expect(once.status).toBe(0);
    expect(once.log).toContain("it has started again");
    expect(once.log).not.toContain("::");
  });

  // The web tier gives a silent queue 3 s, then says that it heard no worker.
  it("one answer without a worker, late in a release, does not fail it", async () => {
    for (const [proving, blip, done] of [
      [LIMIT_MINUTES - 5, LIMIT_MINUTES + 1, LIMIT_MINUTES + 4],
      // Just when its time to prove has run out as well.
      [LIMIT_MINUTES - PROOFS_MINUTES, LIMIT_MINUTES + 0.1, 60],
    ] as const) {
      const fine = await release([
        [0, SAYS.old],
        [proving, SAYS.proving],
        [blip, SAYS.silent],
        [blip + GONE_MINUTES / 2, SAYS.proving],
        [done, SAYS.done],
      ]);
      expect(fine.status, fine.log).toBe(0);
    }
    // Two of them are two, not one long silence.
    const twice = await release([
      [0, SAYS.old],
      [LIMIT_MINUTES - 5, SAYS.proving],
      [LIMIT_MINUTES - 4, SAYS.silent],
      [LIMIT_MINUTES - 3.8, SAYS.proving],
      [LIMIT_MINUTES + 1, SAYS.silent],
      [LIMIT_MINUTES + 1.2, SAYS.proving],
      [LIMIT_MINUTES + 4, SAYS.done],
    ]);
    expect(twice.status, twice.log).toBe(0);
    const left = await release([
      [0, SAYS.old],
      [LIMIT_MINUTES - 5, SAYS.proving],
      [LIMIT_MINUTES + 1, SAYS.silent],
    ]);
    expect(left.status).toBe(1);
    expect(left.minute).toBeLessThan(LIMIT_MINUTES + 3);
  });

  it("a worker that came late still gets its time to prove", async () => {
    const slow = await release([
      [0, SAYS.old],
      [LIMIT_MINUTES - 1, SAYS.proving],
      [LIMIT_MINUTES + 8, SAYS.done],
    ]);
    expect(slow.status).toBe(0);
    expect(slow.log).not.toContain("::");
  });
});
