/**
 * A child's entry as the plain JavaScript file the image would start, made by
 * the image's own builder in a folder of its own. Below
 * `node_modules`, where the file finds the packages it does not contain.
 */
import path from "node:path";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { buildIsolatedChild } from "@/lib/workers/isolate/bundle-build";
import { REPO_ROOT } from "@/tests/spawn-sites";

let out: string | undefined;
function outDir(): string {
  if (!out) {
    const parent = path.join(REPO_ROOT, "node_modules", ".cache");
    mkdirSync(parent, { recursive: true });
    out = mkdtempSync(path.join(parent, "pdfxyz-isolated-test-"));
  }
  return out;
}

const made = new Map<string, string>();

/**
 * For the `afterAll` of every file that calls {@link plainChild}: vitest ends
 * its threads without an `exit` event, so nothing else would remove them.
 */
export function removePlainChildren(): void {
  if (out) rmSync(out, { recursive: true, force: true });
  out = undefined;
  made.clear();
}

export function plainChild(entry: string): string {
  let file = made.get(entry);
  if (!file) {
    ({ file } = buildIsolatedChild({
      entry,
      outDir: outDir(),
      root: REPO_ROOT,
    }));
    made.set(entry, file);
  }
  return file;
}
