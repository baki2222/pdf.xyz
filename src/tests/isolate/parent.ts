/**
 * Test entry: a stand-in for the daemon, to be killed. It starts one job in
 * the entry it is given, one that never yields unless told another, and prints
 * nothing.
 */
import path from "node:path";
import { runIsolated } from "@/lib/workers/isolate/runner";

const [entry, note, what = "grandchild-spin"] = process.argv.slice(2);
void runIsolated(
  { task: "count-pages", args: { maxBytes: 1 } },
  new TextEncoder().encode(`${what}|${note}`),
  { entry: path.resolve(entry!) },
);
