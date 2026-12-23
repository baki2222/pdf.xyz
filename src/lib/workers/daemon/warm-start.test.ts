// @vitest-environment node
/**
 * The proofs that run beside the jobs (`./warm-start`), read where a consumer
 * reads them: the record on the broker, through the web tier's own reader, and
 * the cache the container's health check reads.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHeartbeatReader,
  emptyCapabilities,
  heartbeatKey,
  type CapabilityKey,
} from "@/lib/workers/heartbeat";
import {
  provenTranslatePdfLanguages,
  resetTranslatePdfLanguagesForTests,
} from "@/lib/workers/translate/pdf-languages";
import { createFakeRedis } from "../queue/redis-fake";
import { buildDaemonHeartbeat } from "./heartbeat-publisher";
import {
  PROVED_CAPABILITIES,
  readProofCache,
  type ProvedKey,
  type Provers,
} from "./proved-capabilities";
import {
  LONG_PROOF_LIMIT_MS,
  PROOF_LIMIT_MS,
  PROOF_YIELD_TOTAL_MS,
  type WarmStartEvent,
} from "./warm-start";

const KEYS = Object.keys(PROVED_CAPABILITIES) as ProvedKey[];
const KEY = { fingerprint: "0123456789ab", run: "boot-1:4242" };
const LANGS = ["en", "bn"];
const LIMIT_MS = 60_000;
const YIELD_MS = 20_000;
const ENV = {
  PDFXYZ_WORKER_HEARTBEAT: "on",
  PDFXYZ_QUEUE_PROVIDER: "redis",
  PDFXYZ_REDIS_REST_URL: "https://broker.example",
  PDFXYZ_REDIS_REST_TOKEN: "test-token-0000",
};

let dir: string;
beforeEach(() => {
  vi.useFakeTimers();
  dir = mkdtempSync(path.join(os.tmpdir(), "pdfxyz-warm-"));
});
afterEach(() => {
  vi.useRealTimers();
  resetTranslatePdfLanguagesForTests();
  rmSync(dir, { recursive: true, force: true });
});

/** Proofs this test answers by hand, and the daemon's heartbeat over them. */
async function start(
  limits: { limitMs?: number; yieldMs?: number } = {
    limitMs: LIMIT_MS,
    yieldMs: YIELD_MS,
  },
) {
  const open = new Map<
    ProvedKey,
    { yes: () => void; no: () => void; fail: () => void }
  >();
  const table = Object.fromEntries(
    KEYS.map((key) => [
      key,
      {
        parse: PROVED_CAPABILITIES[key].parse,
        prove: () =>
          new Promise((resolve, reject) => {
            const list = key === "translatePdfLanguages";
            open.set(key, {
              yes: () => resolve(list ? LANGS : true),
              no: () => resolve(list ? [] : false),
              fail: () => reject(new Error("private detail")),
            });
          }),
      },
    ]),
  ) as unknown as Provers;
  const redis = createFakeRedis();
  const log: WarmStartEvent[] = [];
  const built = await buildDaemonHeartbeat({
    mode: "loop",
    heartbeatMode: "loop",
    env: ENV,
    runtime: { ...emptyCapabilities(), ocr: true, ocrLanguages: ["eng"] },
    fingerprint: KEY.fingerprint,
    run: KEY.run,
    dir,
    provers: table,
    deps: { client: redis },
    beside: { log: (e) => log.push(e), ...limits },
  });
  const warm = built.warm!;
  /** One beat, and what the broker and the web tier hold after it. */
  const beat = async () => {
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await built.publisher.beat()).toEqual({
      published: true,
      reason: "published",
    });
    const raw = await redis.command(["GET", heartbeatKey("pdfxyz")]);
    const read = await createHeartbeatReader(ENV, { client: redis }).read();
    return {
      wire: JSON.parse(String(raw.ok && raw.value)) as {
        capabilities: Record<string, unknown>;
        pending?: string[];
        failed?: string[];
      },
      read,
    };
  };
  const settle = () => vi.advanceTimersByTimeAsync(0);
  const answer = async (key: ProvedKey, how: "yes" | "no" | "fail" = "yes") => {
    await settle();
    open.get(key)![how]();
    await settle();
  };
  return { warm, beat, answer, log, open, settle, built };
}

describe("what is published while the proofs run", () => {
  it("names every proof still to run, and answers none of them", async () => {
    const { beat } = await start();
    const { wire, read } = await beat();
    expect([...(wire.pending ?? [])].sort()).toEqual([...KEYS].sort());
    for (const key of KEYS) expect(wire.capabilities).not.toHaveProperty(key);
    // What needs no proof is there from the first beat.
    expect(wire.capabilities).toMatchObject({
      ocr: true,
      ocrLanguages: ["eng"],
    });
    expect([...(read.pending ?? [])].sort()).toEqual([...KEYS].sort());
    expect(read.capabilities?.htmlZip).toBe(false);
  });

  it("says each answer in the next beat, yes and no alike", async () => {
    const { warm, beat, answer } = await start();
    void warm.run();
    await answer(KEYS[0]!, "yes");
    await answer(KEYS[1]!, "no");
    const { wire, read } = await beat();
    expect(wire.capabilities[KEYS[0]!]).toEqual(
      KEYS[0] === "translatePdfLanguages" ? LANGS : true,
    );
    expect(wire.capabilities[KEYS[1]!]).toEqual(
      KEYS[1] === "translatePdfLanguages" ? [] : false,
    );
    expect(wire.pending).toHaveLength(KEYS.length - 2);
    expect(read.pending).not.toContain(KEYS[1]);
  });

  it("with the last answer, is the record as it was before there was a window", async () => {
    const { warm, beat, answer, log } = await start();
    const done = warm.run();
    for (const key of KEYS) await answer(key);
    await done;
    const { wire, read } = await beat();
    expect(wire).not.toHaveProperty("pending");
    expect(wire).not.toHaveProperty("failed");
    expect(Object.keys(wire.capabilities).sort()).toEqual(
      Object.keys(emptyCapabilities()).sort(),
    );
    expect(read.capabilities?.translatePdfLanguages).toEqual(LANGS);
    expect(log.at(-1)).toMatchObject({
      event: "heartbeat_proofs",
      source: "proved",
      cacheWritten: true,
      failed: [],
    });
  });
});

describe("the health check's cache", () => {
  it("is not there until every proof has answered, so a probe stays silent", async () => {
    const { warm, answer } = await start();
    void warm.run();
    for (const key of KEYS.slice(0, -1)) await answer(key);
    expect(readProofCache(dir, KEY)).toBeNull();
    await answer(KEYS.at(-1)!);
    expect(readProofCache(dir, KEY)).toMatchObject({
      translatePdfLanguages: LANGS,
    });
  });
});

describe("one bad proof costs its own key", () => {
  it.each([
    ["throws", "threw"],
    ["never answers", "timed_out"],
  ] as const)(
    "one that %s is named, and the rest run",
    async (how, outcome) => {
      const { warm, beat, answer, log } = await start();
      const done = warm.run();
      await answer(KEYS[0]!);
      if (how === "throws") await answer(KEYS[1]!, "fail");
      else await vi.advanceTimersByTimeAsync(LIMIT_MS);
      for (const key of KEYS.slice(2)) await answer(key);
      await done;
      const { wire, read } = await beat();
      expect(wire.failed).toEqual([KEYS[1]]);
      expect(wire.capabilities).not.toHaveProperty(KEYS[1]!);
      expect(wire).not.toHaveProperty("pending");
      expect(read.failed).toEqual([KEYS[1]]);
      expect(log).toContainEqual(
        expect.objectContaining({ event: "proof", key: KEYS[1], outcome }),
      );
      expect(log.at(-1)).toMatchObject({
        failed: [KEYS[1]],
        cacheWritten: false,
      });
      expect(JSON.stringify(log)).not.toContain("private detail");
      // The probe has no answer for that key either.
      expect(readProofCache(dir, KEY)).toBeNull();
    },
  );

  it("an answer that comes after all is taken", async () => {
    const { warm, beat, answer } = await start();
    const done = warm.run();
    await answer(KEYS[0]!);
    await vi.advanceTimersByTimeAsync(LIMIT_MS);
    for (const key of KEYS.slice(2)) await answer(key);
    await done;
    await answer(KEYS[1]!);
    expect((await beat()).wire).not.toHaveProperty("failed");
    expect(readProofCache(dir, KEY)).not.toBeNull();
  });
});

describe("how long a proof may take", () => {
  /** The longest a healthy image took, beside steady jobs (2026-12-23). */
  const SEEN_MS = 336_317;

  it("the 21 prints get several times what they have needed; others less", async () => {
    expect(LONG_PROOF_LIMIT_MS).toBeGreaterThanOrEqual(3 * SEEN_MS);
    const { warm, answer, open } = await start({});
    void warm.run();
    for (const key of KEYS) {
      if (key === "translatePdfLanguages") break;
      await answer(key);
    }
    await vi.advanceTimersByTimeAsync(3 * SEEN_MS);
    expect(warm.now().failed).toEqual([]);
    expect(warm.now().pending).toContain("translatePdfLanguages");
    await answer("translatePdfLanguages");
    // One that hangs does not keep the next one waiting as long.
    expect(open.has("translatePageMap")).toBe(true);
    await vi.advanceTimersByTimeAsync(PROOF_LIMIT_MS);
    expect(warm.now().failed).toEqual(["translatePageMap"]);
  });
});

describe("a no from a proof that shared the processors with a job", () => {
  it("is asked once more after the rest, and is pending until then", async () => {
    const { warm, beat, answer, log } = await start();
    const done = warm.run();
    await answer(KEYS[0]!);
    // The job was over before the proof was: it still ran beside it.
    warm.jobStarted();
    warm.jobEnded();
    await answer(KEYS[1]!, "no");
    expect((await beat()).wire.pending).toContain(KEYS[1]);
    for (const key of KEYS.slice(2)) await answer(key);
    expect(readProofCache(dir, KEY)).toBeNull();
    await answer(KEYS[1]!);
    await done;
    const { wire } = await beat();
    expect(wire).not.toHaveProperty("pending");
    expect(wire.capabilities[KEYS[1]!]).toBe(true);
    expect(
      log.flatMap((e) =>
        e.event === "proof" && e.key === KEYS[1] ? [e.outcome] : [],
      ),
    ).toEqual(["again", "yes"]);
    expect(readProofCache(dir, KEY)).not.toBeNull();
  });

  it("said twice, or with no job beside it, it stands", async () => {
    const { warm, answer, log } = await start();
    const done = warm.run();
    await answer(KEYS[0]!, "no");
    warm.jobStarted();
    warm.jobEnded();
    await answer(KEYS[1]!, "no");
    await vi.advanceTimersByTimeAsync(2_000);
    for (const key of KEYS.slice(2)) await answer(key);
    warm.jobStarted();
    warm.jobEnded();
    await answer(KEYS[1]!, "no");
    await done;
    expect(
      log.flatMap((e) =>
        e.event === "proof" && e.outcome !== "yes" ? [e.outcome] : [],
      ),
    ).toEqual(["no", "again", "no"]);
    expect(warm.now().proved).toMatchObject({
      [KEYS[0]!]: false,
      [KEYS[1]!]: false,
    });
  });
});

describe("a job comes first", () => {
  it("no proof starts while one runs, nor before the queue is asked again", async () => {
    const { warm, open, settle } = await start();
    warm.jobStarted();
    void warm.run();
    await vi.advanceTimersByTimeAsync(YIELD_MS - 5_000);
    expect(open.size).toBe(0);
    warm.jobEnded();
    await settle();
    expect(open.size).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect([...open.keys()]).toEqual([KEYS[0]]);
  });

  it("a queue that is never empty does not leave the worker unproved", async () => {
    const { warm, open } = await start();
    warm.jobStarted();
    void warm.run();
    await vi.advanceTimersByTimeAsync(YIELD_MS + 1_000);
    expect([...open.keys()]).toEqual([KEYS[0]]);
  });

  it("and all of the proofs together give way for two minutes, not each for its own", async () => {
    // One job that never ends. Each of the 38 waited 30 s for it: 19 minutes.
    const { warm, open, log } = await start({});
    warm.jobStarted();
    /** Of the fake clock. */
    let passed = 0;
    void warm.run();
    for (let turn = 0; turn < KEYS.length * 400 && log.length < 1_000; turn++) {
      await vi.advanceTimersByTimeAsync(100);
      passed += 100;
      for (const proof of open.values()) proof.yes();
      if (log.at(-1)?.event === "heartbeat_proofs") break;
    }
    expect(log.at(-1)).toMatchObject({ event: "heartbeat_proofs", failed: [] });
    expect(PROOF_YIELD_TOTAL_MS).toBe(120_000);
    const own = KEYS.length * 200;
    expect(passed).toBeLessThan(PROOF_YIELD_TOTAL_MS + own);
    // Control: it did give way first.
    expect(passed).toBeGreaterThanOrEqual(PROOF_YIELD_TOTAL_MS);
  });
});

describe("a translation in the first seconds", () => {
  it("starts the proof its PDF waits for, though proofs wait for the job", async () => {
    const { warm, open, settle } = await start();
    warm.jobStarted();
    void warm.run();
    void provenTranslatePdfLanguages();
    await settle();
    expect([...open.keys()]).toEqual(["translatePdfLanguages"]);
  });
});

describe("a stop", () => {
  it("while the last job finishes, starts no proof that was waiting for it", async () => {
    const { warm, open } = await start();
    warm.jobStarted();
    void warm.run();
    await vi.advanceTimersByTimeAsync(5_000);
    warm.stop();
    await vi.advanceTimersByTimeAsync(4 * YIELD_MS);
    expect(open.size).toBe(0);
  });

  it("reaches the proofs when it is asked for, not when the job is over", () => {
    const file = "scripts/worker-daemon.ts";
    const source = ts.createSourceFile(
      file,
      readFileSync(path.join(process.cwd(), file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    let told = 0;
    const calls = (node: ts.Node, what: string, then: (n: ts.Node) => void) => {
      if (ts.isCallExpression(node) && node.expression.getText() === what)
        then(node);
      node.forEachChild((child) => calls(child, what, then));
    };
    calls(source, "createStopSignal", (signal) =>
      calls(signal, "warm?.stop", () => told++),
    );
    expect(told).toBe(1);
  });

  it("starts no other proof, and drops what the running one answers", async () => {
    const { warm, answer, open, log } = await start();
    void warm.run();
    await answer(KEYS[0]!);
    warm.stop();
    // What a proof says when its browser has been killed.
    await answer(KEYS[1]!, "no");
    await vi.advanceTimersByTimeAsync(LIMIT_MS);
    expect(open.size).toBe(2);
    expect(warm.now().pending).toContain(KEYS[1]);
    expect(warm.now().proved).not.toHaveProperty(KEYS[1]!);
    expect(log.map((e) => e.event)).not.toContain("heartbeat_proofs");
    expect(readProofCache(dir, KEY)).toBeNull();
  });
});

it("health: the keys are those a heartbeat can name", () => {
  const all = Object.keys(emptyCapabilities()) as CapabilityKey[];
  expect(KEYS.length).toBeGreaterThan(30);
  for (const key of KEYS) expect(all).toContain(key);
});
