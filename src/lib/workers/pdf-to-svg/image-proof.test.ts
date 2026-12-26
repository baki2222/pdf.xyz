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
import { INK_TOLERANCE, printColoursProblem } from "./proof-print";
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

const SCREENED = PDFName.of("Screened");
/** Ghostscript, played: the same file, with a mark that it was here. */
const playedGhostscript = async (pdf: Uint8Array) => {
  const doc = await PDFDocument.load(pdf);
  doc.catalog.set(SCREENED, PDFName.of("Yes"));
  return doc.save();
};

interface PrintFaults {
  /** Ghostscript draws the layer that is off. */
  layerShown?: boolean;
  /** Ghostscript names the font anew. */
  otherFont?: boolean;
  /** The field is lost. */
  noField?: boolean;
}

type Three = [number, number, number];
const code = (colour: Three) =>
  `#${colour.map((n) => n.toString(16).padStart(2, "0")).join("")}`;
/** Four areas and a picture, in these colours. */
function printBoxes(cyan: Three, blue: Three, red: Three) {
  const picture = encodePngImage(
    16,
    16,
    "rgb8",
    Array.from({ length: 256 }, (_, n) => (n < 128 ? red : blue)).flat(),
  );
  return frame(`${[cyan, blue, red, cyan]
    .map(
      (fill, n) =>
        `<path transform="matrix(1,0,0,-1,0,200)" d="M${10 + 45 * n} 140H${50 + 45 * n}V180H${10 + 45 * n}Z" fill="${code(fill)}"/>`,
    )
    .join("\n")}
<g transform="matrix(5,0,0,5,60,100)">
<image id="image_1" width="16" height="16" xlink:href="data:image/png;base64,${Buffer.from(picture).toString("base64")}"/>
</g>`);
}
const SCREEN: [Three, Three, Three] = [
  [0, 174, 239],
  [46, 49, 146],
  [237, 28, 36],
];
/** What the image's mutool made of pure inks by itself (2026-12-27). */
const PLAIN_SUMS: [Three, Three, Three] = [
  [0, 255, 255],
  [0, 0, 255],
  [255, 0, 0],
];

/** The turned page with a field, after a look at what Ghostscript left of it. */
const printPage = (screened: boolean, faults: PrintFaults) =>
  TURNED.replace(
    /<text[\s\S]*<\/text>/,
    `<text xml:space="preserve" transform="matrix(1 0 -0 1 0 0)" font-size="20" font-family="${screened && faults.otherFont ? "Nimbus Sans" : "Noto Sans"}"><tspan y="60" x="40 51 62 73 84 95">Фонарь</tspan></text>
${screened && faults.noField ? "" : '<text xml:space="preserve" transform="matrix(1 0 -0 1 0 0)" font-size="12" font-family="Helvetica"><tspan y="120" x="40 51 62 73">Paid</tspan></text>'}
<path d="M180 140H220V180H180Z" fill="#00aeef"/>
${screened && faults.layerShown ? '<path d="M80 140H120V180H80Z" fill="#cc0000"/>' : ""}`,
  );

/** Answers for the page it is given: a turned one, a named layer, the proof. */
function played(
  faults: ProofPageFaults & {
    notTurned?: boolean;
    /** The JPEGs as they were before the engine changed the PDF. */
    jpegsAsTheyWere?: boolean;
  } & PrintFaults = {},
): PdfToSvgDeps {
  const { open } = mutoolProofDeps(faults);
  return {
    toScreenColours: playedGhostscript,
    open: async (pdf, letters, limits, signal) => {
      const source = await open!(pdf, letters, limits, signal);
      const doc = await PDFDocument.load(pdf);
      const inside = Buffer.from(
        (doc.getPage(0).node.Contents() as PDFRawStream).contents ?? [],
      ).toString("latin1");
      const screened = doc.catalog.has(SCREENED);
      const own = inside.includes("-100000000")
        ? CLIPS
        : inside.includes("/Gloss")
          ? printBoxes(...(screened ? SCREEN : PLAIN_SUMS))
          : doc.catalog.has(PDFName.of("AcroForm"))
            ? printPage(screened, faults)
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
    expect(lines).toHaveLength(13);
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
    expect(await failed({})).toHaveLength(13);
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

  it("names print colours that came as plain sums", async () => {
    const bad = await failed({ ...played(), toScreenColours: undefined });
    expect(bad).toEqual([
      "FAIL colours made for print look as they do on a screen: cyan is 00ffff, not near 00aeef",
    ]);
    // Each ink by itself, and the picture: no plain sum is within the bound.
    const said = (...colours: [Three, Three, Three]) =>
      printColoursProblem(new TextEncoder().encode(printBoxes(...colours)));
    const [cyan, blue, red] = SCREEN;
    expect(said(cyan, blue, red)).toBeNull();
    expect(said(cyan, PLAIN_SUMS[1], red)).toMatch(/^blue is 0000ff/);
    expect(said(cyan, blue, PLAIN_SUMS[2])).toMatch(/^red is ff0000/);
    // The same inks through a European profile (FOGRA39) are let through.
    expect(said([0, 158, 227], [45, 46, 131], [227, 6, 19])).toBeNull();
    expect(INK_TOLERANCE).toBeLessThan(36);
    const picture = printBoxes(...SCREEN).replace(
      /data:image[^"]+/,
      /data:image[^"]+/.exec(printBoxes(...PLAIN_SUMS))![0],
    );
    expect(printColoursProblem(new TextEncoder().encode(picture))).toMatch(
      /^the picture has ff0000/,
    );
  });

  it("names what a page in print colours lost on its way", async () => {
    const said = async (faults: PrintFaults) =>
      (await failed(played(faults))).join();
    expect(await said({ layerShown: true })).toMatch(/layer that is off/);
    expect(await said({ otherFont: true })).toMatch(
      /font is .*Nimbus Sans.*, not .*Noto Sans/,
    );
    expect(await said({ noField: true })).toMatch(/what the field says/);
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
