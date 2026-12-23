// @vitest-environment node
/**
 * End-to-end exit-code contract for the worker daemon CLI (`pnpm worker:daemon`,
 * i.e. `scripts/worker-daemon.ts`).
 *
 * The parser and runtime are unit-tested elsewhere; this spawns the REAL CLI in a
 * deliberately unconfigured environment and pins the exit codes an operator's
 * deploy smoke and the container HEALTHCHECK depend on:
 *
 *   0  usage / readiness reported                (`--help`)
 *   2  not configured to run — honest refusal    (`--dry-run-status`, `--once`, `--drain`)
 *   1  usage error                               (bad flag, conflicting modes)
 *
 * It never invokes the bare default (loop) mode without a tick cap — that runs
 * forever; every mode exercised here exits immediately when no queue/storage is
 * configured, or after its one tick. This is
 * the automated form of `scripts/worker-smoke.sh` and proves the daemon fails
 * honestly rather than fabricating work.
 */
import { runWorkerCliSync } from "@/tests/run-worker-cli";
import { describe, expect, it } from "vitest";
import { UNMETERED_MAX_IDLE_SLEEP_MS } from "./backoff";

/**
 * Run `pnpm worker:daemon <args>` with the provider selectors forced empty (so
 * the no-config assertions are deterministic regardless of the ambient env) and
 * return the process exit code. Output is discarded; a spawn failure re-throws so
 * the test surfaces it loudly rather than masquerading as a wrong exit code.
 */
function runDaemon(args: string[], env: Record<string, string> = {}): number {
  try {
    runWorkerCliSync(["-s", "worker:daemon", ...args], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PDFXYZ_STORAGE_PROVIDER: "",
        PDFXYZ_QUEUE_PROVIDER: "",
        PDFXYZ_WORKER_MODE: "",
        ...env,
      },
      stdio: "ignore",
      timeout: 60_000,
    });
    return 0;
  } catch (err) {
    const status = (err as { status?: number | null; signal?: string | null })
      .status;
    if (typeof status === "number") return status;
    // No numeric status → the child was killed by a signal or never spawned.
    throw err;
  }
}

const SPAWN_TIMEOUT_MS = 90_000;

/**
 * The daemon's own `start` line from one tick of a configured `--loop`. The
 * addresses are this machine's discard port, where nothing listens: the tick
 * is an error, no job exists, and nothing leaves the machine.
 */
function startLine(): Record<string, unknown> | undefined {
  const nowhere = "http://127.0.0.1:9";
  const stdout = runWorkerCliSync(
    ["-s", "worker:daemon", "--loop", "--max-ticks=1", "--idle-sleep-ms=0"],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PDFXYZ_WORKER_MODE: "",
        PDFXYZ_WORKER_HEARTBEAT: "",
        PDFXYZ_QUEUE_PROVIDER: "redis",
        PDFXYZ_REDIS_REST_URL: nowhere,
        PDFXYZ_REDIS_REST_TOKEN: "not-a-real-token-for-a-test",
        PDFXYZ_STORAGE_PROVIDER: "s3",
        PDFXYZ_S3_ENDPOINT: "https://127.0.0.1:9",
        PDFXYZ_S3_REGION: "auto",
        PDFXYZ_S3_BUCKET: "nothing",
        PDFXYZ_S3_ACCESS_KEY_ID: "NOTAREALKEY",
        PDFXYZ_S3_SECRET_ACCESS_KEY: "not-a-real-secret-for-a-test",
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: SPAWN_TIMEOUT_MS - 10_000,
    },
  );
  return stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((line) => line.src === "daemon" && line.event === "start");
}

describe("worker daemon CLI — honest no-config exit codes", () => {
  it(
    "exits 0 for --help",
    () => {
      expect(runDaemon(["--help"])).toBe(0);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 2 (not configured) for --dry-run-status with no queue/storage",
    () => {
      expect(runDaemon(["--dry-run-status"])).toBe(2);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 2 for --once instead of fabricating a job",
    () => {
      expect(runDaemon(["--once"])).toBe(2);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 2 for --drain instead of fabricating work",
    () => {
      expect(runDaemon(["--drain"])).toBe(2);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 1 (usage error) for an unknown flag",
    () => {
      expect(runDaemon(["--definitely-not-a-flag"])).toBe(1);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 1 for conflicting modes",
    () => {
      expect(runDaemon(["--once", "--drain"])).toBe(1);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 0 for --check in a default no-config development environment",
    () => {
      expect(runDaemon(["--check"])).toBe(0);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 4 for --check when strict production guardrails are armed",
    () => {
      expect(runDaemon(["--check"], { PDFXYZ_WORKER_STRICT: "true" })).toBe(4);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 0 for offline lifecycle policy generation",
    () => {
      expect(
        runDaemon([
          "--lifecycle-policy",
          "--provider=aws-s3",
          "--key-prefix=pdfxyz",
          "--versioned",
        ]),
      ).toBe(0);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 1 for a malformed option value",
    () => {
      expect(runDaemon(["--drain", "--max-ticks=0"])).toBe(1);
    },
    SPAWN_TIMEOUT_MS,
  );

  // ─── --lifecycle-verify: offline verification against a committed observed doc ───
  // These run the REAL CLI against the content-free example documents an operator
  // would export from their bucket, pinning the ok/not-configured/invalid contract.
  const VERIFIED = "docs/examples/lifecycle/observed-verified.aws-s3.json";
  const DRIFTED = "docs/examples/lifecycle/observed-drift-weaker.aws-s3.json";

  it(
    "exits 2 (unknown) for --lifecycle-verify with no observed document",
    () => {
      expect(
        runDaemon(["--lifecycle-verify", "--provider=aws-s3", "--versioned"]),
      ).toBe(2);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 0 when the observed config matches the generated backstop",
    () => {
      expect(
        runDaemon([
          "--lifecycle-verify",
          "--provider=aws-s3",
          "--versioned",
          `--observed=${VERIFIED}`,
        ]),
      ).toBe(0);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 4 (invalid) when the observed config drifts from the backstop",
    () => {
      expect(
        runDaemon([
          "--lifecycle-verify",
          "--provider=aws-s3",
          "--versioned",
          `--observed=${DRIFTED}`,
        ]),
      ).toBe(4);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    "exits 4 (invalid) when the observed document cannot be read",
    () => {
      expect(
        runDaemon([
          "--lifecycle-verify",
          "--provider=aws-s3",
          "--observed=/this/path/does/not/exist.json",
        ]),
      ).toBe(4);
    },
    SPAWN_TIMEOUT_MS,
  );
});

describe("worker daemon CLI — how long an idle worker lets a job wait", () => {
  it(
    "asks its own broker every second, not every fifteen",
    () => {
      // The loop's default is the long wait, so this is red when the script
      // does not pass the broker's address on.
      expect(startLine()).toMatchObject({
        mode: "loop",
        maxIdleSleepMs: UNMETERED_MAX_IDLE_SLEEP_MS,
      });
    },
    SPAWN_TIMEOUT_MS,
  );
});
