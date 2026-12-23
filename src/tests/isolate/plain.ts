/**
 * A child's entry as the plain JavaScript file the image would start, made by
 * the image's own builder in a folder of its own. Below
 * `node_modules`, where the file finds the packages it does not contain.
 */
import path from "node:path";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { buildIsolatedChild } from "@/lib/workers/isolate/bundle-build";
import { REPO_ROOT } from "@/tests/spawn-sites";

/** Made when first asked for: many files load this module and use nothing. */
let out: string | undefined;
function outDir(): string {
  if (!out) {
    const parent = path.join(REPO_ROOT, "node_modules", ".cache");
    mkdirSync(parent, { recursive: true });
    const dir = mkdtempSync(path.join(parent, "pdfxyz-isolated-test-"));
    process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
    out = dir;
  }
  return out;
}

const made = new Map<string, string>();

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
