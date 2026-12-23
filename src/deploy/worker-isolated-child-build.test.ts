// @vitest-environment node
/**
 * The worker image's step that makes the PDF reader's plain JavaScript file,
 * read from the Dockerfile and RUN: the command itself, on this tree, into a
 * folder of its own.
 *
 * Two ways it could quietly do nothing: a step that runs before the sources
 * it bundles are all there makes a file the runner refuses as stale, and a
 * file written where the runner does not look is never started. Either leaves
 * a worker that works and starts each reader in seconds. In the built image
 * `pnpm worker:isolation-proof` fails on both (container.yml).
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BUNDLE_DIR,
  bundleName,
  bundleProblem,
} from "@/lib/workers/isolate/bundle";
import { ISOLATED_ENTRY } from "@/lib/workers/isolate/runner";
import { EXTRA_FILES, ROOTS } from "@/lib/workers/build-fingerprint";
import { stageInstructions } from "../../scripts/healthcheck-budget.mjs";

const ROOT = process.cwd();
const STEP = "scripts/build-isolated-child.ts";
const dockerfile = readFileSync(path.join(ROOT, "Dockerfile"), "utf8");

/** The step's command, and what is wrong with where it stands. */
function step(text: string): { argv: string[]; problems: string[] } {
  const worker: string[] = stageInstructions(text, "worker");
  const at = worker.findIndex((i) => /^RUN\s/i.test(i) && i.includes(STEP));
  if (at < 0) return { argv: [], problems: ["the worker stage has no step"] };
  const problems: string[] = [];
  const before = worker.slice(0, at);
  // Everything the fingerprint and the bundle are made from, in this stage.
  for (const needed of [...ROOTS, ...EXTRA_FILES, "node_modules"])
    if (!before.some((i) => /^COPY\s/i.test(i) && i.endsWith(` ./${needed}`)))
      problems.push(`it runs before ${needed} is there`);
  for (const later of worker.slice(at + 1))
    if (/^(?:COPY|ADD|RUN|WORKDIR)\s/i.test(later))
      problems.push(`something can change the sources after it: ${later}`);
  return {
    argv: JSON.parse(worker[at]!.replace(/^RUN\s+/i, "")) as string[],
    problems,
  };
}

describe("the worker image makes the PDF reader's plain file", () => {
  it("as its last step, over the files the image ships", () => {
    const { argv, problems } = step(dockerfile);
    expect(problems).toEqual([]);
    // No `--out`: the default is where the runner looks.
    expect(argv).toEqual(["node", "--import", "tsx", STEP]);
  });

  it.each([
    ["is gone", /^RUN \[.*build-isolated-child.*\n/m, ""],
    [
      "comes before the sources",
      /(^COPY .* \.\/src\n)((?:#.*\n)*)(RUN \[.*\n)/m,
      "$2$3$1",
    ],
    ["is only a comment", /^RUN (\[.*build-isolated-child)/m, "# $1"],
  ])("CONTROL: a step that %s is seen", (_what, from, to) => {
    const mutant = dockerfile.replace(from, to);
    expect(mutant).not.toBe(dockerfile);
    expect(step(mutant).problems).not.toEqual([]);
  });

  it("the command makes a file the runner accepts, and a child starts from it", () => {
    const parent = path.join(ROOT, "node_modules", ".cache");
    mkdirSync(parent, { recursive: true });
    const out = mkdtempSync(path.join(parent, "pdfxyz-isolated-step-"));
    try {
      const [, ...args] = step(dockerfile).argv;
      const run = spawnSync(process.execPath, [...args, "--out", out], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 90_000,
      });
      expect(run.stderr).toBe("");
      expect(run.status).toBe(0);
      const file = path.join(out, bundleName(ISOLATED_ENTRY));
      expect(existsSync(file)).toBe(true);
      expect(bundleProblem(file, ROOT)).toBeNull();
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
    // Where the image's command, without `--out`, puts it: found by Node's
    // own lookup of the packages, and never copied into an image or a commit.
    expect(BUNDLE_DIR.split(path.sep)[0]).toBe("node_modules");
    for (const file of [".dockerignore", ".gitignore"])
      expect(readFileSync(path.join(ROOT, file), "utf8")).toMatch(
        /^\/?node_modules$/m,
      );
  }, 100_000);
});
