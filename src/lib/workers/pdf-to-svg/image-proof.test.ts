// @vitest-environment node
/**
 * The judge of `pnpm worker:svg-proof`, over a played mutool: it passes on
 * today's processor and names each check that fails. The real mutool runs in
 * the image (container.yml).
 */
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  mutoolProofDeps,
  mutoolProofPage,
  type ProofPageFaults,
} from "@/tests/svg-proof-page";
import { encodePngImage } from "../pdf-office-export/png-encode";
import type { PdfToSvgDeps } from "./engine";
import { runSvgImageProof } from "./image-proof";
import {
  jpegPicturesPdf,
  jpegPicturesProblem,
  QUARTER_TURN_JPEG,
  TURNED_ROUND_JPEG,
} from "./proof-pictures";

const TURNED = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="300pt" height="200pt" viewBox="0 0 300 200">
<text xml:space="preserve" transform="matrix(1 0 -0 1 0 0)" font-size="20" font-family="Noto Sans"><tspan y="60" x="40 51 62 73 84 95 106">Lantern</tspan></text>
</svg>
`;

const frame = (inside: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="200pt" height="200pt" viewBox="0 0 200 200">
${inside}
</svg>
`;
const CLIPS = frame(`<clipPath id="clip_1">
<path transform="matrix(1,0,0,-1,0,200)" d="M-100000000-100000000H100000000V100000000H-100000000Z"/>
</clipPath>
<g clip-path="url(#clip_1)">
<path transform="matrix(1,0,0,-1,0,200)" d="M10 10H30V30H10Z" fill="#cc0000"/>
</g>
<clipPath id="clip_2">
<path transform="matrix(1,0,0,-1,0,200)" d="M50 50H150V150H50ZM80 80H120V120H80Z" fill-rule="evenodd"/>
</clipPath>
<g clip-path="url(#clip_2)">
<path transform="matrix(1,0,0,-1,0,200)" d="M40 40H160L100 160Z" fill="#0000cc"/>
</g>`);

/**
 * The page's pictures as mutool writes them: one whose last filter is a JPEG's
 * byte for byte, every other one as a PNG of what the PDF shows.
 */
function picturesPage(doc: PDFDocument): string | null {
  const found = [...doc.context.enumerateIndirectObjects()].flatMap(
    ([, object]) =>
      object instanceof PDFRawStream &&
      object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")
        ? [object]
        : [],
  );
  if (found.length !== 3) return null;
  const shown = encodePngImage(
    16,
    16,
    "rgb8",
    Array.from({ length: 256 }, (_, n) =>
      n < 128 ? [220, 0, 0] : [0, 0, 220],
    ).flat(),
  );
  return frame(
    found
      .map((image, n) => {
        const asIs =
          String(image.dict.get(PDFName.of("Filter"))) === "/DCTDecode";
        const bytes = asIs ? image.contents : shown;
        return `<g transform="matrix(3,0,0,3,${10 + 60 * n},52)">
<image id="image_${n + 1}" width="16" height="16" xlink:href="data:image/${asIs ? "jpeg" : "png"};base64,${Buffer.from(bytes).toString("base64")}"/>
</g>`;
      })
      .join("\n"),
  );
}

/** Answers for the page it is given: a turned one, a named layer, the proof. */
function played(
  faults: ProofPageFaults & {
    notTurned?: boolean;
    /** The JPEGs as they were before the engine changed the PDF. */
    jpegsAsTheyWere?: boolean;
  } = {},
): PdfToSvgDeps {
  const { open } = mutoolProofDeps(faults);
  return {
    open: async (pdf, letters, limits, signal) => {
      const source = await open!(pdf, letters, limits, signal);
      const doc = await PDFDocument.load(pdf);
      const inside = Buffer.from(
        (doc.getPage(0).node.Contents() as PDFRawStream).contents ?? [],
      ).toString("latin1");
      const own = inside.includes("-100000000")
        ? CLIPS
        : picturesPage(doc) &&
          picturesPage(
            faults.jpegsAsTheyWere
              ? await PDFDocument.load(await jpegPicturesPdf())
              : doc,
          );
      if (own)
        return {
          ...source,
          draw: async (pages) => ({ pages: pages.map(() => own), end: "done" }),
        };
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
    expect(lines).toHaveLength(9);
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
    expect(await failed({})).toHaveLength(9);
  });

  it("names a JPEG that came with the colours of its file", async () => {
    const bad = await failed(played({ jpegsAsTheyWere: true }));
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatch(/^FAIL JPEGs keep the colours/);
    const svg = (hrefs: string[]) =>
      new TextEncoder().encode(
        hrefs.map((h) => `<image xlink:href="data:image/${h}"/>`).join(""),
      );
    const one = (kind: string, bytes: Uint8Array) =>
      `${kind};base64,${Buffer.from(bytes).toString("base64")}`;
    const png = (top: number[], low: number[]) =>
      one(
        "png",
        encodePngImage(
          16,
          16,
          "rgb8",
          Array.from({ length: 256 }, (_, n) => (n < 128 ? top : low)).flat(),
        ),
      );
    const right = png([220, 0, 0], [0, 0, 220]);
    const plain = one("jpeg", TURNED_ROUND_JPEG);
    expect(jpegPicturesProblem(svg([right, right, plain]))).toBeNull();
    expect(jpegPicturesProblem(svg([plain, right, plain]))).toMatch(
      /turned round is a JPEG still/,
    );
    expect(
      jpegPicturesProblem(svg([right, png([0, 0, 0], [0, 0, 0]), plain])),
    ).toMatch(/four inks is not red on top but 0 0 0/);
    expect(
      jpegPicturesProblem(svg([right, right, one("jpeg", QUARTER_TURN_JPEG)])),
    ).toMatch(/turn the last picture/);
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
