import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A lazily loaded part that many places need is asked for by ONE module.
 *
 * Webpack makes a file for every module that asks, less what that module
 * already has, and the runtime every page downloads lists them all. Five
 * askers of the owner-password part made three files of it, seven askers of
 * the page tree made six, and the workspace page went over its size with no
 * change of its own (2026-12-28). `bundle-budget.test.ts` sees the bytes;
 * this names the import that brought them.
 */
const ONE_ASKER: Record<string, string[]> = {
  "src/components/tools/runner/owner-password-pdf": [
    "src/components/tools/runner/owner-password-parts.tsx",
  ],
  "src/lib/pdf/page-tree": ["src/lib/pdf/load-page-tree.ts"],
  // The workspace asks from its own page: through the shared loader, that
  // page would carry one more module.
  "src/lib/intent/launch": [
    "src/app/workspace/use-workspace.ts",
    "src/lib/intent/load-launch.ts",
  ],
};

const ROOT = path.resolve(__dirname, "../..");
const IMPORT = /(?<!typeof\s)\bimport\(\s*["']([^"']+)["']\s*,?\s*\)/g;

/** Every module of the pages (not the worker's, not a test) in `dir`. */
function modules(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory())
        return /^(workers|tests)$/.test(entry.name) ? [] : modules(file);
      return /\.tsx?$/.test(file) && !/\.test\./.test(file) ? [file] : [];
    },
  );
}

/** Each lazily loaded module of ours, with the modules that ask for it. */
function askers(): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const file of modules("src")) {
    const source = readFileSync(path.join(ROOT, file), "utf8");
    for (const [, spec] of source.matchAll(IMPORT)) {
      const target = spec!.startsWith("@/")
        ? `src/${spec!.slice(2)}`
        : spec!.startsWith(".")
          ? path.posix.join(path.posix.dirname(file), spec!)
          : null;
      if (target) found.set(target, (found.get(target) ?? new Set()).add(file));
    }
  }
  return found;
}

describe("a lazy part many places need", () => {
  const found = askers();

  it("is found by the reader at all", () => {
    // 247 of our own modules were loaded lazily on 2026-12-28; a reader that finds a
    // handful is broken, and every check below would pass on it.
    expect(found.size).toBeGreaterThan(100);
  });

  it.each(Object.entries(ONE_ASKER))(
    "%s is asked for in one place",
    (target, expected) => {
      expect(
        [...(found.get(target) ?? [])].sort(),
        `import it through the listed module: each further asker is one more file in every page's runtime`,
      ).toEqual(expected);
    },
  );
});
