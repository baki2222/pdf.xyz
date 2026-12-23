/**
 * Makes the child's plain JavaScript file (`./bundle` says why and when it is
 * used). Run by `scripts/build-isolated-child.ts` in the image's build and by
 * tests; the daemon never loads this module.
 *
 * WHAT STAYS OUTSIDE the file is only what cannot go in: pdf.js, which opens
 * its worker, fonts, character maps and decoders as files of its own package,
 * and its canvas, which is a native binary. The rest is inside, because
 * finding and opening some 270 small package files was most of what was left
 * of a start.
 */
import { createRequire } from "node:module";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { computeBuildFingerprint } from "../build-fingerprint";
import { bundleName, sha256, stampName, type BundleStamp } from "./bundle";

/** Left to Node to find, and why is in the note above. */
export const OUTSIDE = ["pdfjs-dist", "@napi-rs/canvas"] as const;

/** As much of esbuild as is used: its types are not ours to import. */
export interface Esbuild {
  buildSync(options: Record<string, unknown>): {
    metafile?: {
      inputs: Record<string, unknown>;
      outputs: Record<
        string,
        { imports: { path: string; external?: boolean }[] }
      >;
    };
  };
}

/** esbuild, through tsx: it is tsx's dependency and none of ours. */
export function loadEsbuild(): Esbuild {
  const here = createRequire(import.meta.url);
  return createRequire(here.resolve("tsx/package.json"))("esbuild") as Esbuild;
}

/** Bundle `entry` into `outDir`: the file, what is in it, what it asks for. */
export function buildIsolatedChild(options: {
  entry: string;
  outDir: string;
  root: string;
}): { file: string; inputs: string[]; outside: string[] } {
  const { root } = options;
  const file = path.join(options.outDir, bundleName(options.entry));
  mkdirSync(options.outDir, { recursive: true });
  // First, so that a build that stops half way leaves nothing usable.
  rmSync(stampName(file), { force: true });
  const fingerprint = computeBuildFingerprint(root);
  if (fingerprint === null) throw new Error("no sources to bundle");
  const { metafile } = loadEsbuild().buildSync({
    absWorkingDir: root,
    entryPoints: [options.entry],
    outfile: file,
    bundle: true,
    platform: "node",
    target: `node${process.versions.node}`,
    format: "esm",
    external: [...OUTSIDE],
    tsconfig: path.join(root, "tsconfig.json"),
    // The CommonJS packages inside still ask for Node's own modules this way.
    banner: {
      js: 'import { createRequire as bundleRequire } from "node:module"; const require = bundleRequire(import.meta.url);',
    },
    // Comments and spaces are a third of the text a start has to read.
    minifyWhitespace: true,
    metafile: true,
    logLevel: "error",
  });
  const inputs = Object.keys(metafile!.inputs);
  const stamp: BundleStamp = {
    node: process.versions.node,
    fingerprint,
    bundle: sha256(file),
    inputs: Object.fromEntries(
      inputs.map((input) => [input, sha256(path.join(root, input))]),
    ),
  };
  writeFileSync(stampName(file), JSON.stringify(stamp));
  const [output] = Object.values(metafile!.outputs);
  const outside = output!.imports.filter((one) => one.external);
  return { file, inputs, outside: outside.map((one) => one.path) };
}
