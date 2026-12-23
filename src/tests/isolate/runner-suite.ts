/**
 * The process that reads a visitor's PDF, driven with REAL children: a spy on
 * `spawn` proves a call was made, never that a loop was ended.
 *
 * The children are `src/tests/isolate/*.child.ts`: the real runner, leash and
 * protocol around an engine that is slow, greedy or broken on purpose. No
 * PDF that does it is described anywhere in this repository.
 *
 * Run twice, by `runner.test.ts` on children started through tsx, and by
 * `runner.plain.test.ts` on the plain JavaScript files made from the same
 * sources, which is how the image starts them: every limit, kill and refusal
 * has to hold for both.
 */
import { spawn, spawnSync } from "node:child_process";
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
import { AttemptAbortedError } from "@/lib/workers/attempt-abort";
import { longestStallDuring } from "@/lib/workers/isolate/capability";
import {
  folderPrefix,
  isolationAvailable,
  ISOLATED_DIR_PREFIX,
  runIsolated,
  sparesKept,
  startIsolation,
  stopIsolation,
  type IsolatedOptions,
  waitingSpares,
} from "@/lib/workers/isolate/runner";
import {
  SPARE_CHILDREN,
  SPARE_CHILDREN_FROM_SOURCE,
  type Preload,
} from "@/lib/workers/isolate/limits";
import { OUTPUT_FILE, preloadFor } from "@/lib/workers/isolate/protocol";

const ROOT = path.resolve(__dirname, "../../..");
const CHILDREN = __dirname;
/** A cold child on a busy machine; each case is bounded by its own limits. */
const SLOW = 60_000;
const linux = process.platform === "linux";
const posix = process.platform !== "win32";

/** The entry files the cases start, made before the first of them. */
export interface SuiteEntries {
  /** `src/tests/isolate/bad.child.ts`. */
  bad: string;
  raw: string;
  /** The real child's. */
  entry: string;
}

export function runnerSuite(entries: () => SuiteEntries): void {
  let BAD: string, RAW: string, entry: string;
  beforeAll(() => {
    ({ bad: BAD, raw: RAW, entry } = entries());
  }, 60_000);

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

    it.runIf(linux)(
      "ends as memory when the growth is in a process it started",
      async () => {
        const { env, left } = room();
        const outcome = await run("helper-off-heap", { env, rssMb: 600 });
        expect(outcome).toEqual({ kind: "memory" });
        expect(left()).toEqual([]);
      },
      SLOW,
    );
  });

  describe("this process's own trouble", () => {
    it(
      "a folder that cannot be made is a crash, not a throw",
      async () => {
        const env = {
          ...process.env,
          PDFXYZ_PDF_TEXT_TMPDIR: path.join(base, "not", "there"),
        };
        expect(await run("bytes", { env })).toEqual({ kind: "crashed" });
      },
      SLOW,
    );

    it.runIf(linux)(
      "with no file descriptor left a job is a crash, and this process lives",
      () => {
        const seen = spawnSync(
          "sh",
          [
            "-c",
            'ulimit -n 400; exec "$0" --import tsx "$1"',
            process.execPath,
            path.join(CHILDREN, "full.ts"),
          ],
          { cwd: ROOT, encoding: "utf8", timeout: 50_000 },
        );
        expect(seen.stdout).toBe("crashed then result\n");
        expect(seen.status).toBe(0);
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

  describe.runIf(linux)("a helper that is still there at the end", () => {
    // Handed to the container's first process instead, it would stay in the
    // process table until the container restarts.
    it(
      "is collected by the child before the child is ended",
      async () => {
        const { env, note } = room();
        const outcome = await run(`helper-seen|${note}`, { env });
        expect(outcome.kind).toBe("result");
        expect(existsSync(`${note}.seen`)).toBe(true);
      },
      SLOW,
    );

    it(
      "does not hold the job when it has left the group with a pipe",
      async () => {
        const { env, note } = room();
        const outcome = await run(`escaped|${note}`, { env });
        expect(outcome.kind).toBe("result");
        // It is out of reach and still there: the job did not wait for it.
        const helper = await waitForPid(`${note}.helper`);
        expect(isAlive(helper)).toBe(true);
        process.kill(helper, "SIGKILL");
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
            cwd: ROOT,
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

  describe.runIf(posix)("the parent dies before the job runs, or after", () => {
    it(
      "the child removes the folder when it has loaded",
      async () => {
        const { env, note, left } = room();
        const parent = spawn(
          process.execPath,
          ["--import", "tsx", path.join(CHILDREN, "parent.ts"), BAD, note],
          { cwd: ROOT, env: env as NodeJS.ProcessEnv, stdio: "ignore" },
        );
        await expect
          .poll(() => left().length, { timeout: 40_000, interval: 5 })
          .toBe(1);
        parent.kill("SIGKILL");
        // The child was still loading: the engine never ran.
        expect(existsSync(note)).toBe(false);
        await expect.poll(left, { timeout: 20_000 }).toEqual([]);
        expect(existsSync(note)).toBe(false);
      },
      SLOW,
    );

    it(
      "or while it writes its output",
      async () => {
        const { env, note, left } = room();
        const dir = env.PDFXYZ_PDF_TEXT_TMPDIR;
        const parent = spawn(
          process.execPath,
          [
            "--import",
            "tsx",
            path.join(CHILDREN, "parent.ts"),
            BAD,
            note,
            "bytes-slow",
          ],
          { cwd: ROOT, env: env as NodeJS.ProcessEnv, stdio: "ignore" },
        );
        await expect
          .poll(
            () =>
              left().some((name) =>
                existsSync(path.join(dir, name, OUTPUT_FILE)),
              ),
            { timeout: 40_000, interval: 1 },
          )
          .toBe(true);
        parent.kill("SIGKILL");
        expect(await waitForExit(await waitForPid(note), 5_000)).toBe(true);
        expect(left()).toEqual([]);
      },
      SLOW,
    );

    it(
      "one that no child knew of goes when the next daemon starts",
      async () => {
        const { env, left } = room();
        const dir = env.PDFXYZ_PDF_TEXT_TMPDIR;
        const used = `${folderPrefix()}inuse`;
        mkdirSync(path.join(dir, used));
        mkdirSync(path.join(dir, `${ISOLATED_DIR_PREFIX}4194305.7-left`));
        await startIsolation({ env });
        expect(left()).toEqual([used]);
      },
      SLOW,
    );
  });

  describe("the spares", () => {
    const ask = (env: IsolatedOptions["env"]) =>
      runIsolated({ task: "probe-env", args: {} }, null, { env });
    const sparePids = () => waitingSpares().map((one) => one.pid);
    const pidOf = (outcome: Awaited<ReturnType<typeof ask>>) =>
      (outcome as { value: { pid: number } }).value.pid;

    /** Every spare started and loaded, of each kind as many as are kept. */
    const settled = () =>
      expect
        .poll(
          () => {
            const loaded = waitingSpares().filter((one) => one.loaded);
            const of = (kind: Preload) =>
              loaded.filter((one) => one.preload === kind).length;
            return { "pdf-lib": of("pdf-lib"), pdfjs: of("pdfjs") };
          },
          { timeout: 30_000 },
        )
        .toEqual(sparesKept());

    it(
      "each serves one job, is replaced, and no two jobs share a process",
      async () => {
        const { env } = room();
        expect(await startIsolation({ keepSpare: true, env, entry })).toBe(
          true,
        );
        expect(sparesKept()).toBe(
          entry.endsWith(".mjs") ? SPARE_CHILDREN : SPARE_CHILDREN_FROM_SOURCE,
        );
        await settled();
        const first = sparePids();
        // One after the other with no pause: OCR first's three, or a batch.
        const served: number[] = [];
        for (const _ of first) served.push(pidOf(await ask(env)));
        expect(new Set(served).size).toBe(first.length);
        expect(first).toContain(served[0]);
        expect(served.filter(isAlive)).toEqual([]);
        await settled();
        expect(sparePids().filter((pid) => served.includes(pid))).toEqual([]);
      },
      SLOW,
    );

    it(
      "a job takes the kind it needs, and the other kind before a new start",
      async () => {
        const { env } = room();
        await startIsolation({ keepSpare: true, env, entry });
        await settled();
        const before = waitingSpares();
        const of = (kind: Preload) =>
          before.filter((one) => one.preload === kind).map((one) => one.pid);
        // Refused, not read: what is asked is which process it was given.
        const word = () =>
          runIsolated(
            {
              task: "office-export",
              args: { tool: "pdf-to-word", sheetPerPage: false },
            },
            new Uint8Array(4),
            { env },
          );
        expect(preloadFor({ task: "probe-env", args: {} })).toBe("pdf-lib");
        expect(of("pdf-lib")).toContain(pidOf(await ask(env)));
        // Together, so no replacement is loaded before they have chosen.
        const words = of("pdfjs").map(word);
        expect(sparePids().filter((pid) => of("pdfjs").includes(pid))).toEqual(
          [],
        );
        const third = word();
        const left = sparePids().filter((pid) => of("pdf-lib").includes(pid));
        expect(left).toHaveLength(sparesKept()["pdf-lib"] - 2);
        for (const run of [...words, third])
          expect((await run).kind).toBe("result");
      },
      SLOW,
    );

    it(
      "one that died while it waited is not used",
      async () => {
        const { env } = room();
        await startIsolation({ keepSpare: true, env, entry });
        await settled();
        const [dead, next] = waitingSpares()
          .filter((one) => one.preload === "pdf-lib")
          .map((one) => one.pid);
        process.kill(dead!, "SIGKILL");
        await expect.poll(sparePids, { timeout: 5_000 }).not.toContain(dead);
        expect(pidOf(await ask(env))).toBe(next);
        await settled();
      },
      SLOW,
    );

    it(
      "end with stopIsolation",
      async () => {
        const { env } = room();
        await startIsolation({ keepSpare: true, env, entry });
        const waiting = sparePids();
        expect(waiting.length).toBeGreaterThan(1);
        await stopIsolation();
        expect(waiting.filter(isAlive)).toEqual([]);
        expect(sparePids()).toEqual([]);
      },
      SLOW,
    );

    it(
      "a script that ends them goes on to its last line",
      () => {
        const seen = spawnSync(
          process.execPath,
          ["--import", "tsx", path.join(CHILDREN, "stops.ts")],
          { cwd: ROOT, encoding: "utf8", timeout: 50_000 },
        );
        expect(seen.stdout).toBe("stopped\n");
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
}
