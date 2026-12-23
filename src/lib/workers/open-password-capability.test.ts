// @vitest-environment node
/**
 * `provesPdfOpenPassword`, the start-up proof behind the heartbeat's
 * `pdfOpenPassword`: YES for the registry this repository builds, NO for each
 * way an image can lack the feature while still converting PDFs. Each NO is
 * one swapped piece around the real registry.
 */
import { describe, expect, it } from "vitest";
import { PDF_OPEN_PASSWORD_TOOLS } from "@/lib/jobs/pdf-open-password";
import { openHandler } from "@/lib/pdf/security/document";
import { PROBE_P, restrictedProbePdf } from "./ocr-owner-capability";
import {
  PROBE_OPEN_PASSWORD,
  provesPdfOpenPassword,
} from "./open-password-capability";
import { createProcessorRegistry } from "./processor";
import type { Processor } from "./processor/types";
import type { SoundnessGate } from "./soundness";

type Build = typeof createProcessorRegistry;
const env = {};
const qpdfPresent = () => true;

/** The real registry with one tool's job input rewritten on the way in. */
const rewriting = (
  tool: string,
  change: (
    input: Parameters<Processor["process"]>[0],
  ) => Parameters<Processor["process"]>[0],
): Build =>
  ((deps) => {
    const real = createProcessorRegistry(deps);
    return {
      resolve: (slug: string) => {
        const p = real.resolve(slug);
        return p && slug === tool
          ? { ...p, process: (input) => p.process(change(input)) }
          : p;
      },
    } as ReturnType<Build>;
  }) as Build;

describe("provesPdfOpenPassword", () => {
  it("answers YES on this tree's registry", async () => {
    expect(await provesPdfOpenPassword({ env, qpdfPresent })).toBe(true);
  });

  it("answers NO without qpdf on the host, and when the registry gets no qpdf", async () => {
    expect(await provesPdfOpenPassword({ env, qpdfPresent: () => false })).toBe(
      false,
    );
    const build: Build = (deps) =>
      createProcessorRegistry({ ...deps, pdfSecurity: undefined });
    expect(await provesPdfOpenPassword({ env, qpdfPresent, build })).toBe(
      false,
    );
  });

  it.each(PDF_OPEN_PASSWORD_TOOLS)(
    "answers NO when %s alone drops the password (an image built before the key)",
    async (tool) => {
      const build = rewriting(tool, (input) => ({ ...input, options: {} }));
      expect(await provesPdfOpenPassword({ env, qpdfPresent, build })).toBe(
        false,
      );
    },
  );

  it("answers NO when a wrong password is let through", async () => {
    const build = rewriting("pdf-to-excel", (input) => ({
      ...input,
      options: input.options.password
        ? { password: PROBE_OPEN_PASSWORD }
        : input.options,
    }));
    expect(await provesPdfOpenPassword({ env, qpdfPresent, build })).toBe(
      false,
    );
  });

  it("answers NO when the soundness gate refuses the file", async () => {
    const soundness = {
      check: () => ({ verdict: "unsound", reason: "probe" }),
    } as unknown as SoundnessGate;
    expect(await provesPdfOpenPassword({ env, qpdfPresent, soundness })).toBe(
      false,
    );
  });

  it("the probe file really needs its password to open", async () => {
    const bytes = restrictedProbePdf(PROBE_P, PROBE_OPEN_PASSWORD);
    expect((await openHandler(bytes, "")).handler).toBeNull();
    expect(
      (await openHandler(bytes, PROBE_OPEN_PASSWORD)).handler?.authenticatedAs,
    ).toBe("user");
  });
});
