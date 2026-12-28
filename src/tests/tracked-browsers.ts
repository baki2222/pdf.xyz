/**
 * The real launcher for the real-Chromium tests, which leaves nothing behind.
 *
 * On Linux, where the worker runs, stopping the browser ends the processes it
 * started (seen in the worker image, 2026-12-27). On Windows a page that is
 * busy drawing outlives its browser, and keeps its memory: seven of them, 9 GB
 * each, were left on a developer's computer that day. So here the whole tree
 * is stopped, by the browser's number and while the browser still runs, and
 * `browser-watchdog.ts` does it when the test run itself is killed.
 *
 * `left()` is the check for the end of a test file: the processes that a
 * browser started here had started, and that still run.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { vi } from "vitest";
import {
  defaultChromiumLaunch,
  type ChromiumLaunch,
} from "@/lib/workers/html-render/native";
import { browserProcesses, type Running } from "./browser-processes";

const WINDOWS = process.platform === "win32";

const under = (all: readonly Running[], pid: number): number[] =>
  all
    .filter((p) => p.parent === pid)
    .flatMap((p) => [p.pid, ...under(all, p.pid)]);

export interface TrackedBrowsers {
  launch: ChromiumLaunch;
  /** How many were started: an empty `left()` says nothing about none. */
  started: () => number;
  /**
   * What still runs of the browsers started here, a moment after the last.
   * It is stopped then, so a test that fails on it leaves nothing either.
   */
  left: () => Promise<number[]>;
}

export function trackedBrowsers(): TrackedBrowsers {
  const started = new Set<number>();
  /** Linux: a process whose browser is gone no longer says who started it. */
  const children = new Set<number>();
  let watchdog: ChildProcess | undefined;
  const tell = (line: string) => {
    if (!WINDOWS) return;
    if (!watchdog) {
      watchdog = spawn(
        process.execPath,
        ["--import", "tsx", "src/tests/browser-watchdog.ts"],
        {
          stdio: ["pipe", "ignore", "ignore"],
          detached: true,
          windowsHide: true,
        },
      );
      watchdog.unref();
      (watchdog.stdin as unknown as { unref?: () => void }).unref?.();
    }
    watchdog.stdin!.write(`${line}\n`);
  };
  const launch: ChromiumLaunch = (command, args, { signal, ...options }) => {
    // Without the signal: Node would stop the browser alone, and the runner
    // calls `kill` on an abort too.
    void signal;
    const proc = defaultChromiumLaunch(command, args, options);
    const { pid } = proc;
    if (pid === undefined) return proc;
    started.add(pid);
    tell(`+${pid}`);
    return {
      ...proc,
      kill: () => {
        if (WINDOWS)
          spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
            windowsHide: true,
          });
        else
          for (const child of under(browserProcesses(), pid))
            children.add(child);
        proc.kill();
        tell(`-${pid}`);
      },
    };
  };
  return {
    launch,
    started: () => started.size,
    left: async () => {
      let still: number[] = [];
      await vi
        .waitFor(
          () => {
            still = browserProcesses()
              .filter(
                ({ pid, parent }) =>
                  started.has(pid) || started.has(parent) || children.has(pid),
              )
              .map(({ pid }) => pid);
            if (still.length > 0) throw new Error("still running");
          },
          { timeout: 10_000, interval: 250 },
        )
        .catch(() => {});
      // Reported, and not left there either.
      for (const pid of still)
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // It ended after all.
        }
      return still;
    },
  };
}
