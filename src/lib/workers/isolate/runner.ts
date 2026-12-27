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
 * is gone, on every path. A daemon killed between a child's death at a limit
 * and that removal leaves it, and the next daemon removes it as it starts ({@link sweepAbandonedFolders}). Nor is an ended process left in the
 * table: {@link retire} lets the child collect its helpers first.
 */
import { ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants, existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  rm,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AttemptAbortedError, throwIfAttemptAborted } from "../attempt-abort";
import { entryToStart } from "./bundle";
import { childEnvironment } from "./env";
import {
  ISOLATED_HEAP_MB,
  ISOLATED_RSS_MB,
  ISOLATED_START_MS,
  ISOLATED_WALL_MS,
  MAX_RESULT_LINE_BYTES,
  PIPE_GRACE_MS,
  RETIRE_MS,
  RSS_POLL_MS,
  SPARE_CHILDREN,
  SPARE_CHILDREN_FROM_SOURCE,
  SPARES_LOADING_AT_ONCE,
  STDERR_TAIL_BYTES,
  type Preload,
} from "./limits";
import { helpersOf, residentMb, startedAt } from "./procfs";
import {
  inputFile,
  MAX_JOB_LINE_BYTES,
  OUTPUT_FILE,
  parseChildLine,
  preloadFor,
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

/** The entry every child is started from, chosen once ({@link currentEntry}). */
let chosenEntry: string | null = null;

const currentEntry = () =>
  (chosenEntry ??= entryToStart(ISOLATED_ENTRY, APP_ROOT));

/** Is it a plain file, started without the TypeScript loader? */
const isPlain = (entry: string) => entry.endsWith(".mjs");
/** Do the children start from the plain file? For the log and the proof. */
export const startsPlain = () => isPlain(currentEntry());

/** How many loaded children wait here, of each kind. */
export const sparesKept = () =>
  startsPlain() ? SPARE_CHILDREN : SPARE_CHILDREN_FROM_SOURCE;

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
  /** For the start and the job together, however long each may take alone. */
  totalMs?: number;
  heapMb?: number;
  rssMb?: number;
  /** Tests: an entry whose engine is slow, greedy or broken on purpose. */
  entry?: string;
}

type KillReason = "done" | "abort" | "timeout" | "memory" | "broken";

interface Child {
  readonly process: ChildProcess;
  /** Null when it could not be started at all. */
  readonly channel: Duplex | null;
  readonly key: string;
  readonly preload: Preload;
  /** It said it is ready. */
  loaded: boolean;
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

const hasEnded = (child: Child) =>
  child.process.exitCode !== null || child.process.signalCode !== null;

/**
 * End a child whose helpers may still run: the helpers first, while the child
 * is there to collect them. A process whose parent died before it is handed
 * to the container's first process. The worker image's collects it; one that
 * does not (pnpm was the first until 2026-12-23) would leave it in the process
 * table until the container restarts, so this does not count on it. A child
 * that never yields cannot collect either, so this waits {@link RETIRE_MS} at
 * most.
 */
async function retire(child: Child, reason: KillReason): Promise<void> {
  child.reason ??= reason;
  const { pid } = child.process;
  const until = performance.now() + RETIRE_MS;
  while (pid !== undefined && !hasEnded(child) && performance.now() < until) {
    const helpers = await helpersOf(pid);
    if (helpers.length === 0) break;
    for (const helper of helpers)
      try {
        process.kill(helper, "SIGKILL");
      } catch {
        // It ended meanwhile.
      }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  kill(child, reason);
}

/** The parts of a child's identity that decide whether a spare will do. */
function childKey(entry: string, heapMb: number, env: Record<string, string>) {
  return JSON.stringify([entry, heapMb, env]);
}

/**
 * Start a child. It never throws: a machine out of memory, processes or file
 * descriptors gives a child that has already ended, like any other crash.
 */
function startChild(
  entry: string,
  heapMb: number,
  from: Env,
  preload: Preload,
): Child {
  const env = childEnvironment(from);
  const stop = new AbortController();
  let proc: ChildProcess;
  try {
    proc = spawnChild(entry, heapMb, env, preload, stop.signal);
  } catch {
    proc = new ChildProcess();
  }
  return followChild(proc, childKey(entry, heapMb, env), preload, stop);
}

function spawnChild(
  entry: string,
  heapMb: number,
  env: Record<string, string>,
  preload: Preload,
  signal: AbortSignal,
): ChildProcess {
  const loader = isPlain(entry)
    ? []
    : ["--import", "tsx", "--import", pathToFileURL(NATIVE_MODULES).href];
  return spawn(
    process.execPath,
    [`--max-old-space-size=${heapMb}`, ...loader, entry, preload],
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
      signal,
      killSignal: "SIGKILL",
    },
  );
}

/** Read what a child says and how it ends. */
function followChild(
  proc: ChildProcess,
  key: string,
  preload: Preload,
  stop: AbortController,
): Child {
  // Out of file descriptors, Node makes no pipes and there is no `stdio`.
  const channel = (proc.stdio?.[3] ?? null) as Duplex | null;

  let tail = "";
  proc.stderr?.setEncoding("utf8");
  proc.stderr?.on("data", (chunk: string) => {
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
    key,
    preload,
    loaded: false,
    reason: null,
    stop,
    ready: new Promise((resolve) => (sayReady = resolve)),
    answer: new Promise((resolve) => (sayAnswer = resolve)),
    closed: new Promise((resolve) => (sayClosed = resolve)),
    stderr: () => tail,
  };

  let text = "";
  channel?.setEncoding("utf8");
  channel?.on("data", (chunk: string) => {
    text += chunk;
    if (text.length > MAX_RESULT_LINE_BYTES) return kill(child, "broken");
    for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n")) {
      const line = parseChildLine(text.slice(0, end));
      text = text.slice(end + 1);
      if (line === null) return kill(child, "broken");
      if (line.type === "ready") {
        child.loaded = true;
        sayReady(true);
      } else sayAnswer(line);
    }
  });

  const ended = (code: number | null) => {
    sayReady(false);
    sayAnswer(null);
    sayClosed({ code });
  };
  // Spawning failed, or our own `stop` ended it. Without a listener the
  // first would end the daemon.
  proc.on("error", () => {});
  // It never started: nothing below will be told so.
  if (proc.pid === undefined) {
    child.reason = "broken";
    ended(null);
    return child;
  }
  proc.on("exit", (code) => {
    // A child that crashed leaves what it started running.
    kill(child, "done");
    // `close` waits for everyone who holds the pipes, and a process that left
    // the group may hold them for ever. What the child itself wrote is read
    // well inside this.
    const late = setTimeout(() => {
      for (const stream of [proc.stdin, proc.stderr, channel])
        stream?.destroy();
      ended(code);
    }, PIPE_GRACE_MS);
    proc.on("close", () => clearTimeout(late));
  });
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

/**
 * Kill `child` when it and its helpers are above `rssMb` together, twice in a
 * row: a helper being started is counted with its parent's whole memory for
 * an instant.
 */
function watchMemory(child: Child, rssMb: number): () => void {
  const pid = child.process.pid!;
  const over = async () =>
    (await residentMb([pid, ...(await helpersOf(pid))])) > rssMb;
  const timer = setInterval(() => {
    void over().then(async (first) => {
      if (!first) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (await over()) kill(child, "memory");
    });
  }, RSS_POLL_MS);
  return () => clearInterval(timer);
}

const HEAP_EXHAUSTED =
  /JavaScript heap out of memory|Allocation failed - process out of memory/;

/* ------------------------------------------------------------------ *
 *  The warm spares, and whether a child can start here at all
 * ------------------------------------------------------------------ */

/**
 * Children started and loaded before they are needed ({@link sparesKept}),
 * the longest waiting first. A spare serves ONE job like any other child.
 *
 * Off unless the daemon asks for it (`startIsolation`), so a script or a
 * test that runs one job exits when the job is done.
 */
let keepSpare: Env | null = null;
let spares: Child[] = [];
/** Spares that have not said they are ready, taken by a job or not. */
let loading = 0;
/** The kind the last job wanted: a batch wants the same again. */
let wanted: Preload = "pdf-lib";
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

function addSpare(child: Child): void {
  spares.push(child);
  holdProcess(child, false);
  // One that dies while it waits is forgotten, not restarted in a loop: the
  // next job makes up the number.
  void child.closed.then(() => {
    spares = spares.filter((other) => other !== child);
  });
}

/** The kind of spare to start next, or none when all are there. */
function missingSpare(): Preload | undefined {
  const kinds: Preload[] =
    wanted === "pdfjs" ? ["pdfjs", "pdf-lib"] : ["pdf-lib", "pdfjs"];
  return kinds.find(
    (kind) =>
      spares.filter((spare) => spare.preload === kind).length <
      sparesKept()[kind],
  );
}

function fillSpares(): void {
  while (keepSpare && loading < SPARES_LOADING_AT_ONCE) {
    const kind = missingSpare();
    if (kind === undefined) return;
    const child = startChild(currentEntry(), ISOLATED_HEAP_MB, keepSpare, kind);
    addSpare(child);
    loading += 1;
    void child.ready.then((ready) => {
      loading -= 1;
      // Not after a failure: that would be a loop.
      if (ready) fillSpares();
    });
  }
}

/**
 * The child for a job: a loaded one of its kind; else a loaded one of the
 * other, which loads the rest during the job in less time than a start; else
 * one still loading; else a new one.
 */
function takeChild(
  entry: string,
  heapMb: number,
  env: Env,
  preload: Preload,
): Child {
  const key = childKey(entry, heapMb, childEnvironment(env));
  const rank = (spare: Child) =>
    (spare.loaded ? 0 : 2) + (spare.preload === preload ? 0 : 1);
  // The sort keeps the longest waiting first among equals.
  const [waiting] = spares
    .filter((spare) => spare.reason === null && spare.key === key)
    .sort((a, b) => rank(a) - rank(b));
  if (waiting) {
    spares = spares.filter((spare) => spare !== waiting);
    holdProcess(waiting, true);
  }
  const child = waiting ?? startChild(entry, heapMb, env, preload);
  wanted = preload;
  fillSpares();
  return child;
}

/**
 * The folder's name begins with the process that made it, so that one left by
 * a daemon that was killed can be told from one in use.
 */
export function folderPrefix(): string {
  return `${ISOLATED_DIR_PREFIX}${process.pid}.${startedAt(process.pid) ?? 0}-`;
}

const folderParent = (env: Env) =>
  env.PDFXYZ_PDF_TEXT_TMPDIR?.trim() || tmpdir();

/** Remove the job folders whose daemon is gone. Asked as a daemon starts. */
async function sweepAbandonedFolders(parent: string): Promise<void> {
  const names = await readdir(parent).catch(() => []);
  for (const name of names) {
    if (!name.startsWith(ISOLATED_DIR_PREFIX)) continue;
    const owner = /^(\d+)\.(\d+)-/.exec(name.slice(ISOLATED_DIR_PREFIX.length));
    if (owner && isRunning(Number(owner[1]), owner[2]!)) continue;
    await removeFolder(path.join(parent, name));
  }
}

function isRunning(pid: number, started: string): boolean {
  if (process.platform === "linux") return startedAt(pid) === started;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const removeFolder = (dir: string) =>
  rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});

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
  chosenEntry = options.entry ?? null;
  const env = options.env ?? process.env;
  await sweepAbandonedFolders(folderParent(env));
  for (let i = 0; i < (options.attempts ?? 3); i++) {
    const child = startChild(currentEntry(), ISOLATED_HEAP_MB, env, "pdf-lib");
    if (
      await within(child.ready, options.startMs ?? ISOLATED_START_MS, false)
    ) {
      state = "available";
      if (options.keepSpare) {
        keepSpare = env;
        addSpare(child);
        fillSpares();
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

/** Forget the answer and end the spares. */
export async function stopIsolation(): Promise<void> {
  const waiting = spares;
  keepSpare = null;
  chosenEntry = null;
  spares = [];
  state = "unasked";
  for (const child of waiting) {
    // Or nothing keeps this process alive, and it exits 0 inside the wait.
    holdProcess(child, true);
    kill(child, "done");
  }
  await Promise.all(waiting.map((child) => child.closed));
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

/** The waiting spares, for the proof and the tests that see them replaced. */
export function waitingSpares(): {
  pid: number;
  preload: Preload;
  loaded: boolean;
}[] {
  return spares.map(({ process, preload, loaded }) => ({
    pid: process.pid ?? 0,
    preload,
    loaded,
  }));
}

/* ------------------------------------------------------------------ *
 *  One job
 * ------------------------------------------------------------------ */

/**
 * Run `request` on `bytes` (one file, or several) in a child. Resolves with how it ended; throws
 * only {@link AttemptAbortedError}, when the attempt's signal fired. A full
 * disk is a crash like another: ours, and it may pass.
 */
export async function runIsolated(
  request: IsolatedRequest,
  bytes: Uint8Array | readonly Uint8Array[] | null,
  options: IsolatedOptions = {},
): Promise<IsolatedOutcome> {
  const { signal } = options;
  const env = options.env ?? process.env;
  const until = performance.now() + (options.totalMs ?? Infinity);
  const atMost = (ms: number) =>
    Math.min(ms, Math.max(0, until - performance.now()));
  throwIfAttemptAborted(signal);
  if (state === "unavailable") return { kind: "crashed" };
  let dir: string | undefined;
  let child: Child | undefined;
  let file: FileHandle | null = null;
  let stopWatching = () => {};
  let wall: NodeJS.Timeout | undefined;
  const onAbort = () => {
    if (child) void retire(child, "abort");
  };
  try {
    // Before the bytes are written, so a cold child loads meanwhile.
    child = takeChild(
      options.entry ?? currentEntry(),
      options.heapMb ?? ISOLATED_HEAP_MB,
      env,
      preloadFor(request),
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    const name = `${folderPrefix()}${randomBytes(3).toString("hex")}`;
    dir = path.join(folderParent(env), name);
    // Told before it is made: whenever this process dies, the child removes
    // the folder, even a child that is still loading.
    child.process.stdin?.write(`${dir}\n`);
    await mkdir(dir, { mode: 0o700 });
    const files = bytes instanceof Uint8Array ? [bytes] : (bytes ?? []);
    for (const [n, content] of files.entries())
      await writeFile(path.join(dir, inputFile(n)), content);
    const job: JobLine = { v: PROTOCOL_VERSION, dir, ...request };
    const line = `${JSON.stringify(job)}\n`;
    if (Buffer.byteLength(line) > MAX_JOB_LINE_BYTES)
      return { kind: "crashed" };
    const ready = await within(
      child.ready,
      atMost(options.startMs ?? ISOLATED_START_MS),
      false,
    );
    if (!ready) kill(child, "broken");
    else if (child.reason === null) {
      const running = child;
      wall = setTimeout(
        () => void retire(running, "timeout"),
        atMost(options.wallMs ?? ISOLATED_WALL_MS),
      );
      stopWatching = watchMemory(running, options.rssMb ?? ISOLATED_RSS_MB);
      running.channel?.write(line);
    }
    const answer = await child.answer;
    clearTimeout(wall);
    stopWatching();
    if (answer) {
      if (answer.type === "result" && answer.outputBytes !== null)
        file = await openOutput(dir);
      // While the child is there to do it if this process dies now. The open
      // file is still read below; Windows refuses, and it is done at the end.
      if (process.platform !== "win32") await removeFolder(dir);
    }
    // It has said all it may. Ending it here also ends anything it started,
    // so nothing is still writing when the output is read.
    await retire(child, "done");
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
        file,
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
  } catch {
    // Nothing above throws but the disk, and an abort.
    if (signal?.aborted || child?.reason === "abort")
      throw new AttemptAbortedError();
    return { kind: "crashed" };
  } finally {
    clearTimeout(wall);
    stopWatching();
    signal?.removeEventListener("abort", onAbort);
    if (child) {
      kill(child, "done");
      await child.closed;
    }
    await file?.close().catch(() => {});
    if (dir) await removeFolder(dir);
  }
}

/** The output, opened, if it is a plain file and not a link to another. */
async function openOutput(dir: string): Promise<FileHandle | null> {
  const name = path.join(dir, OUTPUT_FILE);
  try {
    if (!(await lstat(name)).isFile()) return null;
    // Neither flag exists on Windows, where the line above is the only one.
    // Without blocking: opening a named pipe would otherwise wait for ever.
    return await open(
      name,
      constants.O_RDONLY |
        (constants.O_NOFOLLOW ?? 0) |
        (constants.O_NONBLOCK ?? 0),
    );
  } catch {
    return null;
  }
}

/** Its bytes, if it is exactly the size it was said to be. */
async function readOutput(
  file: FileHandle | null,
  bytes: number,
  max: number,
): Promise<Uint8Array | null> {
  try {
    const stat = await file?.stat();
    if (!file || !stat?.isFile() || stat.size !== bytes || bytes > max)
      return null;
    return new Uint8Array(await file.readFile());
  } catch {
    return null;
  }
}
