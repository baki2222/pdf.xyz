// @vitest-environment node
/**
 * The process that reads a visitor's PDF, driven with REAL children: a spy on
 * `spawn` proves a call was made, never that a loop was ended.
 *
 * The children are `src/tests/isolate/*.child.ts`: the real runner, leash and
 * protocol around an engine that is slow, greedy or broken on purpose. No
 * PDF that does it is described anywhere in this repository.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { isAlive, waitForExit, waitForPid } from "@/tests/long-child";
import { AttemptAbortedError } from "../attempt-abort";
import { longestStallDuring } from "./capability";
import {
  isolationAvailable,
  ISOLATED_DIR_PREFIX,
  runIsolated,
  sparePid,
  startIsolation,
  stopIsolation,
  type IsolatedOptions,
} from "./runner";

const CHILDREN = path.resolve(__dirname, "../../../tests/isolate");
const BAD = path.join(CHILDREN, "bad.child.ts");
const RAW = path.join(CHILDREN, "raw-line.child.ts");
/** A cold child on a busy machine; each case is bounded by its own limits. */
const SLOW = 60_000;
const linux = process.platform === "linux";
const posix = process.platform !== "win32";

let base: string;
beforeAll(() => {
  base = mkdtempSync(path.join(tmpdir(), "isolate-test-"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));
afterEach(() => stopIsolation());

let serial = 0;
/** A folder for one case, used as the parent of every job folder in it. */
function room() {
  const dir = path.join(base, String(serial++));
  mkdirSync(dir);
  const env = { ...process.env, PDFXYZ_PDF_TEXT_TMPDIR: dir };
  return {
    env,
    note: path.join(dir, "note"),
    /** The job folders left in it: none, after any ending. */
    left: () =>
      readdirSync(dir).filter((name) => name.startsWith(ISOLATED_DIR_PREFIX)),
  };
}

const run = (what: string, options: IsolatedOptions) =>
  runIsolated(
    { task: "count-pages", args: { maxBytes: 1 } },
    new TextEncoder().encode(what),
    { entry: BAD, ...options },
  );

describe("a read that never ends, or never stops growing", () => {
  it(
    "ends as a timeout while this process keeps its timers",
    async () => {
      const { env, note, left } = room();
      let kind = "";
      const stall = await longestStallDuring(async () => {
        kind = (await run(`spin|${note}`, { env, wallMs: 1_500 })).kind;
      });
      expect(kind).toBe("timeout");
      expect(stall).toBeLessThan(1_000);
      expect(isAlive(await waitForPid(note))).toBe(false);
      expect(left()).toEqual([]);
    },
    SLOW,
  );

  it(
    "ends as MEMORY when the heap is spent, and never as time",
    async () => {
      const { env, note, left } = room();
      const outcome = await run(`heap|${note}`, { env, heapMb: 128 });
      expect(outcome).toEqual({ kind: "memory" });
      expect(isAlive(await waitForPid(note))).toBe(false);
      expect(left()).toEqual([]);
    },
    SLOW,
  );

  // The part V8's limit cannot see. Only Linux has the /proc it is read from.
  it.runIf(linux)(
    "ends as memory when the growth is outside V8's heap",
    async () => {
      const { env, note, left } = room();
      const outcome = await run(`off-heap|${note}`, { env, rssMb: 600 });
      expect(outcome).toEqual({ kind: "memory" });
      expect(isAlive(await waitForPid(note))).toBe(false);
      expect(left()).toEqual([]);
    },
    SLOW,
  );
});

describe("a child that breaks", () => {
  it.each(["abort", "exit", "throw", "long-line"])(
    "%s is a crash, which may be retried",
    async (what) => {
      const { env, left } = room();
      expect(await run(what, { env })).toEqual({ kind: "crashed" });
      expect(left()).toEqual([]);
    },
    SLOW,
  );

  it.each(["negative", "wrong-size", "not-json", "other-version"])(
    "one that lies (%s) is a crash",
    async (what) => {
      const { env, left } = room();
      expect(await run(what, { env, entry: RAW, wallMs: 10_000 })).toEqual({
        kind: "crashed",
      });
      expect(left()).toEqual([]);
    },
    SLOW,
  );

  it(
    "control: the same child, telling the truth, is believed",
    async () => {
      const { env } = room();
      const outcome = await run("right-size", { env, entry: RAW });
      expect(outcome).toMatchObject({ kind: "result", value: 1 });
    },
    SLOW,
  );

  it(
    "more bytes than the job may hand back is a crash; as many is a result",
    async () => {
      const { env } = room();
      expect(await run("bytes", { env, maxOutputBytes: 99 })).toEqual({
        kind: "crashed",
      });
      const kept = await run("bytes", { env, maxOutputBytes: 100 });
      expect(kept).toMatchObject({ kind: "result", value: "ok" });
    },
    SLOW,
  );

  it(
    "an output that is a link is not followed",
    async (context) => {
      const { env, note } = room();
      try {
        symlinkSync("nowhere", `${note}-link`);
      } catch {
        // Windows, without the right to make one: nothing here to follow.
        return context.skip();
      }
      expect(await run("link", { env })).toEqual({ kind: "crashed" });
    },
    SLOW,
  );
});

describe("the attempt is over", () => {
  it(
    "an abort ends the child mid-loop and is thrown as an abort",
    async () => {
      const { env, note, left } = room();
      const attempt = new AbortController();
      const job = run(`spin|${note}`, { env, signal: attempt.signal });
      const pid = await waitForPid(note, 40_000);
      attempt.abort();
      await expect(job).rejects.toBeInstanceOf(AttemptAbortedError);
      expect(isAlive(pid)).toBe(false);
      expect(left()).toEqual([]);
    },
    SLOW,
  );

  it("an attempt already over starts nothing and writes nothing", async () => {
    const { env, note, left } = room();
    await expect(
      run(`spin|${note}`, { env, signal: AbortSignal.abort() }),
    ).rejects.toBeInstanceOf(AttemptAbortedError);
    expect(existsSync(note)).toBe(false);
    expect(left()).toEqual([]);
  });
});

/**
 * Windows has no process groups, so a helper outlives the child there. The
 * worker is Linux; these run on it, and in CI.
 */
describe.runIf(posix)("what the child started ends with it", () => {
  const helperOf = (note: string) => waitForPid(`${note}.helper`, 40_000);

  it.each([
    ["grandchild-spin", "timeout"],
    ["grandchild-exit", "crashed"],
    ["grandchild-ok", "result"],
  ])(
    "after %s (%s)",
    async (what, kind) => {
      const { env, note } = room();
      const outcome = await run(`${what}|${note}`, { env, wallMs: 2_000 });
      expect(outcome.kind).toBe(kind);
      expect(await waitForExit(await helperOf(note), 2_000)).toBe(true);
    },
    SLOW,
  );

  it(
    "after an abort",
    async () => {
      const { env, note } = room();
      const attempt = new AbortController();
      const job = run(`grandchild-spin|${note}`, {
        env,
        signal: attempt.signal,
      });
      const helper = await helperOf(note);
      expect(isAlive(helper)).toBe(true);
      attempt.abort();
      await expect(job).rejects.toBeInstanceOf(AttemptAbortedError);
      expect(await waitForExit(helper, 2_000)).toBe(true);
    },
    SLOW,
  );
});

describe("the parent dies", () => {
  it(
    "the child that never yields goes too, with its helper and its folder",
    async () => {
      const { env, note, left } = room();
      const parent = spawn(
        process.execPath,
        ["--import", "tsx", path.join(CHILDREN, "parent.ts"), BAD, note],
        {
          cwd: path.resolve(__dirname, "../../../.."),
          env: env as NodeJS.ProcessEnv,
          stdio: "ignore",
        },
      );
      const child = await waitForPid(note, 40_000);
      const helper = await waitForPid(`${note}.helper`, 40_000);
      expect(isAlive(child)).toBe(true);
      expect(left()).toHaveLength(1);
      // SIGKILL: no handler of the parent's own can be what does it.
      parent.kill("SIGKILL");
      expect(await waitForExit(child, 5_000)).toBe(true);
      expect(await waitForExit(helper, 2_000)).toBe(true);
      // Windows ends a dead parent's child itself, before the leash runs.
      if (posix) expect(left()).toEqual([]);
    },
    SLOW,
  );
});

describe("the spare", () => {
  const ask = (env: IsolatedOptions["env"]) =>
    runIsolated({ task: "probe-env", args: {} }, null, { env });
  const pidOf = (outcome: Awaited<ReturnType<typeof ask>>) =>
    (outcome as { value: { pid: number } }).value.pid;

  it(
    "serves one job, is replaced, and no two jobs share a process",
    async () => {
      const { env } = room();
      expect(await startIsolation({ keepSpare: true, env })).toBe(true);
      const first = sparePid();
      expect(first).not.toBeNull();
      expect(pidOf(await ask(env))).toBe(first);
      const second = sparePid();
      expect(second).not.toBeNull();
      expect(second).not.toBe(first);
      expect(pidOf(await ask(env))).toBe(second);
      expect(isAlive(first!)).toBe(false);
    },
    SLOW,
  );

  it(
    "one that died while it waited is not used",
    async () => {
      const { env } = room();
      await startIsolation({ keepSpare: true, env });
      const dead = sparePid()!;
      process.kill(dead, "SIGKILL");
      await expect.poll(sparePid, { timeout: 5_000 }).toBeNull();
      const pid = pidOf(await ask(env));
      expect(pid).not.toBe(dead);
    },
    SLOW,
  );

  it(
    "ends with stopIsolation",
    async () => {
      const { env } = room();
      await startIsolation({ keepSpare: true, env });
      const pid = sparePid()!;
      await stopIsolation();
      expect(isAlive(pid)).toBe(false);
      expect(sparePid()).toBeNull();
    },
    SLOW,
  );
});

describe("no child can start", () => {
  it(
    "is unavailable, and a job is a crash rather than a read in this process",
    async () => {
      const { env } = room();
      expect(isolationAvailable()).toBe(true);
      const missing = path.join(CHILDREN, "no-such.child.ts");
      expect(await startIsolation({ env, entry: missing, attempts: 2 })).toBe(
        false,
      );
      expect(isolationAvailable()).toBe(false);
      expect(await run("anything", { env })).toEqual({ kind: "crashed" });
    },
    SLOW,
  );
});
