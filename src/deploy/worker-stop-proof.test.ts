// @vitest-environment node
/**
 * The in-image stop proof runs, stops the daemon's own code, and says no when
 * a stop goes wrong. Docker is not available here, so the stop itself is CI's
 * (`.github/workflows/container.yml`); everything up to it is pinned below,
 * on logs recorded from real containers of the worker image on 2026-12-23.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  events,
  GRACE_S,
  judge,
  standInCommand,
} from "../../scripts/worker-stop-proof.mjs";
import { DAEMON_SCRIPT, workerCommand } from "@/tests/worker-command";

const read = (rel: string) =>
  readFileSync(path.join(process.cwd(), rel), "utf8");
const lines = (...said: Record<string, unknown>[]) =>
  said.map((one) => JSON.stringify(one)).join("\n");

const STARTED = { event: "job_started", isolation: true, printed: true };
const SHUTDOWN = { event: "shutdown", signal: "SIGTERM" };
const DONE = { event: "job_finished", printed: true };
const END = {
  event: "finished",
  reason: "stopped",
  completed: 1,
  orphanParent: 1,
  left: [] as string[],
};

describe("the verdict on a stop", () => {
  it("is good only for a job that finished after the signal, status 0", () => {
    const log = lines(STARTED, SHUTDOWN, DONE, END);
    expect(judge({ log, exitCode: 0 })).toEqual([]);
    expect(judge({ log: `noise\n${log}\n{broken`, exitCode: 0 })).toEqual([]);
    expect(judge({ log, exitCode: 137 })).toEqual([
      "the container's exit status is 137, not 0",
    ]);
  });

  it("names each way a stop goes wrong", () => {
    // What the old start command did.
    expect(judge({ log: lines(STARTED, SHUTDOWN), exitCode: 1 })).toEqual([
      "the job did not finish after the stop",
      "the daemon did not end by itself",
      "the container's exit status is 1, not 0",
    ]);
    // Killed before it was heard, or never passed on.
    expect(judge({ log: lines(STARTED), exitCode: 137 })[0]).toMatch(
      /never reached the daemon/,
    );
    // Stopped too late: it proves nothing about the job.
    expect(
      judge({ log: lines(STARTED, DONE, SHUTDOWN, END), exitCode: 0 }),
    ).toEqual(["the job did not finish after the stop"]);
    expect(judge({ log: "", exitCode: 0 })).toEqual(["the job never began"]);
    expect(
      judge({
        log: lines(STARTED, SHUTDOWN, DONE, { ...END, completed: 0 }),
        exitCode: 0,
      })[0],
    ).toMatch(/0 job\(s\) done/);
    expect(
      judge({
        log: lines({ ...STARTED, printed: false }, SHUTDOWN, DONE, END),
        exitCode: 0,
      })[0],
    ).toMatch(/could not start/);
  });

  it("counts what was left, and only where something could have been", () => {
    const left = ["104 (chrome_crashpad)", "273 (sleep)"];
    expect(
      judge({
        log: lines(STARTED, SHUTDOWN, DONE, { ...END, left }),
        exitCode: 0,
      }),
    ).toEqual([
      "2 ended process(es) left uncollected: 104 (chrome_crashpad), 273 (sleep)",
    ]);
    for (const orphanParent of [null, 7])
      expect(
        judge({
          log: lines(STARTED, SHUTDOWN, DONE, { ...END, orphanParent }),
          exitCode: 0,
        })[0],
      ).toMatch(/proves nothing/);
    expect(events(lines(STARTED))).toEqual([STARTED]);
  });
});

describe("what is run is the image's own command", () => {
  const command = workerCommand(process.cwd());

  it("with only the daemon's file changed", () => {
    const standIn = standInCommand(command.daemon);
    expect(standIn).toHaveLength(command.daemon.length);
    const at = command.daemon.indexOf(command.file);
    expect(standIn.filter((arg, i) => arg !== command.daemon[i])).toEqual([
      standIn[at],
    ]);
    // The old command is run the old way, so that it can be seen to fail.
    const { scripts } = JSON.parse(read("package.json"));
    const [, script] = standInCommand(["pnpm", DAEMON_SCRIPT]);
    expect(scripts[script!]).toBe(`tsx ${standIn[at]}`);
  });

  it("and a command that names no daemon is an error, never a pass", () => {
    expect(() => standInCommand(["node", "scripts/other.ts"])).toThrow(
      /names no daemon/,
    );
    expect(() => standInCommand(null)).toThrow(/no CMD/);
  });

  it("the stand-in stops with the daemon's own code", () => {
    const { file } = command;
    const standIn = standInCommand(command.daemon)[3]!;
    for (const [rel, text] of [file, standIn].map(
      (r) => [r, read(r)] as const,
    )) {
      expect(text, rel).toMatch(
        /import \{\s*createStopSignal,\s*listenForStop,?\s*\} from "@\/lib\/workers\/daemon\/stop-signal"/,
      );
      expect(text, rel).toContain("listenForStop(stop);");
      expect(text, rel).toContain("shouldStop: stop.stopping,");
      expect(text, rel).toContain("sleep: stop.sleep,");
      // No second listener beside the shared one.
      expect(text, rel).not.toMatch(/process\.(on|once)\(\s*["']SIG/);
    }
  });
});

describe("container CI runs it against the image it built", () => {
  const steps = read(".github/workflows/container.yml").split(
    /\n(?=\s+- name: )/,
  );
  const step = steps.find((s) => s.includes("scripts/worker-stop-proof.mjs"));

  it("has the step, on the tag the build step produced, after the build", () => {
    const build = steps.find((s) => /target:\s*worker\b/.test(s))!;
    const tag = /tags:\s*(\S+)/.exec(build)?.[1];
    expect(tag).toMatch(/^pdfxyz-worker:/);
    expect(step).toMatch(
      new RegExp(
        `run: node scripts/worker-stop-proof\\.mjs --image ${tag}\\s*$`,
        "m",
      ),
    );
    expect(steps.indexOf(build)).toBeLessThan(steps.indexOf(step!));
    expect(step).not.toContain("secrets.");
  });

  it("a run that cannot conclude fails", () => {
    const r = spawnSync(process.execPath, ["scripts/worker-stop-proof.mjs"], {
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/::error::usage/);
  });

  it("waits as long as the platform does", () => {
    expect(read("docker-compose.worker.yml")).toContain(
      `stop_grace_period: ${GRACE_S}s`,
    );
  });
});
