// @vitest-environment node
/**
 * The queue against the broker production runs: Redis 7 behind
 * `serverless-redis-http`, spoken to by the queue's own client. CI starts both
 * beside the unit tests (`ci.yml`, services `redis` and `srh`).
 *
 * Elsewhere there is no such broker, so only the comparison itself is tested:
 * that it reaches every reply, and that it can tell two brokers apart.
 */
import { afterAll, describe, expect, it } from "vitest";
import {
  EVERY_CALL,
  EVERY_REPLY,
  type Pair,
  queueWalk,
  scriptWalk,
  type Step,
  walkJob,
  walkQueue,
} from "@/tests/redis-walk";
import { createRedisClient, type RedisClient } from "./redis-client";
import { createFakeRedis } from "./redis-fake";

const URL = process.env.PDFXYZ_TEST_REDIS_REST_URL ?? "";
/** Two requests to a broker on the same machine for each step of a walk. */
const SLOW = 120_000;
const STEPS = { scripts: 1_000, queue: 1_000 };

/** Take the whole walk; each step has to leave the two brokers alike. */
async function compare(walk: AsyncGenerator<Step>): Promise<Set<string>> {
  const seen = new Set<string>();
  let n = 0;
  for await (const { asked, seen: reached, answers, stores } of walk) {
    n++;
    seen.add(reached);
    const step = `step ${n}: ${asked}`;
    expect(answers[1], `${step}: answer`).toEqual(answers[0]);
    expect(stores[1], `${step}: store`).toEqual(stores[0]);
  }
  return seen;
}

const twins = (
  steps: number,
  second: RedisClient = createFakeRedis(),
): Pair => ({
  clients: [createFakeRedis(), second],
  prefix: "walk",
  steps,
});

describe("the comparison itself", () => {
  it("reaches every reply of every script", async () => {
    const seen = await compare(scriptWalk(twins(STEPS.scripts)));
    expect(EVERY_REPLY.length).toBeGreaterThan(25);
    expect(EVERY_REPLY.filter((reply) => !seen.has(reply))).toEqual([]);
  });

  it("reaches every call of the queue, granted and refused", async () => {
    const seen = await compare(queueWalk(twins(STEPS.queue)));
    expect(EVERY_CALL.filter((call) => !seen.has(call))).toEqual([]);
  });

  it("tells two brokers apart, by an answer or by what is stored", async () => {
    /** A broker that never takes a job off its list of running ones. */
    const forgetful = createFakeRedis();
    const real = forgetful.command.bind(forgetful);
    forgetful.command = async (args) => {
      const [name, , , ...rest] = args.map(String);
      const active = rest[4] ?? "";
      const before = name === "EVAL" ? await members(real, active) : [];
      const answer = await real(args);
      for (const [member, score] of before)
        await real(["ZADD", active, score, member]);
      return answer;
    };
    await expect(
      compare(scriptWalk(twins(STEPS.scripts, forgetful))),
    ).rejects.toThrow(/step \d+/);
    await expect(
      compare(queueWalk(twins(STEPS.queue, forgetful))),
    ).rejects.toThrow(/step \d+/);
  });
});

async function members(
  command: RedisClient["command"],
  key: string,
): Promise<[string, string][]> {
  if (!key.endsWith(":active")) return [];
  const res = await command([
    ...["ZRANGEBYSCORE", key, "-inf", "+inf", "WITHSCORES"],
  ]);
  const flat = res.ok && Array.isArray(res.value) ? res.value.map(String) : [];
  return flat.flatMap((v, i) => (i % 2 ? [] : [[v, flat[i + 1]!]])) as [
    string,
    string,
  ][];
}

describe("a real Redis", () => {
  // Without this line a CI job that lost its broker would skip the rest and pass.
  it("is there wherever CI runs this file", () => {
    if (process.env.GITHUB_ACTIONS) expect(URL).not.toBe("");
  });

  const prefix = `walk-${process.pid}-${process.hrtime.bigint()}`;
  const client = createRedisClient({
    baseUrl: URL,
    token: process.env.PDFXYZ_TEST_REDIS_REST_TOKEN ?? "",
  });

  /** Only what this file wrote: the address could be anybody's. */
  afterAll(async () => {
    if (!URL) return;
    const left = await client.command(["KEYS", `${prefix}*`]);
    if (left.ok && Array.isArray(left.value) && left.value.length > 0)
      await client.command(["DEL", ...left.value.map(String)]);
  });

  it.runIf(URL)(
    "runs every script as its twin does",
    async () => {
      const seen = await compare(
        scriptWalk({
          clients: [createFakeRedis(), client],
          prefix: `${prefix}-s`,
          steps: STEPS.scripts,
        }),
      );
      expect(EVERY_REPLY.filter((reply) => !seen.has(reply))).toEqual([]);
    },
    SLOW,
  );

  it.runIf(URL)(
    "answers every call of the queue as the stand-in does",
    async () => {
      const seen = await compare(
        queueWalk({
          clients: [createFakeRedis(), client],
          prefix: `${prefix}-q`,
          steps: STEPS.queue,
        }),
      );
      expect(EVERY_CALL.filter((call) => !seen.has(call))).toEqual([]);
    },
    SLOW,
  );

  it.runIf(URL)(
    "gives each job to one worker when many ask at once",
    async () => {
      const now = () => Date.UTC(2026, 11, 23);
      const queue = walkQueue(client, `${prefix}-r`, now);
      const ids = Array.from({ length: 8 }, (_, i) => `job_race00000${i}`);
      for (const id of ids)
        await queue.submit({
          job: walkJob(id, now()),
          inputs: ["f_x00000000001"],
          options: {},
        });
      const claims = await Promise.all(
        Array.from({ length: 24 }, () => queue.claim({ leaseMs: 30_000 })),
      );
      expect(claims.filter((c) => !c.ok)).toEqual([]);
      const won = claims.flatMap((c) =>
        c.ok && c.value ? [`${c.value.job.jobId} ${c.value.attempt}`] : [],
      );
      expect(won.sort()).toEqual(ids.map((id) => `${id} 1`));
    },
    SLOW,
  );

  it.runIf(URL)("lets nothing it wrote live for ever", async () => {
    const keys = await client.command(["KEYS", `${prefix}*:job:*`]);
    const names = keys.ok && Array.isArray(keys.value) ? keys.value : [];
    expect(names.length).toBeGreaterThan(3);
    for (const key of names.map(String))
      for (const name of [key, key.replace(":job:", ":lease:")]) {
        const ttl = await client.command(["TTL", name]);
        // -2: no such key. -1: a key nothing will ever remove.
        expect({ name, ttl: ttl.ok && ttl.value }).not.toEqual({
          name,
          ttl: -1,
        });
      }
  });
});
