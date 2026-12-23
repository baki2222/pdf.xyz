// @vitest-environment node
/**
 * The proofs that run beside the jobs (`./warm-start`), read where a consumer
 * reads them: the record on the broker, through the web tier's own reader, and
 * the cache the container's health check reads.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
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
import type { WarmStartEvent } from "./warm-start";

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
async function start() {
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
    beside: { log: (e) => log.push(e), limitMs: LIMIT_MS, yieldMs: YIELD_MS },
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
