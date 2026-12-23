/**
 * Test entry: a stand-in for the daemon that has used its file descriptors
 * up. Run under a low `ulimit -n`; Linux only. It starts one job with none
 * left, says how it ended, and then runs one with room again.
 */
import { closeSync, openSync } from "node:fs";
import { runIsolated } from "@/lib/workers/isolate/runner";

const job = async () =>
  (await runIsolated({ task: "probe-env", args: {} }, null)).kind;

void (async () => {
  const held: number[] = [];
  try {
    for (;;) held.push(openSync("/dev/null", "r"));
  } catch {
    // Full. Four back, so that what fails is the child's own pipes.
    for (const fd of held.splice(-4)) closeSync(fd);
  }
  const full = await job();
  for (const fd of held) closeSync(fd);
  console.log(`${full} then ${await job()}`);
})();
