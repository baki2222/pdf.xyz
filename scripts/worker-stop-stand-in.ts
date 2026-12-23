/**
 * A daemon with one long job and no queue, for the stop proof
 * (`scripts/worker-stop-proof.mjs`). It is started exactly as the worker image
 * starts the real one, with only the file's name changed, and it stops with
 * the real one's code: `createStopSignal` and `createWorkerDaemon`.
 *
 * What it does before it says `job_started`: starts the readers a daemon keeps
 * waiting, and prints one page with the image's Chromium. The job then takes
 * {@link JOB_MS}, prints another page, and ends. At the end it says which
 * ended processes nobody collected.
 *
 * It also makes one orphan itself (a child whose parent is gone), and says
 * whether the container's first process became its parent. Without that, "none
 * left" could mean that none was ever made.
 *
 * Content-free JSON lines; no document, secret, queue or store.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createWorkerDaemon } from "@/lib/workers/daemon";
import {
  createStopSignal,
  listenForStop,
} from "@/lib/workers/daemon/stop-signal";
import { runHtmlToPdf } from "@/lib/workers/html-render/engine";
import { nativeHtmlRenderDeps } from "@/lib/workers/html-render/native";
import { uncollected } from "@/lib/workers/isolate/procfs";
import { startIsolation } from "@/lib/workers/isolate/runner";

/** Longer than a stop needs to arrive, shorter than any platform's grace. */
const JOB_MS = 8_000;
/** How long the first process is given to collect what just ended. */
const COLLECT_MS = 5_000;

const say = (event: string, more: Record<string, unknown> = {}) =>
  process.stdout.write(`${JSON.stringify({ event, ...more })}\n`);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function printsOnePage(): Promise<boolean> {
  const page = new TextEncoder().encode("<!doctype html><p>One page.</p>");
  return (await runHtmlToPdf(page, nativeHtmlRenderDeps())).ok;
}

/** A shell leaves `sleep` behind; the answer is `sleep`'s parent now. */
function orphanParent(): number | null {
  const shell = spawnSync("sh", ["-c", "sleep 2 >/dev/null 2>&1 & echo $!"], {
    encoding: "utf8",
  });
  const status = `/proc/${shell.stdout.trim()}/status`;
  if (!existsSync(status)) return null;
  return Number(/^PPid:\s+(\d+)/m.exec(readFileSync(status, "utf8"))?.[1]);
}

async function main(): Promise<number> {
  const stop = createStopSignal({
    onStop: (signal) => say("shutdown", { signal }),
  });
  listenForStop(stop);
  const isolation = await startIsolation({ keepSpare: true });
  const before = await printsOnePage();
  const orphan = orphanParent();
  let jobs = 0;
  const daemon = createWorkerDaemon({
    executor: {
      async runOnce() {
        if (jobs > 0) return { outcome: "idle" };
        jobs += 1;
        say("job_started", { isolation, printed: before });
        await pause(JOB_MS);
        const printed = await printsOnePage();
        say("job_finished", { printed });
        return { outcome: printed ? "completed" : "failed" };
      },
      drain: async () => [],
    },
    shouldStop: stop.stopping,
    sleep: stop.sleep,
  });
  const { reason, completed } = await daemon.run({ mode: "loop" });

  const until = performance.now() + COLLECT_MS;
  let left = await uncollected();
  while (left.length > 0 && performance.now() < until) {
    await pause(100);
    left = await uncollected();
  }
  say("finished", { reason, completed, orphanParent: orphan, left });
  return completed === 1 ? 0 : 1;
}

process.exitCode = 1;
main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    say("failed", { message: (error as Error).message.split("\n")[0] });
    process.exit(1);
  },
);
