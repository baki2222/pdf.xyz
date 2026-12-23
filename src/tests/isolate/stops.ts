/**
 * Test entry: a script that starts the spares, ends them, and only then says
 * so. One that exits inside `stopIsolation` exits 0 having said nothing.
 */
import { startIsolation, stopIsolation } from "@/lib/workers/isolate/runner";

void (async () => {
  await startIsolation({ keepSpare: true });
  await stopIsolation();
  console.log("stopped");
})();
