/**
 * Loaded with `--import` after tsx in the process that reads a visitor's PDF,
 * where that is started from its TypeScript (`./bundle`):
 * an installed package's own `.mjs` file is plain JavaScript, so Node loads
 * it as it is. Without this, tsx compiles pdf.js's two large files again in
 * every process: about 2.2 s measured in the worker image, against 0.6 s.
 *
 * `registerHooks` needs Node 22.15 or later. Where it is missing this throws,
 * the child cannot start, and the daemon does not offer the tools: a missing
 * loader is never papered over.
 */
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
  load(url, context, nextLoad) {
    const file = url.split("?")[0];
    if (
      file.startsWith("file:") &&
      file.includes("/node_modules/") &&
      file.endsWith(".mjs")
    )
      return {
        format: "module",
        source: readFileSync(fileURLToPath(file)),
        shortCircuit: true,
      };
    return nextLoad(url, context);
  },
});
