import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runPowerShellJson } from "@/tests/powershell-json";

export interface Running {
  pid: number;
  parent: number;
}

/** Every browser process on this computer, with what started it. */
export function browserProcesses(): Running[] {
  if (process.platform === "win32") {
    const dir = mkdtempSync(path.join(tmpdir(), "pdfxyz-browsers-"));
    try {
      return runPowerShellJson<{ all: Running[] }>(
        "@{ all = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'chrom' } | ForEach-Object { @{ pid = $_.ProcessId; parent = $_.ParentProcessId } }) } | ConvertTo-Json -Depth 3",
        [],
        { dir, name: "list.ps1", timeout: 30_000 },
      ).all;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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
