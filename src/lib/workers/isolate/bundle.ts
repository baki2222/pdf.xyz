/**
 * The child's entry as ONE plain JavaScript file, and whether it may be used.
 *
 * WHY. Started from its TypeScript, a child spends most of its start in the
 * loader: in the worker image (two processors) it was ready after about
 * 2.5 s, and from this file after about 1 s with pdf.js or 0.4 s without
 * (2026-12-23). `scripts/build-isolated-child.ts` makes it while the image is
 * built (`./bundle-build`); `./runner` starts it with node alone.
 *
 * A STALE FILE IS NEVER USED. A stamp beside it holds the build fingerprint
 * of the sources it was made from (the value the heartbeat publishes: it sees
 * a source added beside the ones inside), a hash of every file inside it (the
 * packages' files, and the data files the fingerprint leaves out), a hash of
 * the file itself, and the Node version it was made for. Any difference, and
 * the runner goes back to the TypeScript: slower, and always the sources that
 * are there.
 *
 * It is below `node_modules`, so it finds the packages it does not contain
 * the way the sources do, git and the Docker context never carry one, and it
 * is outside what the fingerprint reads.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { computeBuildFingerprint } from "../build-fingerprint";

/** Where the image's build writes it, below the folder with `package.json`. */
export const BUNDLE_DIR = path.join(
  "node_modules",
  ".cache",
  "pdfxyz-isolated-child",
);

/** `child-entry.ts` in `BUNDLE_DIR`'s spelling. */
export const bundleName = (entry: string) =>
  `${path.basename(entry, ".ts")}.mjs`;
export const stampName = (bundle: string) => `${bundle}.stamp.json`;

/** What a bundle was made from. */
export interface BundleStamp {
  readonly node: string;
  readonly fingerprint: string;
  readonly bundle: string;
  /** Each file inside it, by its path from the root, and its hash. */
  readonly inputs: Readonly<Record<string, string>>;
}

export const sha256 = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

/** Why `bundle` may not be used, or null when it may. */
export function bundleProblem(bundle: string, root: string): string | null {
  try {
    const stamp = JSON.parse(
      readFileSync(stampName(bundle), "utf8"),
    ) as BundleStamp;
    if (stamp.node !== process.versions.node) return "made for another Node";
    if (stamp.bundle !== sha256(bundle)) return "not the file that was made";
    const now = computeBuildFingerprint(root);
    if (now === null || stamp.fingerprint !== now)
      return "made from other sources";
    for (const [file, hash] of Object.entries(stamp.inputs))
      if (sha256(path.join(root, file)) !== hash)
        return "made from another file";
    return null;
  } catch {
    return "not there, or not readable";
  }
}

/**
 * The file a child is started from: the plain one the image's build made from
 * `source`, if it was made from exactly what is here; else the source.
 */
export function entryToStart(source: string, root: string): string {
  const bundle = path.join(root, BUNDLE_DIR, bundleName(source));
  return bundleProblem(bundle, root) === null ? bundle : source;
}
