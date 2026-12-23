// @vitest-environment node
/**
 * The real daemon, started the way the image starts it (tsx on its source,
 * not the smoke tests' precompiled copy, which has no child entry beside it):
 * a run mode starts a child before it says what it can do, and says whether
 * one could start; a readiness mode, which the container runs every minute,
 * starts none.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../../..");

function daemonLines(...args: string[]): Record<string, unknown>[] {
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", "scripts/worker-daemon.ts", ...args],
    {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 90_000,
      env: {
        ...process.env,
        PDFXYZ_STORAGE_PROVIDER: "",
        PDFXYZ_QUEUE_PROVIDER: "",
        PDFXYZ_WORKER_MODE: "",
        // The start-up proofs run every engine found on PATH, over a minute
        // in the worker image. What they prove is not asked here.
        PATH: path.dirname(process.execPath),
        Path: path.dirname(process.execPath),
      },
    },
  );
  return run.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("the daemon's start", () => {
  it("a run mode starts a child first, and reports it", () => {
    const lines = daemonLines("--once");
    const isolation = lines.findIndex((l) => l.event === "isolation");
    expect(lines[isolation]).toMatchObject({ ready: true });
    expect(typeof lines[isolation]!.plain).toBe("boolean");
    expect(isolation).toBeLessThan(
      lines.findIndex((l) => l.event === "readiness"),
    );
  }, 100_000);

  it("a readiness mode starts none, and still reports the tools", () => {
    const lines = daemonLines("--dry-run-status");
    expect(lines.some((l) => l.event === "readiness")).toBe(true);
    expect(lines.some((l) => l.event === "isolation")).toBe(false);
  }, 100_000);
});
