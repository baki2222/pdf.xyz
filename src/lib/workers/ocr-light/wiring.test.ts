// @vitest-environment node
/**
 * Every OCRmyPDF run gets the step that takes uneven light out of the copy
 * Tesseract reads, and a step that cannot be loaded never costs a job.
 *
 * Asked at the point of use: a job for each tool that reads scans, on the
 * registry and the native deps the daemon builds, with OCRmyPDF played and
 * its argv kept. What the step does to a page is `even-light.test.ts` and, in
 * the image, `pnpm worker:ocr-light-proof`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AiProvider } from "../ai/provider";
import { runThroughExecutorOrder } from "../capability-chain";
import { OCR_CLEAN_TOOLS } from "../ocr-clean-capability";
import {
  EVEN_LIGHT_PLUGIN,
  nativeOcrArgs,
  nativeOcrDeps,
  type NativeOcrFs,
  type NativeOcrSeams,
} from "../ocr-native";
import { readerStandIns } from "../open-password-capability";
import { createProcessorRegistry } from "../processor";

const PDF = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);
const env = { PDFXYZ_OCR: "on" };

type Exec = NonNullable<NativeOcrSeams["exec"]>;

/** OCRmyPDF played over one in-memory disk. `answer` may fail a run. */
function played(answer: (args: string[], run: number) => unknown = () => null) {
  const files = new Map<string, Uint8Array>();
  const runs: { args: string[]; timeout: number }[] = [];
  const fs: NativeOcrFs = {
    mkdtemp: async (prefix) => `${prefix}light`,
    writeFile: async (file, data) => void files.set(file, data),
    readFile: async (file) => {
      const bytes = files.get(file);
      if (!bytes) throw new Error("no such file");
      return bytes;
    },
    rm: async () => files.clear(),
  };
  const exec: Exec = async (_command, args, options) => {
    runs.push({ args: [...args], timeout: options.timeout });
    const failure = await answer([...args], runs.length);
    if (failure) throw failure;
    for (const arg of args)
      if (path.basename(arg) === "output.pdf") files.set(arg, PDF);
  };
  return { fs, exec, runs };
}

const deps = (engine: ReturnType<typeof played>, seams: NativeOcrSeams = {}) =>
  nativeOcrDeps(env, {
    exec: engine.exec,
    fs: engine.fs,
    resolveOnPath: (bin) => bin === "ocrmypdf",
    countPages: async () => 1,
    readExistingText: async () => ({ pages: [] }),
    ...seams,
  });

async function job(
  tool: string,
  engine: ReturnType<typeof played>,
  seams?: NativeOcrSeams,
  choices: Record<string, unknown> = {},
) {
  const readers = readerStandIns();
  const provider: AiProvider = {
    id: "anthropic",
    model: "stand-in",
    complete: async () => ({
      ok: true,
      text: "bonjour",
      model: "stand-in",
      usage: { inputTokens: 1, outputTokens: 1 },
    }),
  };
  const none = { text: "", characterCount: 0, hasText: false };
  return runThroughExecutorOrder({
    tool,
    input: {
      bytes: PDF,
      filename: "scan.pdf",
      contentType: "application/pdf",
    },
    options: {
      languages: ["eng"],
      ...(tool === "ocr-pdf" ? {} : { ocr: true }),
      ...(tool === "translate-pdf"
        ? { targetLanguage: "fr", sourceLanguage: "auto" }
        : {}),
      ...choices,
    },
    registry: createProcessorRegistry({
      ocr: { ...deps(engine, seams), installedLanguages: ["eng"] },
      pdfOfficeExport: readers.pdfOfficeExport,
      tableExtract: readers.tableExtract,
      translate: {
        provider,
        extract: async () => ({ pageCount: 1, pages: [], ...none }),
      },
    }),
    env,
  });
}

/** What follows `--plugin` in an argv; [] when it is not there. */
const plugins = (args: string[]) =>
  args.flatMap((a, i) => (a === "--plugin" ? [args[i + 1]] : []));

/** A failed run as `execFile` rejects it. */
const failed = (over: Record<string, unknown>) =>
  Object.assign(new Error("Command failed"), { stderr: "", ...over });

describe("the argv", () => {
  const base = {
    inputPath: "/w/input.pdf",
    workDir: "/w",
    languages: ["eng"],
    redoOcr: false,
    deskew: false,
    rotatePages: false,
    wantPdf: true,
    wantText: true,
  };

  it("OCRmyPDF is given the file as two arguments, beside every choice", () => {
    for (const choice of [
      {},
      { redoOcr: true },
      { clean: true },
      { deskew: true, rotatePages: true },
    ]) {
      const { args } = nativeOcrArgs("ocrmypdf", "ocrmypdf", {
        ...base,
        ...choice,
        evenLight: "/app/even light.py",
      });
      expect(plugins(args)).toEqual(["/app/even light.py"]);
      expect(args.slice(-2)[0]).toBe("/w/input.pdf");
    }
  });

  it("nothing is passed without the file, and nothing to Tesseract", () => {
    for (const evenLight of [null, undefined])
      expect(
        nativeOcrArgs("ocrmypdf", "ocrmypdf", { ...base, evenLight }).args,
      ).not.toContain("--plugin");
    expect(
      nativeOcrArgs("tesseract", "tesseract", { ...base, evenLight: "/x.py" })
        .args,
    ).not.toContain("--plugin");
  });
});

describe("every tool that reads scans", () => {
  it("the file is a real one, with the hook OCRmyPDF calls", () => {
    expect(path.isAbsolute(EVEN_LIGHT_PLUGIN)).toBe(true);
    expect(existsSync(EVEN_LIGHT_PLUGIN)).toBe(true);
    expect(readFileSync(EVEN_LIGHT_PLUGIN, "utf8")).toMatch(
      /@hookimpl\r?\ndef filter_ocr_image\(page, image\):/,
    );
  });

  it.each([...OCR_CLEAN_TOOLS, "translate-pdf"])("%s", async (tool) => {
    const engine = played();
    await job(tool, engine);
    expect(engine.runs).toHaveLength(1);
    expect(plugins(engine.runs[0]!.args)).toEqual([EVEN_LIGHT_PLUGIN]);
  });

  it("the list above has every processor that can run OCR", () => {
    // Found by what they import, so a new one cannot be missed quietly.
    const dir = path.resolve(__dirname, "../processor");
    const users = readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .filter((f) =>
        /from "\.\/ocr-first"/.test(readFileSync(path.join(dir, f), "utf8")),
      );
    expect(users.sort()).toEqual([
      "pdf-office-export.ts",
      "table-extract.ts",
      "translate.ts",
    ]);
  });
});

describe("a step that does not load never costs a job", () => {
  it("a missing file is not named to OCRmyPDF", async () => {
    const engine = played();
    const run = await job("ocr-pdf", engine, {
      evenLight: path.join(__dirname, "not-here.py"),
    });
    expect(run.stage).toBe("delivered");
    expect(engine.runs.map((r) => plugins(r.args))).toEqual([[]]);
  });

  it("exit 1 with it: the file is read again without it, in the time left", async () => {
    const engine = played((args) =>
      args.includes("--plugin") ? failed({ code: 1 }) : null,
    );
    const run = await job("ocr-pdf", engine);
    expect(run.stage).toBe("delivered");
    expect(engine.runs.map((r) => plugins(r.args))).toEqual([
      [EVEN_LIGHT_PLUGIN],
      [],
    ]);
    // Otherwise the same command.
    const [first, second] = engine.runs;
    const at = first!.args.indexOf("--plugin");
    expect(first!.args.filter((_, i) => i !== at && i !== at + 1)).toEqual(
      second!.args,
    );
    expect(second!.timeout).toBeGreaterThan(0);
    expect(second!.timeout).toBeLessThanOrEqual(first!.timeout);
  });

  it("exit 1 without it is a failed run, tried once", async () => {
    const engine = played(() => failed({ code: 1 }));
    expect((await job("ocr-pdf", engine, { evenLight: null })).stage).toBe(
      "failed",
    );
    expect(engine.runs).toHaveLength(1);
  });

  it.each([
    ["the document's own refusal", { code: 8 }],
    ["an engine that crashed", { code: 7 }],
    ["the time limit", { code: null, killed: true, signal: "SIGTERM" }],
    ["a program that is not there", { code: "ENOENT" }],
  ])("%s is not run again", async (_name, over) => {
    const engine = played(() => failed(over));
    expect((await job("ocr-pdf", engine)).stage).toBe("failed");
    expect(engine.runs).toHaveLength(1);
  });
});
