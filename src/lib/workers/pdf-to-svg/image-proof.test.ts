// @vitest-environment node
// @native-canvas
/**
 * The judge of `pnpm worker:svg-proof`, over a played mutool: it passes on
 * today's processor and names each check that fails. The real mutool runs in
 * the image (container.yml).
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  type PDFArray,
  type PDFString,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  mutoolProofDeps,
  mutoolProofPage,
  type ProofPageFaults,
} from "@/tests/svg-proof-page";
import { ghostscriptCopy } from "@/tests/gs-written-pdf";
import { encodePngImage } from "../pdf-office-export/png-encode";
import { loadNodePdfjs } from "../pdf-office-export/pdfjs-node";
import type { LettersReader } from "../text-layer/after-ghostscript";
import { LETTERS_PROBE_WORDS } from "../text-layer/letters-capability";
import type { SvgLetters } from "@/lib/jobs/pdf-to-svg-options";
import { mutoolTiles } from "@/tests/mutool-tile";
import recordings from "@/tests/fixtures/pdf-to-svg/outlined-letters.json";
import type { PdfToSvgDeps, SvgSource } from "./engine";
import { runSvgImageProof } from "./image-proof";
import type { PopplerExec } from "../page-pictures/after-ghostscript";
import {
  leaveOutPictures,
  playedPoppler,
} from "@/tests/fixtures/lost-pictures/play";
import { createToScreenColours } from "./native";
import { PROOF_TILES } from "./proof-tiles";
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
 * The column as a MuPDF (1.28) wrote it: each letter's place on its baseline,
 * half a letter to the left of the column's middle and 0.88 of one below its
 * own top edge.
 */
const COLUMN = frame(
  `<text xml:space="preserve" transform="matrix(1 0 -0 1 0 200)" font-size="20" font-family="NotoSans-Regular-9742" writing-mode="tb"><tspan x="90" y="-162.4 -142.4 -122.4 -102.4 -82.4 -62.4">&#x0424;&#x043e;&#x043d;&#x0430;&#x0440;&#x044c;</tspan></text>`,
);
const inColumn = (doc: PDFDocument) =>
  doc.context
    .enumerateIndirectObjects()
    .some(
      ([, one]) =>
        one instanceof PDFDict &&
        one.get(PDFName.of("Encoding")) === PDFName.of("Identity-V"),
    );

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
/**
 * Ghostscript, played: the same file, with a mark that it was here and its
 * letters as Ghostscript leaves them.
 */
const playedGhostscript = (
  readLetters?: LettersReader,
  poppler: PopplerExec = playedPoppler,
) =>
  createToScreenColours("gs", {
    poppler,
    ghostscript: async (_command, args) => {
      const doc = await PDFDocument.load(readFileSync(args.at(-1)!));
      doc.catalog.set(SCREENED, PDFName.of("Yes"));
      const diagnostics = leaveOutPictures(doc);
      writeFileSync(
        args.at(-2)!.split("=")[1]!,
        await ghostscriptCopy(await doc.save()),
      );
      return { code: 0, timedOut: false, diagnostics };
    },
    ...(readLetters ? { readLetters } : {}),
  });

/** Is the first thing on the first page a box in an ink? */
function paintsInks(doc: PDFDocument): boolean {
  const first = doc.getPage(0).node.Contents() as PDFArray;
  const box = first.lookup(0) as PDFRawStream;
  return Buffer.from(box.contents).toString("latin1").includes(" k ");
}

/** A page's own content, as text. */
const contentOf = (doc: PDFDocument) => {
  const contents = doc.getPage(0).node.Contents() as
    PDFRawStream | PDFArray | undefined;
  if (!contents) return null;
  const streams =
    "asArray" in contents
      ? contents.asArray().map((_, n) => contents.lookup(n) as PDFRawStream)
      : [contents];
  return streams
    .map(({ contents: bytes }) => Buffer.from(bytes ?? []).toString("latin1"))
    .join("\n");
};

/** The box in a layer, whose name mutool writes as it stands. */
function layerPage(doc: PDFDocument): string | null {
  const [name] = doc.context
    .enumerateIndirectObjects()
    .flatMap(([, one]) =>
      one instanceof PDFDict &&
      one.get(PDFName.of("Type")) === PDFName.of("OCG")
        ? [(one.lookup(PDFName.of("Name")) as PDFString).decodeText()]
        : [],
    );
  return name === undefined
    ? null
    : frame(`<g id="layer_1" data-name="${name}">
<path transform="matrix(1,0,0,-1,0,200)" d="M20 40V100H80V40Z" fill="#0a7d32"/>
</g>`);
}

/** The pages of `outlinesPdf`, as mutool drew them. */
const OUTLINES = [
  recordings["proof-page"],
  recordings.dash,
  recordings.fillstroke,
];

/** Does every pattern hand its drawing to a form? */
const tilesInForms = (doc: PDFDocument) =>
  doc.context
    .enumerateIndirectObjects()
    .every(
      ([, one]) =>
        !(one instanceof PDFRawStream) ||
        !one.dict.has(PDFName.of("PatternType")) ||
        Buffer.from(one.contents).toString("latin1") === "/T Do",
    );

/** The letters of a page as a reader of its tables gets them, and its box. */
async function lettersPage(pdf: Uint8Array, page: number, box: string) {
  const { getDocument } = await loadNodePdfjs();
  const task = getDocument({ data: pdf.slice(), verbosity: 0 });
  const { items } = await (
    await (await task.promise).getPage(page)
  ).getTextContent();
  await task.destroy();
  const text = Array.from(
    items.map((item) => ("str" in item ? item.str : "")).join(""),
  );
  return frame(`<text xml:space="preserve" transform="matrix(1 0 -0 1 0 0)" font-size="9" font-family="Noto Sans"><tspan y="60" x="${text.map((_, n) => n).join(" ")}">${text.map((c) => `&#x${c.codePointAt(0)!.toString(16)};`).join("")}</tspan></text>
<path d="M4 176H24V196H4Z" fill="${box}"/>`);
}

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
    /** The tiles as they were before the engine changed the PDF. */
    tilesAsTheyWere?: boolean;
    /** The second drawing of outlined letters is as the first when it is this. */
    noOther?: SvgLetters;
    /** Every page is called blank when asked. */
    blind?: boolean;
    /** What mutool draws for the column. */
    column?: string;
  } & PrintFaults = {},
): PdfToSvgDeps {
  const { open } = mutoolProofDeps(faults);
  return {
    toScreenColours: playedGhostscript(),
    open: async (pdf, letters, limits, signal) => {
      const source: SvgSource = {
        ...(await open!(pdf, letters, limits, signal)),
        // Every page here has something on it but the one without content.
        blank: async (original, pages) =>
          contentOf(await PDFDocument.load(original)) === null || faults.blind
            ? [...pages]
            : [],
      };
      const doc = await PDFDocument.load(pdf);
      const content = contentOf(doc);
      const inside = content ?? "";
      if (inside.includes("(Edge)"))
        return {
          ...source,
          draw: async (pages, _ms, as = letters) => ({
            pages: pages.map(
              (n) => OUTLINES[n - 1]![as === faults.noOther ? letters : as],
            ),
            end: "done",
          }),
        };
      const screened = doc.catalog.has(SCREENED);
      if (inside.includes("(Page with a picture)"))
        return {
          ...source,
          draw: async (pages) => ({
            pages: pages.map((n) =>
              frame(
                `<path d="M0 0H9V9Z"/>\n${
                  doc
                    .getPage(n - 1)
                    .node.Resources()!
                    .lookup(PDFName.of("XObject"), PDFDict)
                    .keys().length
                    ? `<image id="image_1" width="16" height="16" xlink:href="data:image/jpeg;base64,${Buffer.from(TURNED_ROUND_JPEG).toString("base64")}"/>`
                    : ""
                }`,
              ),
            ),
            end: "done",
          }),
        };
      if (doc.getPageCount() === LETTERS_PROBE_WORDS.length)
        return {
          ...source,
          draw: async (pages) => ({
            pages: await Promise.all(
              pages.map((page) =>
                lettersPage(
                  pdf,
                  page,
                  // By itself mutool makes the plain sum of an ink.
                  screened || !paintsInks(doc) ? "#00aeef" : "#00ffff",
                ),
              ),
            ),
            end: "done",
          }),
        };
      const own =
        content === null
          ? frame("")
          : inside.includes("/P0 scn")
            ? mutoolTiles(PROOF_TILES, {
                inForms: tilesInForms(doc) && !faults.tilesAsTheyWere,
              })
            : inside.includes("-100000000")
              ? CLIPS
              : !doc.catalog.has(PDFName.of("AcroForm")) &&
                  inside.includes("/OC /MC0")
                ? layerPage(doc)
                : inColumn(doc)
                  ? (faults.column ?? COLUMN)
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

const bare: PdfToSvgDeps = {
  ...played(),
  toScreenColours: playedGhostscript(async () => null),
};
const unseen: PdfToSvgDeps = {
  ...played(),
  toScreenColours: playedGhostscript(undefined, () =>
    Promise.reject(new Error("not asked")),
  ),
};
const failed = async (
  deps: PdfToSvgDeps,
  runs: Partial<Parameters<typeof runSvgImageProof>[1]> = {},
) => {
  const { ok, lines } = await runSvgImageProof(
    deps,
    { daemon: deps, withoutLetters: bare, withoutPictures: unseen, ...runs },
    {},
  );
  const bad = lines.filter((line) => line.startsWith("FAIL"));
  expect(ok).toBe(bad.length === 0);
  return bad;
};

describe("runSvgImageProof", () => {
  it("passes on a mutool that draws the pages, and its control is refused", async () => {
    const { ok, lines } = await runSvgImageProof(
      played(),
      {
        daemon: played(),
        withoutLetters: bare,
        withoutPictures: unseen,
      },
      {},
    );
    expect(lines.filter((line) => line.startsWith("FAIL"))).toEqual([]);
    expect(ok).toBe(true);
    expect(lines).toHaveLength(25);
    expect(lines.at(-1)).toMatch(/^ok {3}control: another page is refused: ./);
  });

  it("names a picture that is upside down", async () => {
    const bad = await failed(played({ upsideDown: true }));
    expect(bad).toHaveLength(4);
    expect(bad[0]).toMatch(/upside down/);
  });

  it.each([
    [
      "that stands beside its place",
      'x="90"',
      'x="80"',
      /^FAIL letters in a column.*letter 1 stands at 90\.0 20\.0, not 100 20$/,
    ],
    ["with a letter too high", "-62.4", "-60", /letter 6 stands at 100\.0 122/],
    ["that is a line", ' writing-mode="tb"', "", /are in a line$/],
    ["with another letter", "&#x0424;", "&#x0425;", /the letters changed$/],
  ])("names a column %s", async (_, from, to, said) => {
    const column = COLUMN.replace(from, to);
    expect(column).not.toBe(COLUMN);
    expect((await failed(played({ column }))).join()).toMatch(said);
  });

  it("names a page that is not turned", async () => {
    expect((await failed(played({ notTurned: true }))).join()).toMatch(
      /a turned page stands upright: the page is not turned/,
    );
  });

  it("says no when nothing can draw, the control included", async () => {
    expect(
      await failed({}, { withoutLetters: {}, withoutPictures: {} }),
    ).toHaveLength(25);
  });

  // One run of the whole proof in each test: together they came near the time
  // a test may take on a slow machine.
  it.each([
    [
      "a tile that is not cut",
      { tilesAsTheyWere: true },
      /^FAIL a repeating pattern .* is #00ff00 at /,
    ],
    // The bare numbers of the first drawing: right on a page of its own size.
    [
      "a lost outline of letters as text",
      { noOther: "shapes" },
      /^FAIL letters as text keep .*page 1 has .* Edge: #ffff00 -, Edge: #ff/,
    ],
    [
      "a lost outline of letters as shapes",
      { noOther: "text" },
      /^FAIL letters as shapes keep .*page 1 has .* none #ff00ff 1,/,
    ],
    [
      "a page called blank of which nothing came",
      { blind: true },
      /^FAIL a page of which nothing came is not called blank: no/,
    ],
  ] as const)("names %s", async (_, fault, said) => {
    const bad = await failed(played(fault));
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatch(said);
  });

  it("names a blank page that is not called blank", async () => {
    const never = played();
    const bad = await failed({
      ...never,
      open: async (...args) => ({
        ...(await never.open!(...args)),
        blank: async () => [],
      }),
    });
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatch(/^FAIL a page with nothing on it is called blank/);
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
    const bad = await failed(
      { ...played(), toScreenColours: undefined },
      { daemon: played() },
    );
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

  it.each<[string, PrintFaults, RegExp]>([
    ["its hidden layer", { layerShown: true }, /layer that is off/],
    [
      "its font",
      { otherFont: true },
      /font is .*Nimbus Sans.*, not .*Noto Sans/,
    ],
    ["its field", { noField: true }, /what the field says/],
  ])(
    "names a page in print colours that lost %s on its way",
    async (_, faults, said) => {
      expect((await failed(played(faults))).join()).toMatch(said);
    },
  );

  it("names a word Ghostscript spoiled", async () => {
    const spoiled = await failed(played(), { daemon: bare });
    expect(spoiled).toHaveLength(1);
    expect(spoiled[0]).toMatch(
      /^FAIL the same pages in print colours.*: .+ is lost on page 1$/,
    );
  });

  it("names a run that did not take the way through Ghostscript", async () => {
    // It proves nothing about that way.
    const around = await failed(played(), {
      daemon: { ...played(), toScreenColours: undefined },
    });
    expect(around).toHaveLength(2);
    expect(around[0]).toMatch(/page 1 has no cyan box$/);
    expect(around[1]).toMatch(/pages 1,2,3 were made, none named$/);
  });

  it("names a control that spoils no word", async () => {
    const whole = await failed(played(), { withoutLetters: played() });
    expect(whole).toHaveLength(1);
    expect(whole[0]).toMatch(
      /^FAIL control: without its last step.*no word on page 1 and 2 and 4 and 5$/,
    );
  });

  it("names a page that came without its picture", async () => {
    // As it is when the look at the pages is not there.
    const blind = await failed(played(), { daemon: unseen });
    expect(blind).toHaveLength(1);
    expect(blind[0]).toMatch(
      /^FAIL a page whose picture .* pages 1,2,3 were made, none named$/,
    );
  });

  it("names a control that lost no picture", async () => {
    const seen = await failed(played(), { withoutPictures: played() });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^FAIL control: without that look .* not all$/);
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
