/**
 * Make the plain JavaScript file the worker starts its PDF readers from
 * (`src/lib/workers/isolate/bundle.ts` says why). The Dockerfile's worker
 * stage runs it over the sources and packages the image ships, as its last
 * step: a source added after it would make the file stale, and a stale file
 * is not used.
 *
 * It fails the build unless the file is one the worker will accept and a
 * child really starts from it and answers.
 *
 *   node --import tsx scripts/build-isolated-child.ts [--out <folder>]
 */
import path from "node:path";
import { BUNDLE_DIR, bundleProblem } from "@/lib/workers/isolate/bundle";
import { buildIsolatedChild } from "@/lib/workers/isolate/bundle-build";
import {
  ISOLATED_ENTRY,
  runIsolated,
  startIsolation,
  stopIsolation,
} from "@/lib/workers/isolate/runner";

async function main(): Promise<void> {
  const root = process.cwd();
  const at = process.argv.indexOf("--out");
  const outDir = path.resolve(at < 0 ? BUNDLE_DIR : process.argv[at + 1]!);
  const { file, inputs } = buildIsolatedChild({
    entry: ISOLATED_ENTRY,
    outDir,
    root,
  });
  const problem = bundleProblem(file, root);
  if (problem) throw new Error(`the worker would not use it: ${problem}`);
  const started = await startIsolation({ entry: file });
  const told = started
    ? await runIsolated({ task: "probe-env", args: {} }, null)
    : null;
  await stopIsolation();
  if (told?.kind !== "result") throw new Error("no child starts from it");
  console.log(
    `build-isolated-child: ${inputs.length} files -> ${path.relative(root, file)}`,
  );
}

// Until `main` has answered (a process out of work exits with this).
process.exitCode = 1;
main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(`build-isolated-child: ${(error as Error).message}`);
    process.exit(1);
  },
);
