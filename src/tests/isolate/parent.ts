/**
 * Test entry: a stand-in for the daemon, to be killed. It starts one job that
 * never yields, in the entry it is given, and prints nothing.
 */
import path from "node:path";
import { runIsolated } from "@/lib/workers/isolate/runner";

const [entry, note] = process.argv.slice(2);
void runIsolated(
  { task: "count-pages", args: { maxBytes: 1 } },
  new TextEncoder().encode(`grandchild-spin|${note}`),
  { entry: path.resolve(entry!) },
);
