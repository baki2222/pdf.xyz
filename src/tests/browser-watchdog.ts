/**
 * Stops the browsers of a test run that ended without stopping them itself
 * (Ctrl+C, a killed worker, a crash). Windows only: `./tracked-browsers`
 * starts it and tells it over its input, one line each, which browsers run
 * (`+123`) and which are gone (`-123`). Its input closes when the test run is
 * gone, however that happened, and then it cleans up and ends.
 */
import { spawnSync } from "node:child_process";
import { browserProcesses } from "./browser-processes";

const running = new Set<number>();
let rest = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (text: string) => {
  const lines = (rest + text).split("\n");
  rest = lines.pop() ?? "";
  for (const line of lines) {
    const pid = Number(line.slice(1));
    if (line[0] === "+") running.add(pid);
    else running.delete(pid);
  }
});
process.stdin.on("end", () => {
  if (running.size === 0) return;
  const stop = (pid: number) =>
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
    });
  for (const pid of running) stop(pid);
  // Those whose browser went first: Windows still knows who started them.
  for (const { pid, parent } of browserProcesses())
    if (running.has(parent)) stop(pid);
});
