/**
 * Run one read of a visitor's PDF in a process of its own, and be able to
 * end it.
 *
 * WHY. Until 2026-12-23 the worker daemon parsed PDFs and rebuilt the Office
 * files on its own thread. A small crafted PDF could hold that thread for
 * minutes or run it out of memory, and with it went the heartbeat, the lease
 * renewals and every other visitor's job. No deadline inside an engine can
 * stop that: a deadline is asked between steps, and the step is what hangs.
 *
 * THE PROPERTY. Whatever an engine does with a file, the daemon's event loop
 * stays free and the daemon stays up. So the engine is not trusted to stop:
 * this module holds the clock, the memory reading and the kill.
 *
 * WHY A PROCESS and not a worker thread. A thread shares the daemon's
 * memory outside V8's heap, where decoded pictures live: in the worker image
 * a thread with a 256 MB limit took the whole process down that way. It also
 * shares the daemon's environment, and its children are the daemon's.
 *
 * HOW A CHILD ENDS. It is the leader of its own process group, and
 * {@link kill} is the one way anything here ends it: SIGKILL to the group,
 * so pdftotext and qpdf go with it. It is used once and killed even after a
 * good answer. If the DAEMON dies, the child sees its input pipe end and
 * does the same to itself (`./child-main`).
 *
 * WHAT IS LEFT BEHIND. Nothing: the job's folder is removed after the child
 * is gone, on every path.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AttemptAbortedError, throwIfAttemptAborted } from "../attempt-abort";
import { childEnvironment } from "./env";
import {
  ISOLATED_HEAP_MB,
  ISOLATED_RSS_MB,
  ISOLATED_START_MS,
  ISOLATED_WALL_MS,
  MAX_RESULT_LINE_BYTES,
  RSS_POLL_MS,
  STDERR_TAIL_BYTES,
} from "./limits";
import {
  INPUT_FILE,
  OUTPUT_FILE,
  parseChildLine,
  PROTOCOL_VERSION,
  type ChildLine,
  type IsolatedRequest,
  type JobLine,
} from "./protocol";

type Env = Record<string, string | undefined>;

// Joined as paths, never `new URL("./child-entry.ts", import.meta.url)`: a
// bundler reads that as an asset to ship.
const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Where node_modules and tsconfig.json are: the image's `/app`. */
const APP_ROOT = path.resolve(HERE, "..", "..", "..", "..");
/**
 * The child's entry file. Started by its path, so no import names it; the
 * spawn-site guard adds it to its graph from here (`src/tests/spawn-sites`).
 */
export const ISOLATED_ENTRY = path.join(HERE, "child-entry.ts");
const NATIVE_MODULES = path.join(HERE, "native-modules.mjs");

/** The folder's name begins with this; the abort guard looks for it. */
export const ISOLATED_DIR_PREFIX = "pdfxyz-isolated-";

export type IsolatedOutcome =
  | { kind: "result"; value: unknown; output?: Uint8Array }
  /** Past the wall clock: the same bytes would pass it again. */
  | { kind: "timeout" }
  /** Past the heap or the resident limit: likewise. */
  | { kind: "memory" }
  /**
   * Anything else: it could not start, it died without a reason we gave,
   * or it said something no child may say. Not provably the file's fault.
   */
  | { kind: "crashed" };

export interface IsolatedOptions {
  signal?: AbortSignal;
  /** The environment the child's is chosen from. Default `process.env`. */
  env?: Env;
  /** The most bytes the job may hand back. */
  maxOutputBytes?: number;
  wallMs?: number;
  startMs?: number;
  heapMb?: number;
  rssMb?: number;
  /** Tests: an entry whose engine is slow, greedy or broken on purpose. */
  entry?: string;
}

type KillReason = "done" | "abort" | "timeout" | "memory" | "broken";

interface Child {
  readonly process: ChildProcess;
  readonly channel: Duplex;
  readonly key: string;
  /** Why WE ended it. The first reason wins; null while it runs. */
  reason: KillReason | null;
  readonly stop: AbortController;
  /** True once it said it was ready; false once it can no longer. */
  readonly ready: Promise<boolean>;
  /** Its answer, or null when it ended without one. */
  readonly answer: Promise<Exclude<ChildLine, { type: "ready" }> | null>;
  readonly closed: Promise<{ code: number | null }>;
  stderr(): string;
}

/** End a child and everything it started. Safe to call twice, or late. */
function kill(child: Child, reason: KillReason): void {
  child.reason ??= reason;
  const { pid } = child.process;
  if (pid !== undefined && process.platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // The group is already gone.
    }
  }
  // Windows has no groups; on Linux this repeats the kill for the leader.
  child.stop.abort();
}

/** The parts of a child's identity that decide whether a spare will do. */
function childKey(entry: string, heapMb: number, env: Record<string, string>) {
  return JSON.stringify([entry, heapMb, env]);
}

function startChild(entry: string, heapMb: number, from: Env): Child {
  const env = childEnvironment(from);
  const stop = new AbortController();
  const proc = spawn(
    process.execPath,
    [
      `--max-old-space-size=${heapMb}`,
      "--import",
      "tsx",
      "--import",
      pathToFileURL(NATIVE_MODULES).href,
      entry,
    ],
    {
      cwd: APP_ROOT,
      env: env as NodeJS.ProcessEnv,
      // Its own process group, so one kill reaches everything it starts.
      detached: process.platform !== "win32",
      // 0: the leash. 1: nobody reads a parser's chatter. 3: the job line.
      // "overlapped" is "pipe" everywhere but Windows, where the child cannot
      // open a plain pipe as a socket.
      stdio: ["overlapped", "ignore", "pipe", "overlapped"],
      windowsHide: true,
      signal: stop.signal,
      killSignal: "SIGKILL",
    },
  );
  const channel = proc.stdio[3] as Duplex;

  let tail = "";
  proc.stderr!.setEncoding("utf8");
  proc.stderr!.on("data", (chunk: string) => {
    tail = (tail + chunk).slice(-STDERR_TAIL_BYTES);
  });
  // A pipe to a process that is being killed reports it here; how the child
  // ended is read from `close`, never from these.
  for (const stream of [proc.stdin, proc.stderr, channel])
    stream?.on("error", () => {});

  let sayReady!: (ready: boolean) => void;
  let sayAnswer!: (line: Exclude<ChildLine, { type: "ready" }> | null) => void;
  let sayClosed!: (how: { code: number | null }) => void;
  const child: Child = {
    process: proc,
    channel,
    key: childKey(entry, heapMb, env),
    reason: null,
    stop,
    ready: new Promise((resolve) => (sayReady = resolve)),
    answer: new Promise((resolve) => (sayAnswer = resolve)),
    closed: new Promise((resolve) => (sayClosed = resolve)),
    stderr: () => tail,
  };

  let text = "";
  channel.setEncoding("utf8");
  channel.on("data", (chunk: string) => {
    text += chunk;
    if (text.length > MAX_RESULT_LINE_BYTES) return kill(child, "broken");
    for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n")) {
      const line = parseChildLine(text.slice(0, end));
      text = text.slice(end + 1);
      if (line === null) return kill(child, "broken");
      if (line.type === "ready") sayReady(true);
      else sayAnswer(line);
    }
  });

  const ended = (code: number | null) => {
    sayReady(false);
    sayAnswer(null);
    sayClosed({ code });
  };
  // Spawning failed, or our own `stop` ended it; `close` follows the second.
  proc.on("error", () => {
    if (proc.pid === undefined) ended(null);
  });
  // A child that crashed leaves what it started running, holding its pipes.
  proc.on("exit", () => kill(child, "done"));
  proc.on("close", (code) => ended(code));
  return child;
}

/** `promise`, or `late` once `ms` have passed. */
async function within<T, L>(
  promise: Promise<T>,
  ms: number,
  late: L,
): Promise<T | L> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<L>((resolve) => {
        timer = setTimeout(() => resolve(late), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A child's resident memory in MB, or null where /proc is not Linux's. */
async function residentMb(pid: number): Promise<number | null> {
  try {
    const status = await readFile(`/proc/${pid}/status`, "utf8");
    const kb = /^VmRSS:\s+(\d+) kB/m.exec(status)?.[1];
    return kb === undefined ? null : Number(kb) / 1024;
  } catch {
    return null;
  }
}

/** Kill `child` the first time it is seen above `rssMb`. */
function watchMemory(child: Child, rssMb: number): () => void {
  const pid = child.process.pid!;
  const timer = setInterval(() => {
    void residentMb(pid).then((mb) => {
      if (mb !== null && mb > rssMb) kill(child, "memory");
    });
  }, RSS_POLL_MS);
  return () => clearInterval(timer);
}

const HEAP_EXHAUSTED =
  /JavaScript heap out of memory|Allocation failed - process out of memory/;

/* ------------------------------------------------------------------ *
 *  The warm spare, and whether a child can start here at all
 * ------------------------------------------------------------------ */

/**
 * One child, started and loaded before it is needed. Loading pdf.js takes
 * about 2.5 s in the worker image; with a spare a one-page job waits for
 * none of it. A spare serves ONE job like any other child.
 *
 * Off unless the daemon asks for it (`startIsolation`), so a script or a
 * test that runs one job exits when the job is done.
 */
let keepSpare: Env | null = null;
let spare: Child | null = null;
let state: "unasked" | "available" | "unavailable" = "unasked";

/** Let this process exit while `child` waits; undone when it is taken. */
function holdProcess(child: Child, hold: boolean): void {
  const handles = [
    child.process,
    child.process.stdin,
    child.process.stderr,
    child.channel,
  ] as unknown as ({ ref?(): void; unref?(): void } | null)[];
  for (const handle of handles)
    if (hold) handle?.ref?.();
    else handle?.unref?.();
}

function setSpare(child: Child): void {
  spare = child;
  holdProcess(child, false);
  // One that dies while it waits is forgotten, not restarted in a loop: the
  // next job starts its own.
  void child.closed.then(() => {
    if (spare === child) spare = null;
  });
}

function takeChild(entry: string, heapMb: number, env: Env): Child {
  const waiting = spare;
  if (
    waiting &&
    waiting.reason === null &&
    waiting.key === childKey(entry, heapMb, childEnvironment(env))
  ) {
    spare = null;
    holdProcess(waiting, true);
    if (keepSpare) setSpare(startChild(ISOLATED_ENTRY, heapMb, keepSpare));
    return waiting;
  }
  const child = startChild(entry, heapMb, env);
  if (keepSpare && !waiting)
    setSpare(startChild(ISOLATED_ENTRY, ISOLATED_HEAP_MB, keepSpare));
  return child;
}

/**
 * Ask, once, whether a child can start here: the daemon does before it
 * offers any tool that needs one. `false` turns those tools off
 * ({@link isolationAvailable}) until the daemon restarts; there is never a
 * fall back to reading the file in the daemon.
 */
export async function startIsolation(
  options: {
    keepSpare?: boolean;
    env?: Env;
    entry?: string;
    attempts?: number;
    startMs?: number;
  } = {},
): Promise<boolean> {
  await stopIsolation();
  const env = options.env ?? process.env;
  for (let i = 0; i < (options.attempts ?? 3); i++) {
    const child = startChild(
      options.entry ?? ISOLATED_ENTRY,
      ISOLATED_HEAP_MB,
      env,
    );
    if (
      await within(child.ready, options.startMs ?? ISOLATED_START_MS, false)
    ) {
      state = "available";
      if (options.keepSpare) {
        keepSpare = env;
        setSpare(child);
      } else {
        kill(child, "done");
        await child.closed;
      }
      return true;
    }
    kill(child, "broken");
    await child.closed;
  }
  state = "unavailable";
  return false;
}

/** Forget the answer and end the spare. */
export async function stopIsolation(): Promise<void> {
  const child = spare;
  keepSpare = null;
  spare = null;
  state = "unasked";
  if (child) {
    kill(child, "done");
    await child.closed;
  }
}

/**
 * May a tool that reads in a child be offered? After {@link startIsolation},
 * its answer. In a process that never asked (the container's health check,
 * every minute, must not start one), whether the entry file is there.
 */
export function isolationAvailable(): boolean {
  return state === "unasked"
    ? existsSync(ISOLATED_ENTRY)
    : state === "available";
}

/** The waiting spare's pid, for the tests that must see it replaced. */
export function sparePid(): number | null {
  return spare?.process.pid ?? null;
}

/* ------------------------------------------------------------------ *
 *  One job
 * ------------------------------------------------------------------ */

/**
 * Run `request` on `bytes` in a child. Resolves with how it ended; throws
 * only {@link AttemptAbortedError}, when the attempt's signal fired, or an
 * error of the disk (which is ours, and may pass).
 */
export async function runIsolated(
  request: IsolatedRequest,
  bytes: Uint8Array | null,
  options: IsolatedOptions = {},
): Promise<IsolatedOutcome> {
  const { signal } = options;
  const env = options.env ?? process.env;
  throwIfAttemptAborted(signal);
  if (state === "unavailable") return { kind: "crashed" };
  const dir = await mkdtemp(
    path.join(
      env.PDFXYZ_PDF_TEXT_TMPDIR?.trim() || tmpdir(),
      ISOLATED_DIR_PREFIX,
    ),
  );
  let child: Child | undefined;
  let stopWatching = () => {};
  let wall: NodeJS.Timeout | undefined;
  const onAbort = () => {
    if (child) kill(child, "abort");
  };
  try {
    // Before the bytes are written, so a cold child loads meanwhile.
    child = takeChild(
      options.entry ?? ISOLATED_ENTRY,
      options.heapMb ?? ISOLATED_HEAP_MB,
      env,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    if (bytes) await writeFile(path.join(dir, INPUT_FILE), bytes);
    const ready = await within(
      child.ready,
      options.startMs ?? ISOLATED_START_MS,
      false,
    );
    if (!ready) kill(child, "broken");
    else if (child.reason === null) {
      const running = child;
      wall = setTimeout(
        () => kill(running, "timeout"),
        options.wallMs ?? ISOLATED_WALL_MS,
      );
      stopWatching = watchMemory(running, options.rssMb ?? ISOLATED_RSS_MB);
      const line: JobLine = { v: PROTOCOL_VERSION, dir, ...request };
      running.channel.write(`${JSON.stringify(line)}\n`);
    }
    const answer = await child.answer;
    clearTimeout(wall);
    stopWatching();
    // It has said all it may. Ending it here also ends anything it started,
    // so nothing is still writing when the output is read.
    kill(child, "done");
    const { code } = await child.closed;
    const reason = child.reason;
    if (signal?.aborted || reason === "abort") throw new AttemptAbortedError();
    if (reason === "timeout") return { kind: "timeout" };
    if (reason === "memory") return { kind: "memory" };
    if (reason === "broken") return { kind: "crashed" };
    if (answer?.type === "result") {
      if (answer.outputBytes === null)
        return { kind: "result", value: answer.value };
      const output = await readOutput(
        path.join(dir, OUTPUT_FILE),
        answer.outputBytes,
        options.maxOutputBytes ?? Number.POSITIVE_INFINITY,
      );
      return output
        ? { kind: "result", value: answer.value, output }
        : { kind: "crashed" };
    }
    // V8 says so on stderr and aborts; there is no other sign of it.
    if (answer === null && code !== 0 && HEAP_EXHAUSTED.test(child.stderr()))
      return { kind: "memory" };
    return { kind: "crashed" };
  } finally {
    clearTimeout(wall);
    stopWatching();
    signal?.removeEventListener("abort", onAbort);
    if (child) {
      kill(child, "done");
      await child.closed;
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(
      () => {},
    );
  }
}

/** The output, if it is a plain file of exactly the size it was said to be. */
async function readOutput(
  file: string,
  bytes: number,
  max: number,
): Promise<Uint8Array | null> {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size !== bytes || bytes > max) return null;
    return new Uint8Array(await readFile(file));
  } catch {
    return null;
  }
}
