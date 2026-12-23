// @vitest-environment node
/**
 * How the worker container starts and stops, as the Dockerfile says it.
 *
 * Until 2026-12-23 the image started `pnpm worker:daemon`. The daemon hears a
 * stop and finishes its job, and every test of that passed, but the
 * container's first process was pnpm: it exited on the signal at once, and the
 * container and the job ended with it. It also collected no process that was
 * handed to it, and it was fetched from the npm registry at every start.
 *
 * What the image DOES when it is stopped is measured on the built image
 * (`scripts/worker-stop-proof.mjs`); here is what must be true of the text for
 * that to be possible, and that every example starts it the same way.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  composeTimeoutsMs,
  DOCKER_RUN,
  stageInstructions,
} from "../../scripts/healthcheck-budget.mjs";
import { packageVersion } from "@/lib/workers/build-fingerprint";
import { workerEntryPoints } from "@/tests/spawn-sites";
import { DAEMON_SCRIPT, workerCommand } from "@/tests/worker-command";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const DOCKERFILE = read("Dockerfile");
const PACKAGE = read("package.json");
const EXAMPLES = "docs/examples/deployment";

/** The packages the worker stage installs. */
const packages = (dockerfile: string) =>
  stageInstructions(dockerfile, "worker")
    .filter((i) => /^RUN\s.*apt-get install/.test(i))
    .flatMap((i) => i.split("apt-get install")[1]!.split("&&")[0]!.split(/\s+/))
    .filter((word) => /^[a-z0-9][a-z0-9.+-]*$/.test(word));

const TREES = mkdtempSync(path.join(os.tmpdir(), "pdfxyz-worker-command-"));
afterAll(() => rmSync(TREES, { recursive: true, force: true }));
let trees = 0;

/** `workerCommand` on a copy of the real files with one of them changed. */
function changed(edit: {
  dockerfile?: (text: string) => string;
  pkg?: (text: string) => string;
  daemonMissing?: boolean;
}) {
  const root = path.join(TREES, String(trees++));
  mkdirSync(path.join(root, "scripts"), { recursive: true });
  const dockerfile = edit.dockerfile?.(DOCKERFILE) ?? DOCKERFILE;
  const pkg = edit.pkg?.(PACKAGE) ?? PACKAGE;
  // The mutation landed.
  if (edit.dockerfile) expect(dockerfile).not.toBe(DOCKERFILE);
  if (edit.pkg) expect(pkg).not.toBe(PACKAGE);
  writeFileSync(path.join(root, "Dockerfile"), dockerfile);
  writeFileSync(path.join(root, "package.json"), pkg);
  if (!edit.daemonMissing)
    writeFileSync(path.join(root, "scripts/worker-daemon.ts"), "");
  writeFileSync(path.join(root, "scripts/worker-ops-check.ts"), "");
  return workerCommand(root);
}

describe("the worker image's start command", () => {
  const command = workerCommand(ROOT);

  it("goes through an init the image installs, and nothing else", () => {
    // Exactly this: with `-g` tini would signal the engines too, and a shell
    // or the base image's docker-entrypoint.sh in front would be the first
    // process in its place.
    expect(command.entrypoint).toEqual(["/usr/bin/tini", "--"]);
    expect(packages(DOCKERFILE)).toContain("tini");
    // Health: the parse finds the packages it is known to install.
    expect(packages(DOCKERFILE)).toContain("qpdf");
    expect(packages(DOCKERFILE).length).toBeGreaterThan(30);
  });

  it("starts the daemon with node, and the health check is the same with one flag", () => {
    expect(command.daemon).toEqual(["node", "--import", "tsx", command.file]);
    expect(command.probe).toEqual([...command.daemon, "--dry-run-status"]);
    // The file the guards walk from is this one.
    expect(workerEntryPoints()).toContain(path.join(ROOT, command.file));
  });

  it("breaks, loudly, when any link of it does", () => {
    // Control: the copy itself reads like the original.
    expect(changed({ pkg: (t) => t + "\n" })).toEqual(command);

    const cmd = 'CMD ["node", "--import", "tsx", "scripts/worker-daemon.ts"]';
    const swapCmd = (to: string) => (text: string) => text.replace(cmd, to);
    expect(() =>
      changed({ dockerfile: swapCmd('CMD ["pnpm", "worker:daemon"]') }),
    ).toThrow(/must start with/);
    expect(() =>
      changed({
        dockerfile: swapCmd(
          'CMD ["sh", "-c", "node --import tsx scripts/worker-daemon.ts"]',
        ),
      }),
    ).toThrow(/must start with/);
    expect(() =>
      changed({ dockerfile: swapCmd("CMD node scripts/worker-daemon.ts") }),
    ).toThrow(/exec-form/);
    expect(() =>
      changed({
        dockerfile: swapCmd(cmd.replace("worker-daemon", "worker-ops-check")),
      }),
    ).toThrow(/CMD starts scripts\/worker-ops-check\.ts, but/);
    expect(() =>
      changed({
        dockerfile: (t) =>
          t.replace(
            '"scripts/worker-daemon.ts", "--dry-run-status"',
            '"scripts/worker-ops-check.ts", "--dry-run-status"',
          ),
      }),
    ).toThrow(/HEALTHCHECK starts scripts\/worker-ops-check\.ts, but/);
    expect(() => changed({ daemonMissing: true })).toThrow(/does not exist/);
    expect(() =>
      changed({
        pkg: (t) =>
          t.replace(
            `"${DAEMON_SCRIPT}": "tsx scripts/worker-daemon.ts"`,
            `"${DAEMON_SCRIPT}": "tsx scripts/worker-ops-check.ts"`,
          ),
      }),
    ).toThrow(/runs scripts\/worker-ops-check\.ts/);
    expect(() =>
      changed({ pkg: (t) => t.replace(`"${DAEMON_SCRIPT}"`, '"worker:gone"') }),
    ).toThrow(/runs no file/);
    expect(() =>
      changed({ dockerfile: (t) => t.replace(/^ENTRYPOINT .*$/m, "") }),
    ).toThrow(/no exec-form ENTRYPOINT/);
  });

  it("asks nothing of a package manager from inside either", () => {
    // pnpm sets `npm_package_version` and puts node_modules/.bin on PATH for
    // what it starts. The heartbeat's `release` was read from the first.
    expect(read(command.file)).not.toMatch(/process\.env\.npm_/);
    expect(read(command.file)).toContain("coarseRelease(packageVersion())");
    expect(packageVersion()).toBe(JSON.parse(PACKAGE).version);
    expect(packageVersion(TREES)).toBeUndefined();
  });

  it("is timed and warmed by CI with the network off", () => {
    expect(DOCKER_RUN.join(" ")).toContain("--network none");
    expect(read("scripts/healthcheck-budget.mjs")).toMatch(
      /spawnSync\("docker", \[\.\.\.DOCKER_RUN, image,/,
    );
  });
});

describe("every deployment example starts and stops it the same way", () => {
  const { daemon, probe } = workerCommand(ROOT);
  /** Quotes, commas, brackets and YAML dashes aside: the words in order. */
  const words = (text: string) =>
    ` ${text
      .replace(/^\s*#.*$/gm, " ")
      .replace(/^(\s*)- /gm, "$1 ")
      .replace(/["',[\]]/g, " ")
      .split(/\s+/)
      .join(" ")} `;
  const composes = [
    "docker-compose.worker.yml",
    `${EXAMPLES}/docker-compose.blueprint.yml`,
  ];

  it.each(composes)("%s", (rel) => {
    const text = read(rel);
    expect(words(text)).toContain(` CMD ${probe.join(" ")} `);
    expect(composeTimeoutsMs(text, "--dry-run-status")).toHaveLength(1);
    // Docker's own 10 s would cut a job the platform's 30 s lets finish.
    const worker = text.slice(text.search(/^ {2}worker:/m));
    const end = worker.slice(1).search(/^ {2}\w[\w-]*:/m);
    expect(end < 0 ? worker : worker.slice(0, end)).toMatch(
      /^ {4}stop_grace_period: 30s$/m,
    );
  });

  it("Kubernetes: `args`, so that the image's init stays", () => {
    const text = read(`${EXAMPLES}/kubernetes/worker-deployment.yaml`);
    expect(words(text)).toContain(` args: ${daemon.join(" ")} `);
    expect(words(text)).toContain(` command: ${probe.join(" ")} `);
    // The container's own `command` would replace ENTRYPOINT. The probe's is
    // deeper, inside `exec`.
    expect(text).not.toMatch(/^ {10}command:/m);
    expect(text).toMatch(/^ {6}terminationGracePeriodSeconds: 30$/m);
  });

  it("systemd: the daemon is the main process, and it alone is told", () => {
    const text = read(`${EXAMPLES}/systemd/pdfxyz-worker-daemon.service`);
    expect(text).toContain(`\nExecStart=/usr/bin/env ${daemon.join(" ")}\n`);
    expect(text).toMatch(/^KillMode=mixed$/m);
  });

  it("no document or example puts a package manager back in front", () => {
    // A `docker run -d` whose image is followed by a command, or a compose
    // or Kubernetes command, that starts the long-running daemon by pnpm.
    const files = [
      ...composes,
      `${EXAMPLES}/kubernetes/worker-deployment.yaml`,
      `${EXAMPLES}/systemd/pdfxyz-worker-daemon.service`,
      "docs/RUNBOOK.md",
      "docs/DEPLOYMENT.md",
      "docs/WORKER_ARCHITECTURE.md",
      "docs/OBSERVABILITY.md",
    ];
    const FRONTED = [
      /(command|args|test):[^\n]*pnpm[^\n]*worker:daemon/,
      /ExecStart=[^\n]*pnpm[^\n]*worker:daemon/,
      /docker run -d(?:[^\n]*\\\n)*[^\n]*pnpm worker:daemon/,
      /(HEALTHCHECK|`worker`\*\*)[^\n]*(?:\n[^\n]*)?runs\s+`pnpm worker:daemon/,
    ];
    // Each shape as it shipped until 2026-12-23.
    const SHIPPED = [
      'command: ["pnpm", "-s", "worker:daemon"]',
      "ExecStart=/usr/bin/env pnpm -s worker:daemon",
      "docker run -d --name w --restart unless-stopped \\\n  --env-file x pdfxyz-worker:prod pnpm worker:daemon",
      "- **`worker`** runs `pnpm worker:daemon`. In one apt layer",
    ];
    for (const [i, shape] of FRONTED.entries())
      expect(SHIPPED[i], String(shape)).toMatch(shape);
    for (const rel of files) {
      expect(existsSync(path.join(ROOT, rel)), rel).toBe(true);
      for (const shape of FRONTED) expect(read(rel), rel).not.toMatch(shape);
    }
  });
});
