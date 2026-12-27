/**
 * The real launcher for the real-Chromium tests, which leaves nothing behind.
 *
 * On Linux, where the worker runs, stopping the browser ends the processes it
 * started (seen in the worker image, 2026-12-27). On Windows a page that is
 * busy drawing outlives its browser, and keeps its memory: seven of them, 9 GB
 * each, were left on a developer's computer that day. So here the whole tree
 * is stopped, by the browser's number and while the browser still runs, and
 * `browser-watchdog.mjs` does it when the test run itself is killed.
 *
 * `left()` is the check for the end of a test file: the processes that a
 * browser started here had started, and that still run.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  defaultChromiumLaunch,
  type ChromiumLaunch,
} from "@/lib/workers/html-render/native";

const WINDOWS = process.platform === "win32";

interface Running {
  pid: number;
  parent: number;
}

/** Every browser process on this computer, with what started it. */
export function browserProcesses(): Running[] {
  if (WINDOWS) {
    const { stdout, status } = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'chrom' } | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId)\" }",
      ],
      { encoding: "utf8", windowsHide: true },
    );
    if (status !== 0) throw new Error("the processes could not be listed");
    return stdout
      .split("\n")
      .map((line) => line.trim().split(" ").map(Number))
      .flatMap(([pid, parent]) => (pid && parent ? [{ pid, parent }] : []));
  }
  if (process.platform !== "linux") return [];
  return readdirSync("/proc").flatMap((id) => {
    if (!/^\d+$/.test(id)) return [];
    try {
      // "123 (name) S 45 ...": a name may hold brackets, so from the last.
      const stat = readFileSync(`/proc/${id}/stat`, "latin1");
      const [state, parent] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return state !== "Z" && /chrom/i.test(stat)
        ? [{ pid: Number(id), parent: Number(parent) }]
        : [];
    } catch {
      return []; // It ended while we looked.
    }
  });
}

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
        [path.join(process.cwd(), "src/tests/browser-watchdog.mjs")],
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
      for (let look = 0; look < 8; look++) {
        still = browserProcesses()
          .filter(
            ({ pid, parent }) =>
              started.has(pid) || started.has(parent) || children.has(pid),
          )
          .map(({ pid }) => pid);
        if (still.length === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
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
