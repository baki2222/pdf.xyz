// @vitest-environment node
/**
 * A queue request whose answer never arrives, at every point of a job's life.
 *
 * A request to the queue has a time limit (`../queue/redis-client`), so an
 * answer can be given up on after the broker already did what it was asked. The
 * caller sees `unavailable` and cannot tell "never happened" from "happened,
 * and the answer was lost".
 *
 * WHAT THIS FOUND, before it was fixed: when the answer to `complete` was lost,
 * the executor deleted the finished files while the record said `completed`
 * with links to them, and when the broker stayed silent it wiped the inputs of
 * a job that was going to be delivered again. When the answer to the dequeue
 * was lost, the job was in no list at all and stayed `queued` until it expired.
 *
 * So the test does not name the calls it breaks. It counts how many calls one
 * job makes, then runs the job again once per call and breaks that one, and
 * asks what a visitor would: does the job finish, and are its files there?
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_RETENTION, type Job, type JobArtifact } from "@/lib/jobs";
import { createFakeRedis } from "../queue/redis-fake";
import type { RedisClient } from "../queue/redis-client";
import { parseRedisQueueConfig, REDIS_QUEUE_ENV } from "../queue/redis-config";
import { createRedisQueue } from "../queue/redis";
import { ProcessorRegistry } from "../processor/registry";
import {
  processorFail,
  processorOk,
  type Processor,
  type ProcessorResult,
} from "../processor/types";
import { createWorkerExecutor } from "./executor";
import type { ExecutorStorage, ExecutorTick } from "./types";

const LEASE_MS = 30_000;
const JOB = "job_lostanswer01";
const INPUT = "f_lostanswer0001";

/** `lost`: the broker did it, the answer went missing. `refused`: it never ran. */
type Fault = "lost" | "refused";

function config() {
  const parsed = parseRedisQueueConfig({
    [REDIS_QUEUE_ENV.provider]: "redis",
    [REDIS_QUEUE_ENV.restUrl]: "https://example.upstash.io",
    [REDIS_QUEUE_ENV.restToken]: "AX_tokenEXAMPLEvalue000000000000000000000",
  });
  if (!parsed.ok) throw new Error("bad test config");
  return parsed.config;
}

function queuedJob(): Job {
  const now = Date.now();
  return {
    jobId: JOB,
    tool: "t",
    capability: "secure-worker",
    status: "queued",
    progress: 0,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60 * 60_000).toISOString(),
    retention: DEFAULT_RETENTION,
  };
}

/** Storage that really holds and really forgets, so "is the file there" is a fact. */
function heldStorage() {
  const inputs = new Set([INPUT]);
  const artifacts = new Set<string>();
  let n = 0;
  const storage: ExecutorStorage = {
    async readInput(fileId) {
      return inputs.has(fileId)
        ? {
            fileId,
            filename: "in.pdf",
            contentType: "application/pdf",
            bytes: new Uint8Array([1, 2, 3]),
          }
        : null;
    },
    async writeArtifact(input) {
      const artifactId = `art_lost${n++}00000`;
      artifacts.add(artifactId);
      const record: JobArtifact = {
        artifactId,
        filename: input.filename,
        contentType: input.contentType,
        bytes: input.bytes.byteLength,
        url: `/api/artifacts/${artifactId}`,
        expiresAt: new Date(0).toISOString(),
      };
      return record;
    },
    async deleteInput(fileId) {
      inputs.delete(fileId);
    },
    async deleteArtifact(artifactId) {
      artifacts.delete(artifactId);
    },
  };
  return { storage, inputs, artifacts };
}

const OUTPUT = processorOk([
  {
    filename: "out.pdf",
    contentType: "application/pdf",
    bytes: new Uint8Array([9]),
  },
]);

const TRANSIENT = processorFail({
  code: "processing_failed",
  message: "Try again.",
  retryable: true,
});

interface Run {
  calls: number;
  job: Job;
  ticks: ExecutorTick[];
  inputs: Set<string>;
  artifacts: Set<string>;
}

/**
 * Submit one job, then tick a worker until nothing is left to do, with calls
 * `from … from + span - 1` (counted after the submit) broken by `fault`.
 */
async function runJob(
  results: ProcessorResult[],
  broken?: { from: number; span: number; fault: Fault },
): Promise<Run> {
  const fake = createFakeRedis();
  let counting = false;
  let calls = 0;
  const client: RedisClient = {
    async command(args) {
      if (!counting) return fake.command(args);
      const at = calls++;
      if (!broken || at < broken.from || at >= broken.from + broken.span)
        return fake.command(args);
      if (broken.fault === "lost") await fake.command(args);
      return { ok: false, error: "timed_out" };
    },
    transaction: (commands) => fake.transaction(commands),
  };
  const queue = createRedisQueue(config(), { client, now: () => Date.now() });
  const held = heldStorage();
  let attempt = 0;
  const processor: Processor = {
    id: "fake-t",
    tools: ["t"],
    supports: (t) => t === "t",
    capability: () => ({ id: "fake-t", tools: ["t"], ready: true, detail: "" }),
    async process() {
      return results[Math.min(attempt++, results.length - 1)]!;
    },
  };
  const executor = createWorkerExecutor({
    queue,
    storage: held.storage,
    registry: new ProcessorRegistry().register(processor),
    leaseMs: LEASE_MS,
    maxAttempts: 3,
  });

  await queue.submit({ job: queuedJob(), inputs: [INPUT], options: {} });
  counting = true;
  const ticks: ExecutorTick[] = [];
  // Every wait the queue can impose (a lease, a retry delay) is under a minute,
  // and an outage below is spent at one call a tick at the slowest, so twenty
  // ticks a minute apart is long enough to settle.
  for (let i = 0; i < 20; i++) {
    const tick = executor.runOnce();
    await vi.advanceTimersByTimeAsync(20_000);
    ticks.push(await tick);
    await vi.advanceTimersByTimeAsync(60_000);
  }
  const raw = await fake.command(["GET", `pdfxyz:job:${JOB}`]);
  if (!raw.ok || typeof raw.value !== "string") throw new Error("no record");
  return {
    calls,
    job: JSON.parse(raw.value) as Job,
    ticks,
    inputs: held.inputs,
    artifacts: held.artifacts,
  };
}

/** What a visitor sees: the job finished, and every file it lists can be fetched. */
function problems(run: Run): string[] {
  const out: string[] = [];
  if (run.job.status !== "completed") out.push(`status ${run.job.status}`);
  const listed = run.job.artifacts ?? [];
  if (listed.length !== 1) out.push(`${listed.length} files listed`);
  for (const artifact of listed) {
    if (!run.artifacts.has(artifact.artifactId))
      out.push("a listed file was deleted");
  }
  return out;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-23T00:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

const LIVES: Record<string, ProcessorResult[]> = {
  "a job that succeeds": [OUTPUT],
  "a job that is retried once": [TRANSIENT, OUTPUT],
};

describe.each(Object.entries(LIVES))("%s", (_name, results) => {
  it.each<Fault>(["lost", "refused"])(
    "finishes with its files whichever single queue answer is %s",
    async (fault) => {
      const clean = await runJob(results);
      expect(problems(clean)).toEqual([]);
      // Bound the sweep: a run that makes almost no calls would prove nothing.
      expect(clean.calls).toBeGreaterThan(10);

      const bad: string[] = [];
      for (let from = 0; from < clean.calls; from++) {
        const run = await runJob(results, { from, span: 1, fault });
        for (const problem of problems(run))
          bad.push(`call ${from}: ${problem}`);
      }
      expect(bad).toEqual([]);
    },
  );

  it.each<Fault>(["lost", "refused"])(
    "finishes with its files when the queue goes quiet for a while (%s)",
    async (fault) => {
      const clean = await runJob(results);
      const bad: string[] = [];
      for (let from = 0; from < clean.calls; from++) {
        const run = await runJob(results, { from, span: 12, fault });
        for (const problem of problems(run))
          bad.push(`call ${from}: ${problem}`);
      }
      expect(bad).toEqual([]);
    },
  );
});

it("runs a job once when only the answer to its completion was lost", async () => {
  const clean = await runJob([OUTPUT]);
  const completions: number[] = [];
  for (let from = 0; from < clean.calls; from++) {
    const run = await runJob([OUTPUT], { from, span: 1, fault: "lost" });
    if (
      run.ticks[0]!.outcome === "completed" &&
      run.job.artifacts?.length === 1
    )
      completions.push(from);
    // Whatever was lost, one finished file is all that may be left behind when
    // the first attempt was the one that completed.
    if (run.ticks[0]!.outcome === "completed")
      expect(run.artifacts.size).toBe(1);
  }
  expect(completions.length).toBeGreaterThan(0);
});
