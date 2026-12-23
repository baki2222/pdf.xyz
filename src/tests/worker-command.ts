/**
 * What the worker container starts, READ from the three files a deployment
 * already depends on: the Dockerfile's worker stage (ENTRYPOINT, CMD and
 * HEALTHCHECK) -> the file the CMD names -> `package.json`'s `worker:daemon`,
 * which must run the same file.
 *
 * Until 2026-12-23 the image started `pnpm worker:daemon`, and the guards
 * that need the daemon's file followed the script's NAME. The CMD names the
 * file itself now, so the script is no longer on the path from the image to
 * the file. It is still what every document and every proof step calls the
 * daemon, so the two are held together here: a CMD that starts another file
 * than `pnpm worker:daemon` does is a broken link, not a second answer.
 *
 * Every broken link THROWS. A guard that derives its subjects from this and
 * got none back would pass on nothing.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { workerStage } from "../../scripts/healthcheck-budget.mjs";

/** The package script that is the daemon's name everywhere else. */
export const DAEMON_SCRIPT = "worker:daemon";

export interface WorkerCommand {
  /** The init every start goes through, `--` included. */
  readonly entrypoint: readonly string[];
  readonly daemon: readonly string[];
  readonly probe: readonly string[];
  /** The file the daemon and the probe start, relative to the root. */
  readonly file: string;
}

/**
 * The TypeScript file a command starts with node alone, and what follows it.
 * Anything else throws: a package manager or a shell in front of node is
 * what kept the stop signal from the daemon.
 */
export function startedByNode(
  argv: readonly string[],
  what: string,
): { file: string; args: string[] } {
  const [node, flag, loader, file, ...args] = argv;
  if (node !== "node" || flag !== "--import" || loader !== "tsx")
    throw new Error(
      `${what} must start with \`node --import tsx\`, not \`${argv.join(" ")}\``,
    );
  if (!file || !/^scripts\/[\w.-]+\.ts$/.test(file))
    throw new Error(`${what} names no file in scripts/: \`${argv.join(" ")}\``);
  return { file, args };
}

export function workerCommand(root: string): WorkerCommand {
  const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
  const stage = workerStage(read("Dockerfile"));
  const daemon = startedByNode(stage.daemon, "the worker CMD");
  const probe = startedByNode(stage.probe, "the worker HEALTHCHECK");
  const { scripts = {} } = JSON.parse(read("package.json")) as {
    scripts?: Record<string, string>;
  };
  const named = /^tsx (\S+)$/.exec(scripts[DAEMON_SCRIPT] ?? "")?.[1];
  if (!named)
    throw new Error(`package.json's ${DAEMON_SCRIPT} runs no file with tsx`);
  for (const [what, file] of [
    ["CMD", daemon.file],
    ["HEALTHCHECK", probe.file],
  ])
    if (file !== named)
      throw new Error(
        `the worker ${what} starts ${file}, but package.json's ${DAEMON_SCRIPT} runs ${named}`,
      );
  if (!statSync(path.join(root, named), { throwIfNoEntry: false })?.isFile())
    throw new Error(`a worker entry point does not exist: ${named}`);
  if (!stage.entrypoint)
    throw new Error("the worker stage sets no exec-form ENTRYPOINT");
  return {
    entrypoint: stage.entrypoint,
    daemon: stage.daemon,
    probe: stage.probe,
    file: named,
  };
}
