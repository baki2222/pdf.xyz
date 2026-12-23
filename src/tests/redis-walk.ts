/**
 * Two brokers given the same long, mixed run of requests, compared after every
 * one. `redis-fake.ts` keeps a JavaScript twin of each Lua script the queue
 * runs, and nothing but a real Redis can say that the twin and the script do
 * the same: every other queue test would agree with a wrong twin.
 *
 * The run is fixed by its seed, so a difference found once is found again.
 */
import { DEFAULT_RETENTION, type Job, type JobArtifact } from "@/lib/jobs";
import type { ClaimedJob } from "@/lib/workers/queue/claim";
import { createRedisQueue } from "@/lib/workers/queue/redis";
import type { RedisArg, RedisClient } from "@/lib/workers/queue/redis-client";
import {
  parseRedisQueueConfig,
  REDIS_QUEUE_ENV,
} from "@/lib/workers/queue/redis-config";
import {
  statusCsv,
  TAKE_NEXT,
  TRANSITION_SCRIPTS,
  transitionKeyList,
  type TransitionKeys,
  type TransitionScriptName,
} from "@/lib/workers/queue/redis-scripts";
import { ALL_STATUSES, RUNNING_STATUSES } from "@/lib/workers/queue/state";

/** One step both brokers were asked for, and what each made of it. */
export interface Step {
  asked: string;
  /** What this step proves was reached, for the coverage check. */
  seen: string;
  answers: [unknown, unknown];
  stores: [unknown, unknown];
}

export interface Pair {
  clients: [RedisClient, RedisClient];
  /** Starts every key, so two runs against one broker never meet. */
  prefix: string;
  steps: number;
}

const IDS = ["job_walk000001", "job_walk000002", "job_walk000003"];
/** Thirteen digits, as every real deadline has: `cjson` has to keep them all. */
const START_MS = 1_766_000_000_000;
const TTL = "600";

/** A fixed sequence of numbers in [0, n), the same on every run. */
export function sequence(seed: number): (n: number) => number {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

const keysOf = (prefix: string, id: string): TransitionKeys => ({
  job: `${prefix}:job:${id}`,
  spec: `${prefix}:spec:${id}`,
  lease: `${prefix}:lease:${id}`,
  ready: `${prefix}:ready`,
  active: `${prefix}:active`,
  delayed: `${prefix}:delayed`,
});

/** Everything the queue keeps, read back the same way from either broker. */
async function store(client: RedisClient, prefix: string): Promise<unknown> {
  const records = IDS.flatMap((id) => {
    const { job, spec, lease } = keysOf(prefix, id);
    return [job, spec, lease];
  });
  const res = await client.transaction([
    ...records.map((key) => ["GET", key]),
    ["LRANGE", `${prefix}:ready`, "0", "-1"],
    ...["active", "delayed"].map((set) => [
      "ZRANGEBYSCORE",
      `${prefix}:${set}`,
      "-inf",
      "+inf",
      "WITHSCORES",
    ]),
  ]);
  if (!res.ok) return { unreadable: res.error };
  // A record is JSON, and the order of its fields is the writer's own business.
  return res.value.map((v) => (typeof v === "string" ? JSON.parse(v) : v));
}

async function take(
  { clients, prefix }: Pair,
  asked: string,
  seen: (answer: unknown) => string,
  ask: (client: RedisClient, which: 0 | 1) => Promise<unknown>,
): Promise<Step> {
  const answers = await Promise.all([ask(clients[0], 0), ask(clients[1], 1)]);
  const stores = await Promise.all([
    store(clients[0], prefix),
    store(clients[1], prefix),
  ]);
  return { asked, seen: seen(answers[0]), answers, stores };
}

const NAMES = Object.keys(TRANSITION_SCRIPTS) as TransitionScriptName[];

/** Every reply a script can give, read out of its own text. */
export const EVERY_REPLY: readonly string[] = [
  ...NAMES.flatMap((name) =>
    [...TRANSITION_SCRIPTS[name].matchAll(/return '([a-z]+)'/g)].map(
      (m) => `${name}: ${m[1]}`,
    ),
  ),
  "takeNext: an id",
  "takeNext: nothing",
];

/** The scripts alone, with arguments the queue itself would never combine. */
export async function* scriptWalk(pair: Pair): AsyncGenerator<Step> {
  const pick = sequence(20_261_223);
  const oneOf = <T>(list: readonly T[]): T => list[pick(list.length)]!;
  const both = async (
    asked: string,
    seen: (answer: unknown) => string,
    args: RedisArg[],
  ) => take(pair, asked, seen, async (client) => client.command(args));
  const replied = (name: string) => (answer: unknown) =>
    `${name}: ${(answer as { value?: unknown }).value}`;

  for (let n = 0; n < pair.steps; n++) {
    const id = oneOf(IDS);
    const keys = keysOf(pair.prefix, id);
    // Half the records wait to be claimed, or hardly any job would ever run.
    const status = pick(2) === 0 ? "queued" : oneOf(ALL_STATUSES);
    const record = JSON.stringify({ status, n });
    const at = START_MS + pick(5) * 1_000 + pick(1_000);
    const attempt = oneOf(["", "1", "2"]);
    const allowed = statusCsv(ALL_STATUSES.filter(() => pick(2) === 0));
    // The records go missing on their own as well: they have a time to live.
    if (pick(6) === 0)
      yield await both(`DEL ${id}`, () => "DEL", [
        "DEL",
        oneOf([keys.job, keys.lease, keys.spec]),
      ]);
    if (pick(3) === 0)
      yield await both(`SET ${id} ${record}`, () => "SET", [
        ...["SET", keys.job, record, "EX", TTL],
      ]);
    if (pick(11) === 0) {
      yield await both(
        "takeNext",
        (a) =>
          `takeNext: ${(a as { value?: unknown }).value ? "an id" : "nothing"}`,
        ["EVAL", TAKE_NEXT, "2", keys.ready, keys.delayed, at],
      );
      continue;
    }
    const name = pick(4) === 0 ? "claimCommit" : oneOf(NAMES);
    const argv: Record<TransitionScriptName, RedisArg[]> = {
      claimCommit: [
        // A claimed job runs: the scripts that follow a claim need such a one.
        JSON.stringify({ status: oneOf(RUNNING_STATUSES), n }),
        TTL,
        JSON.stringify({ attempts: 1 + pick(2), leaseExpiresAt: at }),
        at,
        id,
      ],
      dropTicket: [id],
      promote: [id],
      redeliver: [record, TTL, id, at],
      heartbeat: [at, attempt, TTL, id],
      advance: [record, TTL, attempt, allowed],
      finalize: [record, TTL, attempt, allowed, id],
      requeue: [record, TTL, attempt, allowed, id],
      requeueDelayed: [record, TTL, attempt, allowed, id, at],
    };
    const list = transitionKeyList(keys);
    yield await both(`${name} ${id} ${argv[name].join(" ")}`, replied(name), [
      "EVAL",
      TRANSITION_SCRIPTS[name],
      String(list.length),
      ...list,
      ...argv[name],
    ]);
  }
}

/** What the queue's own calls have to reach: each one granted and refused. */
export const EVERY_CALL: readonly string[] = [
  ...["advance", "cancel", "complete", "expire", "fail", "heartbeat"].flatMap(
    (call) => [`${call}: ok`, `${call}: conflict`, `${call}: not_found`],
  ),
  "claim: a job",
  "claim: nothing",
  "status: ok",
  "status: not_found",
  "submit: ok",
];

export function walkQueue(
  client: RedisClient,
  prefix: string,
  now: () => number,
) {
  const parsed = parseRedisQueueConfig({
    [REDIS_QUEUE_ENV.provider]: "redis",
    [REDIS_QUEUE_ENV.restUrl]: "https://example.upstash.io",
    [REDIS_QUEUE_ENV.restToken]: "unused000000000000000000000000000",
    [REDIS_QUEUE_ENV.keyPrefix]: prefix,
  });
  if (!parsed.ok) throw new Error("the walk's own queue config is refused");
  return createRedisQueue(parsed.config, { client, now });
}

export function walkJob(jobId: string, atMs: number): Job {
  return {
    jobId,
    tool: "compress-pdf",
    capability: "secure-worker",
    status: "queued",
    progress: 0,
    createdAt: new Date(atMs).toISOString(),
    updatedAt: new Date(atMs).toISOString(),
    expiresAt: new Date(atMs + 3_600_000).toISOString(),
    retention: DEFAULT_RETENTION,
  };
}

/** The queue as the web tier and the worker use it, one call at a time. */
export async function* queueWalk(pair: Pair): AsyncGenerator<Step> {
  const pick = sequence(1_223);
  const clock = { ms: START_MS };
  const now = () => clock.ms;
  const queues = pair.clients.map((c) => walkQueue(c, pair.prefix, now));
  type Queue = (typeof queues)[number];
  const artifact: JobArtifact = {
    artifactId: "art_walk000001",
    filename: "out.pdf",
    contentType: "application/pdf",
    bytes: 3,
    url: "https://cdn.example/art",
    expiresAt: new Date(START_MS + 3_600_000).toISOString(),
  };
  const calls: Record<
    string,
    (q: Queue, id: string, a: number | undefined, n: number) => Promise<unknown>
  > = {
    submit: (q, id) =>
      q.submit({
        job: walkJob(id, clock.ms),
        inputs: ["f_x00000000001"],
        options: { quality: 80 },
      }),
    claim: (q) => q.claim({ leaseMs: 30_000 }),
    heartbeat: (q, id, a) => q.heartbeat(id, 30_000, a),
    advance: (q, id, a, n) =>
      q.advance(id, { status: "processing", progress: n }, a),
    complete: (q, id, a) => q.complete(id, [artifact], a),
    fail: (q, id, a, n) =>
      q.fail(
        id,
        { code: "internal_error", message: "x", retryable: n % 2 === 0 },
        {
          requeue: n % 2 === 0,
          ...(n % 4 === 0 ? { delayMs: 1_000 * n } : {}),
        },
        a,
      ),
    cancel: (q, id) => q.cancel(id),
    expire: (q, id) => q.expire(id),
    status: (q, id) => q.status(id),
  };
  // A claim and the steps of a running job come up more often than the ends.
  const order = [
    ...["submit", "claim", "claim", "claim", "heartbeat", "advance"],
    ...["advance", "advance", "complete", "complete", "fail", "fail"],
    ...["cancel", "expire", "expire", "status"],
  ];
  /** The job the last claim handed out: most calls come from its worker. */
  let held: { id: string; attempt: number } | null = null;
  for (let n = 0; n < pair.steps; n++) {
    clock.ms += pick(4) === 0 ? pick(40_000) : pick(2_000);
    const call = order[pick(order.length)]!;
    const own = pick(2) === 0 ? held : null;
    const id =
      own?.id ?? (pick(6) === 0 ? "job_walkunknown" : IDS[pick(IDS.length)]!);
    const attempt = own?.attempt ?? [undefined, 1, 2][pick(3)];
    const extra = pick(100);
    const step = await take(
      pair,
      `${call} ${id} attempt ${attempt} (${extra}) at ${clock.ms - START_MS}`,
      (answer) => {
        const a = answer as {
          ok: boolean;
          value?: unknown;
          error?: { reason: string };
        };
        if (call === "claim" && a.ok)
          return a.value ? "claim: a job" : "claim: nothing";
        return `${call}: ${a.ok ? "ok" : a.error?.reason}`;
      },
      (_client, which) => calls[call]!(queues[which]!, id, attempt, extra),
    );
    if (step.seen === "claim: a job") {
      const { value } = step.answers[0] as { value: ClaimedJob };
      held = { id: value.job.jobId, attempt: value.attempt };
    }
    yield step;
  }
}
