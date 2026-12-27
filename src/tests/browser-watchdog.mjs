/**
 * Stops the browsers of a test run that ended without stopping them itself
 * (Ctrl+C, a killed worker, a crash). Windows only: `./tracked-browsers`
 * starts it and tells it over its input, one line each, which browsers run
 * (`+123`) and which are gone (`-123`). Its input closes when the test run is
 * gone, however that happened, and then it cleans up and ends.
 *
 * A file of its own that needs nothing but Node: it outlives the run.
 */
import { spawnSync } from "node:child_process";

const running = new Set();
let rest = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (text) => {
  const lines = (rest + text).split("\n");
  rest = lines.pop();
  for (const line of lines) {
    const pid = Number(line.slice(1));
    if (line[0] === "+") running.add(pid);
    else running.delete(pid);
  }
});
process.stdin.on("end", () => {
  if (running.size === 0) return;
  const stop = (pid) =>
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
    });
  for (const pid of running) stop(pid);
  // Those whose browser went first: Windows still knows who started them.
  const { stdout } = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'chrom' } | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId)\" }",
    ],
    { encoding: "utf8", windowsHide: true },
  );
  for (const line of String(stdout).split("\n")) {
    const [pid, parent] = line.trim().split(" ").map(Number);
    if (running.has(parent)) stop(pid);
  }
});
