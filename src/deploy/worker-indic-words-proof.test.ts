// @vitest-environment node
/**
 * The in-image proof of words in Indian scripts runs, walked through the chain
 * it runs on: `container.yml` runs `pnpm worker:indic-words-proof` in the
 * built worker image, `package.json` maps that to a file, and that file asks
 * the heartbeat's own proof on the worker's own deps, and every check it makes
 * reaches the exit code.
 *
 * It is where the image's poppler is asked again. The unit suites have its
 * recorded answers, which a new poppler would leave behind.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SCRIPT = "worker:indic-words-proof";
const read = (file: string) => readFileSync(file, "utf8");
const withoutComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");

const runLines = read(".github/workflows/container.yml")
  .split("\n")
  .filter((line) => !line.trim().startsWith("#"))
  .flatMap((line) => /^\s*run: (\S.*)$/.exec(line)?.[1]?.trim() ?? []);

describe("the in-image words in Indian scripts proof", () => {
  it("container.yml runs it inside the built WORKER image", () => {
    expect(runLines.length).toBeGreaterThan(5);
    expect(runLines).toContain(
      `docker run --rm pdfxyz-worker:ci pnpm ${SCRIPT}`,
    );
  });

  it("asks the heartbeat's proof, and every check reaches the exit code", () => {
    const { scripts } = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    const target = /^tsx (\S+\.ts)$/.exec(scripts[SCRIPT] ?? "")?.[1];
    expect(target).toBeDefined();
    const code = withoutComments(read(target!));
    expect(code).toMatch(
      /const deps = pdfOfficeExportDeps\(process\.env\);\s+const proven = await provesIndicWords\(deps\);/,
    );
    for (const check of [
      "proven",
      "same",
      "left",
      "leftInLayout",
      "lost",
      "allowed",
      "good",
    ])
      expect(code, check).toMatch(
        new RegExp(`ok &&=[^;]*(?<![\\w.])${check}\\b[^;]*;`),
      );
    expect(code).toMatch(/return ok \? 0 : 1;/);
    // The daemon publishes the same proof under its heartbeat key.
    expect(
      withoutComments(read("src/lib/workers/daemon/proved-capabilities.ts")),
    ).toMatch(
      /indicWords: \{\s*prove: \(env\) => provesIndicWords\(isolatedPdfOfficeExportDeps\(env\)\),/,
    );
  });
});
