// @vitest-environment node
/**
 * The `ocrClean` start-up proof must say NO for each way an image can fail to
 * clean: a registry that drops the choice, one that cleans when nobody asked,
 * one that would clean the page itself, and an image without unpaper.
 */
import { describe, expect, it } from "vitest";
import {
  OCR_CLEAN_TOOLS,
  provesOcrClean,
  type OcrCleanProbeOptions,
} from "./ocr-clean-capability";
import { createProcessorRegistry } from "./processor";

const env = {};
const here = () => true;

/** The daemon's registry, its OCR runner given another `cleanScan`. */
const withClean =
  (
    edit: (asked: boolean) => boolean,
  ): NonNullable<OcrCleanProbeOptions["build"]> =>
  (deps) => {
    const runner = deps!.ocr!.runner!;
    return createProcessorRegistry({
      ...deps,
      ocr: {
        ...deps!.ocr!,
        runner: (input) => {
          const options = { ...input.options };
          delete options.cleanScan;
          if (edit(input.options.cleanScan === true)) options.cleanScan = true;
          return runner({ ...input, options });
        },
      },
    });
  };

describe("provesOcrClean", () => {
  it("asks OCR PDF and each tool that runs OCR first", () => {
    expect([...OCR_CLEAN_TOOLS]).toEqual([
      "ocr-pdf",
      "pdf-to-word",
      "pdf-to-excel",
      "pdf-to-powerpoint",
      "extract-tables",
    ]);
  });

  it("says yes for this code, with unpaper there", async () => {
    expect(await provesOcrClean({ env, unpaperPresent: here })).toBe(true);
  });

  it("says yes through the played seam too, so the noes below are the edit's", async () => {
    expect(
      await provesOcrClean({
        env,
        unpaperPresent: here,
        build: withClean((asked) => asked),
      }),
    ).toBe(true);
  });

  it("says no without unpaper", async () => {
    expect(await provesOcrClean({ env, unpaperPresent: () => false })).toBe(
      false,
    );
  });

  it("says no for an image that drops the choice, or cleans unasked", async () => {
    for (const edit of [() => false, () => true])
      expect(
        await provesOcrClean({
          env,
          unpaperPresent: here,
          build: withClean(edit),
        }),
      ).toBe(false);
  });
});
