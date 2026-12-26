// @vitest-environment node
// @native-canvas
/**
 * `bankStatement`'s start-up proof on a stand-in extractor (pdf.js, printing
 * poppler's boxes): true on today's processor, false on an image that ignores
 * the setting, on one that writes an amount wrong, and on one with no
 * extractor. The real poppler is proven in the worker image.
 */
import { describe, expect, it } from "vitest";
import { pdfjsLayout } from "@/tests/table-proof-fixtures";
import { disabledArtifactManifestGate } from "../artifacts/gate";
import { disabledSoundnessGate } from "../soundness/gate";
import { runTableExtract, type TableExtractDeps } from "./engine";
import { provesBankStatement } from "./statement-capability";
import { statementProofPdf, statementVerdict } from "./statement-proof";

const extractor: TableExtractDeps = {
  extractLayout: pdfjsLayout,
  tesseractPages: async () => new Set<number>(),
};
const prove = (deps: TableExtractDeps, timeoutMs?: number) =>
  provesBankStatement(
    deps,
    {},
    disabledSoundnessGate(),
    disabledArtifactManifestGate(),
    timeoutMs,
  );

describe("provesBankStatement", () => {
  it("passes on this image's processor", async () => {
    expect(await prove(extractor)).toBe(true);
  });

  it("fails on an image that ignores the setting (an older one)", async () => {
    let asked: unknown;
    const older: TableExtractDeps = {
      ...extractor,
      isolated: (input, _deps, signal, options) => {
        asked = options?.statement;
        return runTableExtract(input, extractor, signal, {
          combine: options?.combine,
        });
      },
    };
    expect(await prove(older)).toBe(false);
    // The setting did reach the engine: it is the engine that is older.
    expect(asked).toBe(true);
  });

  it("fails when one amount of the page reads otherwise", async () => {
    const wrong: TableExtractDeps = {
      ...extractor,
      extractLayout: async (bytes) => {
        const layout = await pdfjsLayout(bytes);
        for (const page of layout.pages)
          for (const item of page.items)
            if (item.text === "1.234,56-") item.text = "1.234,56";
        return layout;
      },
    };
    expect(await prove(wrong)).toBe(false);
  });

  it("fails with no extractor, and past its time", async () => {
    expect(
      await prove({
        isolated: async () => {
          throw new Error("none");
        },
      }),
    ).toBe(false);
    expect(await prove({ isolated: () => new Promise(() => {}) }, 1)).toBe(
      false,
    );
  });

  it("the verdict names what it saw on the ZIP Extract Tables writes", async () => {
    const run = await runTableExtract(await statementProofPdf(), extractor);
    if (!run.ok) throw new Error(run.kind);
    const verdict = await statementVerdict(run.output, undefined);
    expect(verdict.ok).toBe(false);
    expect(verdict.detail).toContain("table-1.csv");
  });
});
