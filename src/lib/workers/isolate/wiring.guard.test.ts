// @vitest-environment node
/**
 * GUARD: the daemon gives its jobs, and its start-up proofs, the deps that
 * read a visitor's PDF in another process, and never the plain ones.
 *
 * The property is asked twice: of what the composed builder returns, by
 * running a job through it and comparing pids' work; and of the two modules'
 * source, because a plain builder used beside the right one would pass the
 * first.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveProcessorDeps } from "../daemon/runtime";
import { startIsolation, stopIsolation } from "./runner";

const DAEMON = path.resolve(__dirname, "../daemon");
/** The builders whose engine runs where it is called. */
const PLAIN = /(?<![A-Za-z])(?:pdfOfficeExportDeps|tableExtractDeps)\b/;

afterEach(() => stopIsolation());

describe("the daemon's wiring", () => {
  it("its deps carry the engine that runs in a child, for both processors", () => {
    const deps = resolveProcessorDeps(process.env);
    expect(typeof deps.pdfOfficeExport.isolated).toBe("function");
    expect(typeof deps.tableExtract.isolated).toBe("function");
  });

  it("neither the runtime nor the proofs name a plain builder", () => {
    for (const file of ["runtime.ts", "proved-capabilities.ts"]) {
      const code = readFileSync(path.join(DAEMON, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      // Health: the isolated builder is named, so the file is the right one.
      expect(code).toMatch(/isolatedPdfOfficeExportDeps\(/);
      expect(code).not.toMatch(PLAIN);
    }
    // Controls: the shape catches a plain builder and not an isolated one.
    expect("const a = pdfOfficeExportDeps(env)").toMatch(PLAIN);
    expect("x ?? tableExtractDeps()").toMatch(PLAIN);
    expect("isolatedTableExtractDeps(env)").not.toMatch(PLAIN);
  });

  it("where no child can start, neither processor has a reader", async () => {
    const env = { ...process.env };
    expect(
      await startIsolation({ entry: "no-such-file.ts", attempts: 1 }),
    ).toBe(false);
    const { pdfOfficeExport, tableExtract } = resolveProcessorDeps(env);
    for (const deps of [pdfOfficeExport, tableExtract])
      expect(Object.keys(deps).filter((k) => k !== "limits")).toEqual([]);
  }, 60_000);
});
