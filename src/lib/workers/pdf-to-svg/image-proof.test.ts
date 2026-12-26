// @vitest-environment node
/**
 * The judge of `pnpm worker:svg-proof`, over a played mutool: it passes on
 * today's processor and names each check that fails. The real mutool runs in
 * the image (container.yml).
 */
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  mutoolProofDeps,
  mutoolProofPage,
  type ProofPageFaults,
} from "@/tests/svg-proof-page";
import type { PdfToSvgDeps } from "./engine";
import { runSvgImageProof } from "./image-proof";

const TURNED = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="300pt" height="200pt" viewBox="0 0 300 200">
<text xml:space="preserve" transform="matrix(1 0 -0 1 0 0)" font-size="20" font-family="Noto Sans"><tspan y="60" x="40 51 62 73 84 95 106">Lantern</tspan></text>
</svg>
`;

/** Answers for the page it is given: a turned one, a named layer, the proof. */
function played(
  faults: ProofPageFaults & { notTurned?: boolean } = {},
): PdfToSvgDeps {
  const { open } = mutoolProofDeps(faults);
  return {
    open: async (pdf, letters, limits, signal) => {
      const source = await open!(pdf, letters, limits, signal);
      const doc = await PDFDocument.load(pdf);
      const turned = doc.getPage(0).getRotation().angle === 90;
      if (!turned || faults.notTurned) return source;
      return {
        ...source,
        draw: async (pages) => ({
          pages: pages.map(() => TURNED),
          end: "done",
        }),
      };
    },
  };
}

const failed = async (deps: PdfToSvgDeps) => {
  const { ok, lines } = await runSvgImageProof(deps, {});
  const bad = lines.filter((line) => line.startsWith("FAIL"));
  expect(ok).toBe(bad.length === 0);
  return bad;
};

describe("runSvgImageProof", () => {
  it("passes on a mutool that draws the pages, and its control is refused", async () => {
    const { ok, lines } = await runSvgImageProof(played(), {});
    expect(lines.filter((line) => line.startsWith("FAIL"))).toEqual([]);
    expect(ok).toBe(true);
    expect(lines).toHaveLength(7);
    expect(lines.at(-1)).toMatch(/^ok {3}control: another page is refused: ./);
  });

  it("names a picture that is upside down", async () => {
    const bad = await failed(played({ upsideDown: true }));
    expect(bad).toHaveLength(4);
    expect(bad[0]).toMatch(/upside down/);
  });

  it("names a page that is not turned", async () => {
    expect((await failed(played({ notTurned: true }))).join()).toMatch(
      /a turned page stands upright: the page is not turned/,
    );
  });

  it("says no when nothing can draw, the control included", async () => {
    expect(await failed({})).toHaveLength(7);
  });

  it("names a layer whose name reached the file", async () => {
    // The processor cleans the page, so the judge is asked with a word that
    // looks like the name: the layer check must be able to fail.
    const { open } = mutoolProofDeps();
    const deps: PdfToSvgDeps = {
      open: async (...args) => ({
        ...(await open!(...args)),
        draw: async (pages) => ({
          pages: pages.map(() =>
            mutoolProofPage("text").replace("Lantern", "Plan A."),
          ),
          end: "done",
        }),
      }),
    };
    expect((await failed(deps)).join()).toMatch(/the layer's name is in it/);
  });
});
