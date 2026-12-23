/**
 * Does the worker container let its running job finish when it is stopped?
 * Run by `.github/workflows/container.yml` against the image it just built:
 *
 *   node scripts/worker-stop-proof.mjs --image pdfxyz-worker:ci
 *
 * Every deploy is a `docker stop`. Until 2026-12-23 the container ended within
 * a second of one: its first process was pnpm, which exits on the signal
 * without waiting for the daemon it started. The daemon's own unit tests
 * passed all along, because the daemon was right; what started it was not.
 *
 * WHAT IS RUN is read from the image, never typed: its ENTRYPOINT and its CMD,
 * with the daemon's file replaced by a stand-in that has one 8-second job
 * (`scripts/worker-stop-stand-in.ts`). The container has no network, so a
 * command that has to fetch anything does not start. The stop is sent when the
 * stand-in says its job has begun: a stop during the first seconds would
 * measure nothing.
 *
 * WHAT IS EXPECTED: the signal reached the daemon, the job finished after it,
 * the container's exit status is the daemon's 0, and no process that ended is
 * left in the table. No secret, document, queue or store.
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/** The platform's: `stop_grace_period` in the compose examples. */
export const GRACE_S = 30;
/**
 * When to stop waiting for the stand-in's job to begin. No verdict on speed:
 * it is several times what a start takes, and the verdict reads the order of
 * the log's lines, never a duration.
 */
const UP_WITHIN_MS = 180_000;

/** The stand-in for each way a daemon is named in a start command. */
const STAND_INS = new Map([
  ["scripts/worker-daemon.ts", "scripts/worker-stop-stand-in.ts"],
  ["worker:daemon", "worker:stop-stand-in"],
]);

/** The image's own CMD with the daemon replaced. Throws when it names none. */
export function standInCommand(cmd) {
  if (!Array.isArray(cmd)) throw new Error("the image has no CMD");
  const command = cmd.map((arg) => STAND_INS.get(arg) ?? arg);
  if (command.every((arg, i) => arg === cmd[i]))
    throw new Error(`the image's CMD names no daemon: ${cmd.join(" ")}`);
  return command;
}

/** The stand-in's lines, whatever else is in the log. */
export function events(log) {
  return log.split("\n").flatMap((line) => {
    try {
      const said = JSON.parse(line);
      return typeof said?.event === "string" ? [said] : [];
    } catch {
      return [];
    }
  });
}

/** What is wrong with a stop, or nothing. */
export function judge({ log, exitCode }) {
  const said = events(log);
  const at = (event) => said.findIndex((one) => one.event === event);
  const problems = [];
  if (at("job_started") < 0) return ["the job never began"];
  const { isolation, printed } = said[at("job_started")];
  if (!isolation || !printed)
    problems.push("the stand-in could not start a reader or Chromium");
  if (at("shutdown") < at("job_started"))
    problems.push("the stop signal never reached the daemon");
  else if (at("job_finished") < at("shutdown"))
    problems.push("the job did not finish after the stop");
  const end = said[at("finished")];
  if (!end) problems.push("the daemon did not end by itself");
  else {
    if (end.reason !== "stopped" || end.completed !== 1)
      problems.push(
        `the daemon ended with ${end.completed} job(s) done, reason ${end.reason}`,
      );
    if (end.orphanParent !== 1)
      problems.push(
        "no process was handed to the container's first one, so none left over proves nothing",
      );
    if (end.left.length > 0)
      problems.push(
        `${end.left.length} ended process(es) left uncollected: ${end.left.slice(0, 5).join(", ")}`,
      );
  }
  if (exitCode !== 0)
    problems.push(`the container's exit status is ${exitCode}, not 0`);
  return problems;
}

function docker(args) {
  const r = spawnSync("docker", args, { encoding: "utf8" });
  if (r.error) throw r.error;
  if (r.status !== 0)
    throw new Error(`docker ${args[0]} failed: ${(r.stderr ?? "").trim()}`);
  return { out: r.stdout ?? "", err: r.stderr ?? "" };
}

async function main(argv) {
  const at = argv.indexOf("--image");
  const image = at >= 0 ? argv[at + 1] : undefined;
  if (!image) throw new Error("usage: worker-stop-proof.mjs --image <image>");
  const config = JSON.parse(
    docker(["image", "inspect", "-f", "{{json .Config}}", image]).out,
  );
  const command = standInCommand(config.Cmd);
  console.log(`entrypoint: ${(config.Entrypoint ?? []).join(" ")}`);
  console.log(`command:    ${command.join(" ")}`);
  const id = docker([
    "run",
    "--detach",
    "--network",
    "none",
    image,
    ...command,
  ]).out.trim();
  try {
    const logs = () => {
      const { out, err } = docker(["logs", id]);
      return `${out}${err}`;
    };
    const from = performance.now();
    const running = () =>
      docker(["inspect", "-f", "{{.State.Running}}", id]).out.trim() === "true";
    while (
      !events(logs()).some((one) => one.event === "job_started") &&
      running() &&
      performance.now() - from < UP_WITHIN_MS
    )
      await new Promise((resolve) => setTimeout(resolve, 500));
    const upMs = Math.round(performance.now() - from);
    const stopAt = performance.now();
    docker(["stop", "-t", String(GRACE_S), id]);
    const stopMs = Math.round(performance.now() - stopAt);
    const exitCode = Number(
      docker(["inspect", "-f", "{{.State.ExitCode}}", id]).out,
    );
    const log = logs();
    process.stdout.write(`--- log ---\n${log}`);
    console.log(
      `began its job after ${upMs} ms; stopped in ${stopMs} ms; exit status ${exitCode}`,
    );
    const problems = judge({ log, exitCode });
    for (const p of problems) console.log(`::error::${p}`);
    console.log(problems.length === 0 ? "PROVEN" : "FAIL");
    return problems.length === 0 ? 0 : 1;
  } finally {
    docker(["rm", "--force", id]);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.log(`::error::${error instanceof Error ? error.message : error}`);
      process.exit(1);
    },
  );
}
