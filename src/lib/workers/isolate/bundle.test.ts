// @vitest-environment node
/**
 * The child's plain JavaScript file: what is in it, what is not, and that a
 * file made from anything but what is on the disk is never started. The
 * staleness cases run on a tree of a few lines, so that each can change what
 * the real one must not.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROOTS } from "../build-fingerprint";
import { REPO_ROOT, rel, valueImportGraph } from "@/tests/spawn-sites";
import {
  BUNDLE_DIR,
  bundleName,
  bundleProblem,
  entryToStart,
  stampName,
} from "./bundle";
import { buildIsolatedChild, OUTSIDE } from "./bundle-build";
import { ISOLATED_ENTRY } from "./runner";

describe("the real child's file", () => {
  let built: ReturnType<typeof buildIsolatedChild>;
  beforeAll(() => {
    const outDir = mkdtempSync(path.join(tmpdir(), "bundle-real-"));
    built = buildIsolatedChild({
      entry: ISOLATED_ENTRY,
      outDir,
      root: REPO_ROOT,
    });
    rmSync(outDir, { recursive: true, force: true });
  }, 60_000);

  it("holds the sources the guards read, and no others of ours", () => {
    // The wiring and spawn guards walk the TypeScript from ISOLATED_ENTRY. A
    // file of ours in the bundle and not in that walk would run unseen.
    const walked = valueImportGraph([ISOLATED_ENTRY]).map((file) => rel(file));
    const ours = built.inputs.filter((file) => /^(?:src|scripts)\//.test(file));
    expect(ours.length).toBeGreaterThan(100);
    const code = ours.filter((file) => /\.tsx?$/.test(file));
    expect(code.filter((file) => !walked.includes(file))).toEqual([]);
    for (const file of [
      rel(ISOLATED_ENTRY),
      "src/lib/workers/pdf-office-export/engine.ts",
      "src/lib/workers/compression/engine.ts",
      "src/lib/workers/table-extract/engine.ts",
    ])
      expect(ours).toContain(file);
  });

  it("holds everything but Node's modules, pdf.js and its canvas", () => {
    const packages = built.outside.filter(
      (name) => !name.startsWith("node:") && !builtinModules.includes(name),
    );
    const allowed = new RegExp(`^(?:${OUTSIDE.join("|")})(?:/|$)`);
    // Loaded by name when a job needs them, from the installed package.
    expect(packages).toContain("pdfjs-dist/legacy/build/pdf.mjs");
    expect(packages).toContain("pdfjs-dist/legacy/build/pdf.worker.mjs");
    expect(packages.filter((name) => !allowed.test(name))).toEqual([]);
    expect(
      built.inputs.filter((file) =>
        /node_modules\/(?:pdfjs-dist|@napi-rs)\/|\.node$/.test(file),
      ),
    ).toEqual([]);
    expect(built.inputs.some((f) => /node_modules\/pdf-lib\//.test(f))).toBe(
      true,
    );
  });

  it("is outside what the build fingerprint reads", () => {
    // Inside, making it would change the value its own stamp holds.
    expect(ROOTS).not.toContain(BUNDLE_DIR.split(path.sep)[0]);
  });
});

describe("a file made from something else", () => {
  let root: string;
  let bundle: string;
  const put = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  const entry = () => path.join(root, "src", "entry.ts");
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "bundle-stale-"));
    put("package.json", "{}");
    put("tsconfig.json", "{}");
    put("node_modules/one/index.js", "exports.one = 1;");
    put(
      "src/entry.ts",
      `import { one } from "one";\nimport { two } from "./two";\nimport three from "./three.json";\nconsole.log(one + two + three.n);`,
    );
    put("src/two.ts", "export const two: number = 2;");
    put("src/three.json", '{"n":3}');
    ({ file: bundle } = buildIsolatedChild({
      entry: entry(),
      outDir: path.join(root, BUNDLE_DIR),
      root,
    }));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("control: made from what is there, it is what is started", () => {
    expect(bundleProblem(bundle, root)).toBeNull();
    expect(entryToStart(entry(), root)).toBe(bundle);
    expect(path.basename(bundle)).toBe(bundleName(entry()));
  });

  const stamped = (change: Record<string, unknown>) => {
    const file = stampName(bundle);
    const stamp = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...stamp, ...change }));
  };
  it.each<[string, () => void]>([
    ["a source it holds", () => put("src/two.ts", "export const two = 3;")],
    // The build fingerprint does not read this one.
    ["a data file it holds", () => put("src/three.json", '{"n":4}')],
    // It could be what an import now finds first.
    ["a source it does not hold", () => put("src/two/index.ts", "")],
    ["the settings", () => put("tsconfig.json", '{"compilerOptions":{}}')],
    ["a package", () => put("node_modules/one/index.js", "exports.one = 2;")],
    ["the file itself", () => writeFileSync(bundle, "console.log(9)")],
    ["the Node it is for", () => stamped({ node: "1.0.0" })],
    ["the stamp, gone", () => rmSync(stampName(bundle))],
    ["the stamp, cut short", () => writeFileSync(stampName(bundle), "{")],
    ["the stamp, empty", () => writeFileSync(stampName(bundle), "{}")],
    ["the file, gone", () => rmSync(bundle)],
  ])("%s has changed: the source is started instead", (_what, change) => {
    change();
    expect(bundleProblem(bundle, root)).not.toBeNull();
    expect(entryToStart(entry(), root)).toBe(entry());
  });
});
