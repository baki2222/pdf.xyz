/**
 * Does a worker that has just started take a visitor's job at once, and what
 * does it tell the web tier while its start-up proofs still run? Run by
 * `.github/workflows/container.yml` inside the image it just built:
 *
 *   node --import tsx scripts/worker-start-proof.ts
 *
 * Every deploy starts a new worker. Until 2026-12-23 it ran every proof
 * (`src/lib/workers/daemon/proved-capabilities.ts`) before its first look at
 * the queue: two minutes on an ordinary deploy, almost four with cold disks,
 * and every visitor's job waited for it.
 *
 * WHAT IS RUN is the real daemon with the image's start command. Its broker
 * and its bucket are this process, on the container's own loopback: the Redis
 * the queue tests run on (`queue/redis-rest-fake`), so the container needs no
 * network, secret or document. Three jobs are in the queue before the daemon
 * starts: LibreOffice, Chromium and a reader in a process of its own.
 *
 * WHAT IS READ is what a consumer gets: the daemon's log lines, the artifacts
 * in the bucket, and each heartbeat exactly as it was SET on the broker.
 *
 * What it says about time is printed, never judged: a machine's speed is not
 * a property of the code. The verdict is about order (a job is claimed before
 * the last proof has ended) and about what was published when.
 *
 *   --stop      ask it to stop while a proof runs, and look for what is left
 *   --measure   run the same jobs again once the proofs are done, and print
 *               both times
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { DEFAULT_RETENTION } from "@/lib/jobs";
import {
  PROVED_CAPABILITIES,
  type ProvedKey,
} from "@/lib/workers/daemon/proved-capabilities";
import {
  PROOF_YIELD_MS,
  PROOF_YIELD_TOTAL_MS,
} from "@/lib/workers/daemon/warm-start";
import { newFileId, newJobId } from "@/lib/workers/ids";
import { isolationProbePdf } from "@/lib/workers/isolate/capability";
import { helpersOf, startedAt } from "@/lib/workers/isolate/procfs";
import { createRedisQueue } from "@/lib/workers/queue/redis";
import { parseRedisQueueConfig } from "@/lib/workers/queue/redis-config";
import { createFakeRedis } from "@/lib/workers/queue/redis-fake";
import { redisRestFetch } from "@/lib/workers/queue/redis-rest-fake";

/** What the container's processes hold, each page counted once; page cache not. */
function usedMb(): number {
  try {
    const stat = readFileSync("/sys/fs/cgroup/memory.stat", "utf8");
    const of = (name: string) =>
      Number(new RegExp(`^${name} (\\d+)$`, "m").exec(stat)?.[1] ?? 0);
    return (of("anon") + of("shmem")) / 2 ** 20;
  } catch {
    return 0;
  }
}

/** The image's CMD. `src/deploy/worker-start-proof.test.ts` holds them equal. */
export const DAEMON = [
  "node",
  "--import",
  "tsx",
  "scripts/worker-daemon.ts",
] as const;

/** The proof a stop is sent inside: Chromium prints, one after another. */
export const SLOW: ProvedKey = "translatePdfLanguages";

/** When to stop waiting, not a verdict on speed. */
const GIVE_UP_MS = 15 * 60_000;
/** The beat's cadence here: the shortest the publisher takes. */
const BEAT_SECONDS = 5;
const TOKEN = "stand-in-token-0000";
const BUCKET = "stand-in";

type Line = Record<string, unknown>;
/** Something the daemon said or did, `ms` after its process was started. */
interface Seen {
  readonly ms: number;
  readonly line: Line;
}

export interface StartRecord {
  readonly lines: readonly Seen[];
  /** Every heartbeat, as it reached the broker. */
  readonly beats: readonly Seen[];
  /** The jobs that were waiting, and how each ended. */
  readonly jobs: readonly { tool: string; id: string; delivered: boolean }[];
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(String) : [];

const matches = (line: Line, event: string, more: Line) =>
  line.event === event &&
  Object.entries(more).every(([key, value]) => line[key] === value);

/** What is wrong with a start, or nothing. */
export function judgeStart(
  { lines, beats, jobs }: StartRecord,
  proved: readonly string[] = Object.keys(PROVED_CAPABILITIES),
): string[] {
  const problems: string[] = [];
  const at = (event: string, more: Line = {}) =>
    lines.findIndex(({ line }) => matches(line, event, more));
  const done = at("heartbeat_proofs");
  if (done < 0) return ["the proofs never ended"];
  if (jobs.length === 0) problems.push("no job was sent");
  for (const { tool, id, delivered } of jobs) {
    const claimed = at("claimed", { jobId: id });
    if (claimed < 0) problems.push(`${tool}: never claimed`);
    else if (claimed > done)
      problems.push(`${tool}: claimed only after the proofs had ended`);
    if (!delivered) problems.push(`${tool}: delivered nothing`);
  }

  // A proof starts between jobs, or after it has waited its full turn, or when
  // all of them together have waited long enough.
  let waited = 0;
  let running = false;
  let free = lines[0]!.ms;
  for (const { ms, line } of lines) {
    if (line.event === "claimed") running = true;
    else if (line.event === "completed" || line.event === "tick")
      running = false;
    else if (line.event === "proof" || line.event === "start") free = ms;
    else if (line.event === "proof_started") {
      waited += ms - free;
      if (
        running &&
        ms - free < PROOF_YIELD_MS - 1_000 &&
        waited < PROOF_YIELD_TOTAL_MS - 1_000
      )
        problems.push(`${String(line.key)}: proved over a running job`);
    }
  }

  if (!beats.some(({ line }) => strings(line.pending).length > 0))
    problems.push("no heartbeat was published while a proof was still to run");
  let before = Infinity;
  for (const { ms, line } of beats) {
    const published = Object.keys((line.capabilities ?? {}) as Line);
    const pending = strings(line.pending);
    // A worker that proved everything first says so in one line.
    const known = new Set(
      lines[done]!.ms <= ms
        ? proved
        : lines
            .filter((l) => l.line.event === "proof" && l.ms <= ms)
            .map((l) => String(l.line.key)),
    );
    const early = published.filter((k) => proved.includes(k) && !known.has(k));
    if (early.length > 0)
      problems.push(`published before it was proved: ${early.join(", ")}`);
    const silent = proved.filter(
      (key) =>
        !published.includes(key) &&
        !pending.includes(key) &&
        !strings(line.failed).includes(key),
    );
    if (silent.length > 0)
      problems.push(`neither published nor pending: ${silent.join(", ")}`);
    if (pending.length > before)
      problems.push("a later heartbeat said less than an earlier one");
    before = pending.length;
  }
  const last = beats.at(-1)?.line;
  if (strings(last?.pending).length > 0)
    problems.push("the last heartbeat still has proofs to run");
  if (strings(last?.failed).length > 0)
    problems.push(`did not finish: ${strings(last?.failed).join(", ")}`);
  return problems;
}

/** One small job of each kind of engine. */
async function inputs(): Promise<
  { tool: string; type: string; name: string; bytes: Uint8Array }[]
> {
  const text = (s: string) => new TextEncoder().encode(s);
  return [
    {
      tool: "excel-to-pdf",
      type: "text/csv",
      name: "list.csv",
      bytes: text("Name,City\nAnna,Riga\nOmar,Lyon\n"),
    },
    {
      tool: "html-to-pdf",
      type: "text/html",
      name: "page.html",
      bytes: text("<!doctype html><h1>One page</h1><p>Some words.</p>"),
    },
    {
      tool: "pdf-to-word",
      type: "application/pdf",
      name: "table.pdf",
      bytes: await isolationProbePdf(),
    },
  ];
}

function report(problems: readonly string[]): number {
  for (const problem of problems) console.log(`::error::${problem}`);
  console.log(problems.length === 0 ? "PROVEN" : "FAIL");
  return problems.length === 0 ? 0 : 1;
}

async function main(argv: readonly string[]): Promise<number> {
  const files = new Map<string, { type: string; bytes: Uint8Array }>();
  const redis = createFakeRedis();
  const lines: Seen[] = [];
  const beats: Seen[] = [];
  let from = performance.now();
  const sinceStart = () => Math.round(performance.now() - from);

  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (part: Buffer) => parts.push(part));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      const answer = async () => {
        if (req.method === "POST") {
          const base = "http://stand-in";
          const sent = await redisRestFetch(redis, base)(`${base}${req.url}`, {
            body: body.toString("utf8"),
          });
          const command = JSON.parse(body.toString("utf8")) as unknown[];
          if (
            command[0] === "SET" &&
            String(command[1]).includes(":heartbeat:")
          )
            beats.push({
              ms: sinceStart(),
              line: JSON.parse(String(command[2])) as Line,
            });
          res.setHeader("content-type", "application/json");
          return res.end(await sent.text());
        }
        const name = new URL(req.url ?? "/", "http://stand-in").pathname;
        if (req.method === "PUT")
          files.set(name, {
            type: String(req.headers["content-type"]),
            bytes: new Uint8Array(body),
          });
        if (req.method !== "GET") return res.end();
        const file = files.get(name);
        if (!file) return res.writeHead(404).end();
        res.writeHead(200, { "content-type": file.type });
        return res.end(file.bytes);
      };
      answer().catch(() => res.writeHead(500).end());
    });
  });
  await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const env = {
    ...process.env,
    PDFXYZ_STORAGE_PROVIDER: "s3",
    PDFXYZ_S3_ENDPOINT: origin,
    PDFXYZ_S3_REGION: "auto",
    PDFXYZ_S3_BUCKET: BUCKET,
    PDFXYZ_S3_ACCESS_KEY_ID: "STANDIN000",
    PDFXYZ_S3_SECRET_ACCESS_KEY: "stand-in-secret-0000",
    PDFXYZ_S3_FORCE_PATH_STYLE: "true",
    PDFXYZ_QUEUE_PROVIDER: "redis",
    PDFXYZ_REDIS_REST_URL: origin,
    PDFXYZ_REDIS_REST_TOKEN: TOKEN,
    PDFXYZ_WORKER_HEARTBEAT: "on",
    PDFXYZ_WORKER_HEARTBEAT_INTERVAL_SECONDS: String(BEAT_SECONDS),
  };
  const broker = parseRedisQueueConfig(env);
  if (!broker.ok) throw new Error("the stand-in broker is not configured");
  const queue = createRedisQueue(broker.config);
  const kinds = await inputs();
  const send = async (kind: (typeof kinds)[number]) => {
    const file = newFileId();
    files.set(`/${BUCKET}/inputs/${file}`, kind);
    const now = Date.now();
    const id = newJobId();
    const sent = await queue.submit({
      job: {
        jobId: id,
        tool: kind.tool,
        capability: "secure-worker",
        status: "queued",
        progress: 0,
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 3_600_000).toISOString(),
        retention: DEFAULT_RETENTION,
      },
      inputs: [file],
      inputNames: [kind.name],
      options: {},
    });
    if (!sent.ok) throw new Error(`could not send ${kind.tool}`);
    return { tool: kind.tool, id };
  };
  const waiting: { tool: string; id: string }[] = [];
  for (const kind of kinds) waiting.push(await send(kind));

  from = performance.now();
  const [command, ...args] = DAEMON;
  const daemon = spawn(command, args, {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = new Promise<number | null>((resolve) =>
    daemon.on("close", (code) => resolve(code)),
  );
  const pid = daemon.pid;
  if (pid === undefined) throw new Error("the daemon did not start");
  let text = "";
  daemon.stdout.setEncoding("utf8");
  daemon.stdout.on("data", (chunk: string) => {
    text += chunk;
    for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n")) {
      const said = text.slice(0, end);
      text = text.slice(end + 1);
      if (said.startsWith("{"))
        lines.push({ ms: sinceStart(), line: JSON.parse(said) as Line });
    }
  });
  let mostMb = 0;
  const memory = setInterval(() => (mostMb = Math.max(mostMb, usedMb())), 500);

  const seen = (event: string, more: Line = {}) =>
    lines.find(({ line }) => matches(line, event, more));
  const until = async (what: () => unknown) => {
    while (!what() && daemon.exitCode === null && sinceStart() < GIVE_UP_MS)
      await new Promise((resolve) => setTimeout(resolve, 100));
  };
  const over = (id: string) =>
    lines.find(
      ({ line }) =>
        line.jobId === id &&
        ["completed", "failed", "canceled"].includes(String(line.event)),
    );
  /** How long after the start a job was taken, and how long it took. */
  const told = ({ tool, id }: { tool: string; id: string }) => {
    const claimed = seen("claimed", { jobId: id });
    const end = over(id);
    const took = end && claimed ? end.ms - claimed.ms : "?";
    return `${tool}: claimed at ${claimed?.ms ?? "never"} ms, ${String(end?.line.event)} in ${took} ms`;
  };

  if (argv.includes("--stop")) {
    // Inside the proof with most browsers, so that one is there to be left.
    await until(() => seen("proof_started", { key: SLOW }));
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const helpers = await helpersOf(pid);
    const inside = !seen("proof", { key: SLOW });
    const asked = sinceStart();
    daemon.kill("SIGTERM");
    const code = await ended;
    clearInterval(memory);
    server.close();
    const left = helpers.filter((helper) => startedAt(helper) !== null);
    console.log(
      `asked to stop ${asked} ms after the start; ended in ${sinceStart() - asked} ms with ${code}; ` +
        `${helpers.length} process(es) then, ${left.length} now; ` +
        `the last heartbeat had ${strings(beats.at(-1)?.line.pending).length} pending`,
    );
    return report([
      ...(code === 0 ? [] : [`the exit status is ${code}, not 0`]),
      ...(inside ? [] : [`${SLOW} was not running at the stop`]),
      ...(helpers.length > 0 ? [] : ["no process was running at the stop"]),
      ...(left.length === 0 ? [] : [`${left.length} process(es) left behind`]),
      ...(seen("summary") ? [] : ["it ended without its summary line"]),
    ]);
  }

  const measure = argv.includes("--measure");
  const beside = [...waiting];
  // One job of each kind every ten seconds while the proofs run.
  while (measure) {
    await until(
      () => seen("heartbeat_proofs") || beside.every((job) => over(job.id)),
    );
    if (seen("heartbeat_proofs") || daemon.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    for (const kind of kinds) beside.push(await send(kind));
  }
  await until(() => seen("heartbeat_proofs"));
  await until(() => beside.every((job) => over(job.id)));
  const alone: { tool: string; id: string }[] = [];
  for (let round = 0; measure && round < 3; round++)
    for (const kind of kinds) {
      const job = await send(kind);
      alone.push(job);
      await until(() => over(job.id));
    }
  // The first heartbeat after the proofs; two cadences and a margin at most.
  const doneMs = seen("heartbeat_proofs")?.ms ?? 0;
  await until(
    () =>
      beats.some(({ ms }) => ms > doneMs) ||
      sinceStart() > doneMs + 2 * BEAT_SECONDS * 1_000 + 20_000,
  );
  daemon.kill("SIGTERM");
  const code = await ended;
  clearInterval(memory);
  server.close();

  for (const { ms, line } of lines)
    if (line.event === "proof")
      console.log(`${ms} proof ${line.key}: ${line.ms} ms, ${line.outcome}`);
  for (const { ms, line } of beats)
    console.log(
      `${ms} heartbeat: ${Object.keys((line.capabilities ?? {}) as Line).length} published, ${strings(line.pending).length} pending, ${strings(line.failed).length} failed`,
    );
  for (const job of beside) console.log(`beside  ${told(job)}`);
  for (const job of alone) console.log(`alone   ${told(job)}`);
  for (const event of ["isolation", "start", "claimed", "heartbeat_proofs"])
    console.log(`${event}: ${seen(event)?.ms ?? "never"} ms after the start`);
  console.log(`most memory: ${Math.round(mostMb)} MB; exit status ${code}`);

  const artifacts = [...files].filter(
    ([name, file]) => name.includes("/artifacts/") && file.bytes.length > 0,
  ).length;
  return report([
    ...judgeStart({
      lines,
      beats,
      jobs: waiting.map((job) => ({
        ...job,
        delivered: over(job.id)?.line.event === "completed",
      })),
    }),
    ...(artifacts >= waiting.length
      ? []
      : [`${artifacts} file(s) in the bucket for ${waiting.length} jobs`]),
    ...(code === 0 ? [] : [`the exit status is ${code}, not 0`]),
  ]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.log(`::error::${error instanceof Error ? error.message : error}`);
      process.exit(1);
    },
  );
