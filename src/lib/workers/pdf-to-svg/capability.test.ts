// @vitest-environment node
/**
 * `pdfToSvg`'s start-up proof on a played mutool: true on today's processor,
 * false for each fault it exists to see. The real mutool is asked by
 * `worker:svg-proof`, in the worker image.
 */
import { describe, expect, it } from "vitest";
import {
  mutoolProofDeps,
  mutoolProofPage,
  type ProofPageFaults,
} from "@/tests/svg-proof-page";
import { disabledArtifactManifestGate } from "../artifacts/gate";
import { disabledSoundnessGate } from "../soundness/gate";
import { resolveWorkerArtifactManifest } from "../artifacts";
import { resolveWorkerSoundness } from "../soundness";
import { provesPdfToSvg } from "./capability";
import { runPdfToSvg, type PdfToSvgDeps } from "./engine";
import { cleanPageSvg } from "./page-svg";
import { svgProofPdf, svgProofProblem } from "./proof";

const prove = (deps: PdfToSvgDeps, timeoutMs?: number) =>
  provesPdfToSvg(
    deps,
    {},
    disabledSoundnessGate(),
    disabledArtifactManifestGate(),
    timeoutMs,
  );

describe("provesPdfToSvg", () => {
  it("passes on this tree, through the gates a job meets", async () => {
    expect(
      await provesPdfToSvg(
        mutoolProofDeps(),
        {},
        resolveWorkerSoundness({}),
        resolveWorkerArtifactManifest({}),
      ),
    ).toBe(true);
  });

  it.each([
    ["the picture upside down", { upsideDown: true }],
    ["the picture without its mask", { noMask: true }],
    ["the box missing", { noBox: true }],
    ["a letter missing", { letters: 6 }],
  ] satisfies [string, ProofPageFaults][])(
    "fails with %s",
    async (_name, faults) => {
      expect(await prove(mutoolProofDeps(faults))).toBe(false);
    },
  );

  it("fails on an engine that gives text where shapes were asked", async () => {
    const { open } = mutoolProofDeps();
    expect(
      await prove({
        open: (pdf, _letters, limits, signal) =>
          open!(pdf, "text", limits, signal),
      }),
    ).toBe(false);
  });

  it("fails without mutool, when it throws, and past its time", async () => {
    expect(await prove({})).toBe(false);
    const { open } = mutoolProofDeps();
    expect(
      await prove({
        open: open!,
        isolated: async () => {
          throw new Error("none");
        },
      }),
    ).toBe(false);
    expect(
      await prove({ open: open!, isolated: () => new Promise(() => {}) }, 1),
    ).toBe(false);
  });
});

describe("the verdict", () => {
  const problem = (letters: "shapes" | "text", change = (s: string) => s) =>
    svgProofProblem(
      new TextEncoder().encode(
        change(cleanPageSvg(mutoolProofPage(letters), 1e6).svg),
      ),
      letters,
    );

  it("names what it saw", () => {
    expect(problem("shapes")).toBeNull();
    expect(problem("text")).toBeNull();
    for (const [change, said] of [
      [(s: string) => s.replace('width="200pt"', 'width="200"'), /200 points/],
      [(s: string) => s.replace("</svg>", ""), /no end/],
      [
        (s: string) => s.replace(/<path [^>]*>/, ""),
        /a letter is missing/,
      ],
      [
        (s: string) => s.replace("<defs>", "<defs><script/>"),
        /something it may not/,
      ],
      [
        (s: string) => s.replace(/3\.75 0 0 3\.75 120 100/, "3 0 0 3 120 100"),
        /not where it was/,
      ],
      [
        (s: string) =>
          s.replace(/3\.75 0 0 3\.75 120 100/, "3.75 0 0 -3.75 120 160"),
        /not where it was/,
      ],
    ] as const)
      expect(problem("shapes", change)).toMatch(said);
  });

  it("the page it is about is one page of 200 points", async () => {
    const run = await runPdfToSvg(
      await svgProofPdf(2),
      mutoolProofDeps(),
      undefined,
      { letters: "shapes", pages: null, stem: "p" },
    );
    expect(run.ok && run.meta.pageCount).toBe(2);
  });
});
