// @vitest-environment node
/**
 * GUARD: the daemon never parses a visitor's PDF on its own thread.
 *
 * Until 2026-12-23 this file named two builders and two files, and the day
 * after it was written six more parses were still in the daemon. It now
 * DISCOVERS them (`@/tests/pdf-parse-reach`): from the daemon's entry file,
 * through every declaration a reached one mentions, any that mentions a PDF
 * parser is a finding, with its path.
 *
 * What is not followed is derived too: the default of an injected reader
 * (`x.key ?? plain`), when a builder in `./deps` really puts a reader marked
 * as running in a child under that key, and the daemon really uses that
 * builder.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type * as TS from "typescript";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { pdfParseReach, type ParseReach } from "@/tests/pdf-parse-reach";
import { REPO_ROOT } from "@/tests/spawn-sites";
import { resolveProcessorDeps } from "../daemon/runtime";
import * as deps from "./deps";
import { startIsolation, stopIsolation } from "./runner";

const ts = createRequire(import.meta.url)("typescript") as typeof TS;
const ENTRY = path.join(REPO_ROOT, "scripts/worker-daemon.ts");
const DEPS = "src/lib/workers/isolate/deps.ts";
const RUNTIME = "src/lib/workers/daemon/runtime.ts";
/**
 * The start-up proofs. They stay in the daemon because every file they parse
 * was made by this worker, from its own constants or by its own engines from
 * those; no byte of a visitor's reaches them.
 */
const CUT = [
  "src/lib/workers/daemon/proved-capabilities.ts#PROVED_CAPABILITIES",
];

const text = (file: string) => readFileSync(path.join(REPO_ROOT, file), "utf8");

/** Each `isolated*` builder of `./deps`, and the type its readers belong to. */
function builders(): { name: string; owner: string }[] {
  const source = ts.createSourceFile(
    DEPS,
    text(DEPS),
    ts.ScriptTarget.ES2022,
    true,
  );
  return source.statements.flatMap((statement) => {
    if (!ts.isFunctionDeclaration(statement)) return [];
    const name = statement.name?.text ?? "";
    if (!name.startsWith("isolated") || !statement.type) return [];
    // `CompressionDeps`, or the type inside `Required<Pick<…, keys>>`.
    let type: TS.TypeNode = statement.type;
    while (
      ts.isTypeReferenceNode(type) &&
      /^(?:Required|Pick)$/.test(type.typeName.getText(source))
    )
      type = type.typeArguments![0]!;
    return ts.isTypeReferenceNode(type)
      ? [{ name, owner: type.typeName.getText(source) }]
      : [];
  });
}

/** `CompressionDeps.repack`, … : what the builders put in a child, by running them. */
function supplied(): Map<string, string> {
  const out = new Map<string, string>();
  for (const { name, owner } of builders()) {
    const built = (
      deps as unknown as Record<string, (env?: unknown) => object>
    )[name]!(process.env);
    for (const [key, value] of Object.entries(built))
      if (deps.readsInChild(value)) out.set(`${owner}.${key}`, name);
  }
  return out;
}

const reach = (overlay: Record<string, string> = {}) =>
  pdfParseReach({
    entry: ENTRY,
    cut: CUT,
    supplied: [...supplied().keys()],
    overlay,
  });

/** One replacement in one file, which must be there to replace. */
function mutant(file: string, from: string, to: string) {
  const before = text(file);
  expect(before.split(from).length, `${file} holds it once`).toBe(2);
  return { [file]: before.replace(from, () => to) };
}

/** What is wrong with a walk; empty when the daemon parses nothing itself. */
function problems(walk: ParseReach): string[] {
  const out = walk.findings.map(
    (f) => `${f.parser} from ${f.path.at(-1)} (${f.path.join(" > ")})`,
  );
  for (const builder of new Set(supplied().values()))
    if (
      !walk.reached
        .get(`${DEPS}#${builder}`)
        ?.includes(`${RUNTIME}#resolveProcessorDeps`)
    )
      out.push(`the runtime does not use ${builder}`);
  return out;
}

afterEach(() => stopIsolation());

describe("the daemon's own thread", () => {
  let walk: ParseReach;
  beforeAll(() => {
    walk = reach();
  }, 120_000);

  it("reaches no PDF parser", () => {
    expect(problems(walk)).toEqual([]);
  });

  it("health: the walk covered the daemon, and the builders were found", () => {
    // 444 modules and about 3,000 declarations when it was written.
    expect(walk.modules).toBeGreaterThan(350);
    expect(walk.reached.size).toBeGreaterThan(2_400);
    // Every processor's engine is among them, by what registers them.
    const registered = [...text(RUNTIME).matchAll(/\bdeps\.(\w+) \?\?/g)];
    expect(registered.length).toBeGreaterThanOrEqual(15);
    for (const engine of [
      "compression/engine.ts#runCompression",
      "ocr-native.ts#createNativeOcrRunner",
      "translate/pdf-render.ts#printAndCheck",
      "soundness/check.ts",
    ])
      expect(
        [...walk.reached.keys()].some((id) =>
          id.startsWith(`src/lib/workers/${engine}`),
        ),
        engine,
      ).toBe(true);
    expect(supplied().size).toBeGreaterThanOrEqual(14);
    // The defaults left out are met where they stand, not merely declared.
    expect(walk.spared.size).toBeGreaterThanOrEqual(11);
  });

  it("CONTROL: an engine that skips its injected reader is seen, with its path", () => {
    const found = problems(
      reach(
        mutant(
          "src/lib/workers/compression/engine.ts",
          "(deps.repack ?? losslessRepack)(",
          "losslessRepack(",
        ),
      ),
    );
    expect(found.join("\n")).toMatch(
      /PDFDocument\.load from .*#losslessRepack \(.*#runCompression > /,
    );
  }, 120_000);

  it("CONTROL: a picture put under OCR's words in the daemon is seen", () => {
    expect(
      problems(
        reach(
          mutant(
            "src/lib/workers/ocr-native.ts",
            "seams.pictureUnderWords ?? pictureUnderWords",
            "pictureUnderWords",
          ),
        ),
      ).join("\n"),
    ).toMatch(/from .*ocr-light\/picture\.ts/);
  }, 120_000);

  it("CONTROL: letters read in the daemon after Ghostscript are seen, for each tool", () => {
    for (const file of ["compression", "pdf-archive", "pdf-to-svg"])
      expect(
        problems(
          reach(
            mutant(
              `src/lib/workers/${file}/native.ts`,
              "seams.readLetters ?? restoreHere",
              "restoreHere",
            ),
          ),
        ).join("\n"),
        file,
      ).toMatch(/from .*text-layer\/restore-letters\.ts/);
  }, 120_000);

  it("CONTROL: a picture repaired in the daemon before Ghostscript is seen, for each tool", () => {
    for (const file of ["compression", "pdf-archive", "pdf-to-svg"])
      expect(
        problems(
          reach(
            mutant(
              `src/lib/workers/${file}/native.ts`,
              "seams.repairPictures ?? repairHere",
              "repairHere",
            ),
          ),
        ).join("\n"),
        file,
      ).toMatch(/from .*page-pictures\/repair-pictures\.ts/);
  }, 120_000);

  it("CONTROL: glyphs read in the daemon for the words of a page are seen", () => {
    expect(
      problems(
        reach(
          mutant(
            "src/lib/workers/pdf-text/native.ts",
            "seams.readGlyphs ?? readGlyphsHere",
            "readGlyphsHere",
          ),
        ),
      ).join("\n"),
    ).toMatch(/getDocument from .*pdf-text\/drawn-glyphs\.ts/);
  }, 120_000);

  it("CONTROL: a parse nobody listed, behind an `await import`, is seen", () => {
    const found = problems(
      reach(
        mutant(
          "src/lib/workers/processor/pdf-structure.ts",
          "async process(input)",
          `async counted(bytes: Uint8Array) {
      const { countPdfPages } = await import("@/lib/pdf/page-count");
      return countPdfPages(bytes);
    },
    async process(input)`,
        ),
      ),
    );
    expect(found.join("\n")).toMatch(/from src\/lib\/pdf\/page-count\.ts/);
  }, 120_000);

  it("CONTROL: a parser taken by a key in brackets is seen", () => {
    const ways: Record<string, string> = {
      byWord: '() => Lib["load"](new Uint8Array())',
      byConstant: "() => Lib[LOAD](new Uint8Array())",
      byAnyKey: "(key: string) => Lib[key as string]",
      byModule: '() => lib["PDFDocument"]["load"](new Uint8Array())',
      // No parser: must stay quiet.
      byOther: '() => Lib["create"]()',
    };
    const engine = "src/lib/workers/processor/compression.ts";
    const before = "export function createCompressionProcessor(";
    const found = reach(
      mutant(
        engine,
        before,
        `import * as lib from "pdf-lib";
import { PDFDocument as Lib } from "pdf-lib";
const LOAD = "load";
${Object.entries(ways)
  .map(([name, code]) => `const ${name} = ${code};`)
  .join("\n")}
void [${Object.keys(ways).join(", ")}];
${before}`,
      ),
    ).findings;
    expect(found.map((f) => [f.parser, f.path.at(-1)]).sort()).toEqual(
      ["byAnyKey", "byConstant", "byModule", "byWord"].map((name) => [
        "PDFDocument.load",
        `${engine}#${name}`,
      ]),
    );
  }, 120_000);

  it("CONTROL: a builder the runtime stops using is seen", () => {
    const found = problems(
      reach(
        mutant(
          RUNTIME,
          "nativeOcrDeps(env, isolatedOcrSeams(env))",
          "nativeOcrDeps(env)",
        ),
      ),
    );
    expect(found).toContain("the runtime does not use isolatedOcrSeams");
  }, 120_000);

  it("CONTROL: words are not a parse", () => {
    const found = problems(
      reach(
        mutant(
          RUNTIME,
          "  const readiness = resolveDaemonReadiness(env);",
          `  // PDFDocument.load(bytes) and getDocument(bytes)
  void "PDFDocument.load(bytes) and getDocument(bytes)";
  const readiness = resolveDaemonReadiness(env);`,
        ),
      ),
    );
    expect(found).toEqual([]);
  }, 120_000);
});

describe("the deps the daemon resolves", () => {
  it("carry the readers that run in a child", () => {
    const resolved = resolveProcessorDeps(process.env) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    for (const [processor, key] of [
      ["compression", "repack"],
      ["compression", "check"],
      ["pdfOfficeExport", "isolated"],
      ["tableExtract", "isolated"],
      ["pdfToSvg", "isolated"],
      ["requestSignatures", "inspect"],
      ["requestSignatures", "place"],
      ["pdfArchive", "inspectOutput"],
      ["officeConversion", "inspectOutput"],
      ["epubRender", "join"],
      ["svgToPdf", "join"],
    ] as const)
      expect(
        deps.readsInChild(resolved[processor]![key]),
        `${processor}.${key}`,
      ).toBe(true);
    // Control: a plain function is not taken for one.
    expect(deps.readsInChild(() => 0)).toBe(false);
  });

  it("where no child can start, have no reader and offer no tool", async () => {
    expect(
      await startIsolation({ entry: "no-such-file.ts", attempts: 1 }),
    ).toBe(false);
    const resolved = resolveProcessorDeps(process.env);
    for (const one of [
      resolved.pdfOfficeExport,
      resolved.tableExtract,
      resolved.pdfToSvg,
      resolved.requestSignatures,
      resolved.pdfArchive,
      resolved.epubRender,
      resolved.svgToPdf,
    ])
      expect(Object.keys(one).filter((k) => k !== "limits")).toEqual([]);
    expect(resolved.compression.cannotRead).toBe(true);
    expect(resolved.translate.pdf).toBeUndefined();
  }, 60_000);
});
