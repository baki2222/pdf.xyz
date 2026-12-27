/**
 * The in-image proof of PDF to SVG (`pnpm worker:svg-proof`): jobs through the
 * registry and the executor's order, on the reader the caller gives. The
 * script gives it the image's own mutool; `image-proof.test.ts` a played one,
 * to prove that this judge can say no.
 */
import JSZip from "jszip";
import { PDFDocument, PDFName, PDFString, degrees, rgb } from "pdf-lib";
import {
  PDF_TO_SVG_TOOL,
  SVG_LETTERS,
  type SvgLetters,
} from "@/lib/jobs/pdf-to-svg-options";
import type { PdfToSvgResultMeta } from "@/lib/jobs/pdf-to-svg-results";
import { svgPageFileName, svgZipName } from "@/lib/pdf/svg-file-names";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import { resolveWorkerArtifactManifest } from "../artifacts";
import { runThroughExecutorOrder } from "../capability-chain";
import { createProcessorRegistry } from "../processor";
import { resolveWorkerSoundness } from "../soundness";
import type { PdfToSvgDeps } from "./engine";
import {
  SVG_PROOF_BOX,
  SVG_PROOF_WORD,
  svgProofPdf,
  svgProofProblem,
} from "./proof";
import {
  clipsPdf,
  clipsProblem,
  jpegPicturesPdf,
  jpegPicturesProblem,
} from "./proof-pictures";
import { columnPdf, columnProblem } from "./proof-column";
import {
  lostPicturePdf,
  lostPictureProblem,
  unseenPictureProblem,
} from "./proof-lost-pictures";
import { outlinesPdf, outlinesProblem } from "./proof-outlines";
import { tilesPdf, tilesProblem } from "./proof-tiles";
import {
  controlProblem,
  lettersPdf,
  lostWord,
  measureProblem,
  wordsInZip,
} from "./proof-letters";
import {
  printColoursPdf,
  printColoursProblem,
  printPagePdf,
  printPageProblem,
  printWordFont,
} from "./proof-print";

/** What an SVG looks like that nothing was drawn in. */
const EMPTY_PAGE = `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="200pt" height="200pt" viewBox="0 0 200 200">
</svg>
`;
const green = rgb(10 / 255, 125 / 255, 50 / 255);

/** A 200 by 300 page that is shown turned, so 300 wide and 200 high. */
export async function turnedPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await embedDrawingFont(doc, [SVG_PROOF_WORD], "sans");
  const page = doc.addPage([200, 300]);
  page.setRotation(degrees(90));
  page.drawText(SVG_PROOF_WORD, {
    x: 60,
    y: 40,
    size: 20,
    font,
    rotate: degrees(90),
  });
  return doc.save();
}

/** Names with the characters that mean something in markup. */
const ODD_NAMES = [
  'Plan "A" <b onclick="1">&',
  // One that ends its own quotes and goes on as a page would.
  'Plan">\n<path d="M0 0H200V200H0Z" fill="#ff0000"/><g data-name="b',
] as const;

/** A box in a layer of this name. */
export async function oddLayerPdf(
  name: string = ODD_NAMES[0],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const layer = doc.context.register(
    doc.context.obj({
      Type: "OCG",
      Name: PDFString.of(name),
    }),
  );
  doc.catalog.set(
    PDFName.of("OCProperties"),
    doc.context.obj({ OCGs: [layer], D: { ON: [layer], Order: [layer] } }),
  );
  page.drawRectangle({ x: 20, y: 40, width: 60, height: 60, color: green });
  page.node.normalize();
  page.node
    .Resources()!
    .set(PDFName.of("Properties"), doc.context.obj({ MC0: layer }));
  const contents = page.node.Contents()!;
  const mark = (text: string) => doc.context.register(doc.context.stream(text));
  page.node.set(
    PDFName.of("Contents"),
    doc.context.obj([
      mark("/OC /MC0 BDC\n"),
      ...("asArray" in contents ? contents.asArray() : [contents]),
      mark("\nEMC\n"),
    ]),
  );
  return doc.save();
}

/** What is wrong with the ZIP of pages 1 and 3 of `svgProofPdf(3)`, or null. */
export async function svgZipProblem(
  bytes: Uint8Array,
  letters: SvgLetters,
  stem: string,
): Promise<string | null> {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files);
  const want = [1, 3].map((page) => svgPageFileName(stem, page, 3));
  if (names.join() !== want.join()) return `its files are ${names.join(", ")}`;
  for (const name of names) {
    const problem = svgProofProblem(
      await zip.file(name)!.async("uint8array"),
      letters,
    );
    if (problem) return `${name}: ${problem}`;
  }
  return null;
}

const turnedProblem = (bytes: Uint8Array): string | null => {
  const svg = new TextDecoder().decode(bytes);
  if (!/^<svg [^>]*\bwidth="300pt" height="200pt"/.test(svg))
    return "the page is not turned";
  return svg.includes(SVG_PROOF_WORD) ? null : "the word is missing";
};

const oddLayerProblem = (bytes: Uint8Array): string | null => {
  const svg = new TextDecoder().decode(bytes);
  if (/onclick|<b\b|Plan|ff0000/i.test(svg)) return "the layer's name is in it";
  return svg.includes(`fill="${SVG_PROOF_BOX}"`) ? null : "the box is missing";
};

export interface ProofRuns {
  /** The deps the daemon gives this tool: the engine in its own process. */
  daemon: PdfToSvgDeps;
  /** The control: Ghostscript without the step that puts the letters back. */
  withoutLetters: PdfToSvgDeps;
  /** The control: Ghostscript without the look for a picture it left out. */
  withoutPictures: PdfToSvgDeps;
}

export async function runSvgImageProof(
  deps: PdfToSvgDeps,
  { daemon, withoutLetters, withoutPictures }: ProofRuns,
  env: Record<string, string | undefined> = process.env,
): Promise<{ ok: boolean; lines: string[] }> {
  const lines: string[] = [];
  let ok = true;
  const job = (
    pdf: Uint8Array,
    options: Record<string, unknown>,
    engine: PdfToSvgDeps,
  ) =>
    runThroughExecutorOrder({
      tool: PDF_TO_SVG_TOOL,
      input: {
        bytes: pdf,
        filename: "proof.pdf",
        contentType: "application/pdf",
      },
      options,
      registry: createProcessorRegistry({ pdfToSvg: engine }),
      soundness: resolveWorkerSoundness(env),
      manifest: resolveWorkerArtifactManifest(env),
    });
  const check = async (
    name: string,
    pdf: Uint8Array,
    options: Record<string, unknown>,
    file: string,
    problemOf: (
      bytes: Uint8Array,
      found: PdfToSvgResultMeta | undefined,
    ) => string | null | Promise<string | null>,
    /** The control: the judge must refuse this one. */
    refused = false,
    engine: PdfToSvgDeps = deps,
  ) => {
    let problem: string | null;
    try {
      const ran = await job(pdf, options, engine);
      if (ran.stage !== "delivered") {
        problem = `the job ended as ${ran.stage}`;
        refused = false;
      } else if (ran.artifact.filename !== file)
        problem = `the file is called ${ran.artifact.filename}`;
      else
        problem = await problemOf(ran.artifact.bytes, ran.result.results?.svg);
    } catch (error) {
      problem = (error as Error).message.split("\n")[0]!;
      refused = false;
    }
    const good = refused ? problem !== null : problem === null;
    if (!good) ok = false;
    lines.push(
      `${good ? "ok  " : "FAIL"} ${name}${problem ? `: ${problem}` : ""}`,
    );
  };

  const one = await svgProofPdf();
  const three = await svgProofPdf(3);
  for (const letters of SVG_LETTERS) {
    await check(
      `one page, letters as ${letters}`,
      one,
      { letters },
      "proof.svg",
      (bytes) => svgProofProblem(bytes, letters),
    );
    await check(
      `pages 1 and 3 of 3 in a ZIP, letters as ${letters}`,
      three,
      { letters, pages: "1,3" },
      svgZipName("proof"),
      (bytes) => svgZipProblem(bytes, letters, "proof"),
    );
  }
  await check(
    "a turned page stands upright",
    await turnedPdf(),
    { letters: "text" },
    "proof.svg",
    turnedProblem,
  );
  for (const [n, name] of ODD_NAMES.entries())
    await check(
      `a layer's name stays out of the file (${n + 1} of ${ODD_NAMES.length})`,
      await oddLayerPdf(name),
      { letters: "shapes" },
      "proof.svg",
      oddLayerProblem,
    );
  await check(
    "a repeating pattern has every part of its tile, and nothing past its box",
    await tilesPdf(),
    { letters: "shapes" },
    "proof.svg",
    tilesProblem,
  );
  for (const letters of SVG_LETTERS)
    await check(
      `letters as ${letters} keep their outline, its width and its dashes`,
      await outlinesPdf(),
      { letters },
      svgZipName("proof"),
      (bytes, found) => outlinesProblem(bytes, letters, found?.compare),
    );
  // "Blank" is said of the PDF's page, not of our file.
  const blankPdf = await PDFDocument.create();
  blankPdf.addPage([200, 200]);
  await check(
    "a page with nothing on it is called blank",
    await blankPdf.save(),
    { letters: "shapes" },
    "proof.svg",
    (_, found) => (found?.empty?.join() === "1" ? null : "it is not"),
  );
  const nothingComes: PdfToSvgDeps = {
    ...deps,
    open:
      deps.open &&
      (async (...args) => ({
        ...(await deps.open!(...args)),
        draw: async (pages) => ({
          pages: pages.map(() => EMPTY_PAGE),
          end: "done",
        }),
      })),
  };
  const refusal = await job(one, { letters: "shapes" }, nothingComes).catch(
    () => null,
  );
  const said =
    refusal?.stage === "failed" ? refusal.result.error.message : "no refusal";
  const honest = said.includes("the page could not be drawn");
  if (!honest) ok = false;
  lines.push(
    `${honest ? "ok  " : "FAIL"} a page of which nothing came is not called blank: ${said}`,
  );
  await check(
    "JPEGs keep the colours and the side up the PDF gives them",
    await jpegPicturesPdf(),
    { letters: "shapes" },
    "proof.svg",
    jpegPicturesProblem,
  );
  await check(
    "a clip to everything, and one with a hole",
    await clipsPdf(),
    { letters: "shapes" },
    "proof.svg",
    clipsProblem,
  );
  await check(
    "letters in a column stand where the PDF has them",
    await columnPdf(),
    { letters: "text" },
    "proof.svg",
    columnProblem,
  );
  await check(
    "colours made for print look as they do on a screen",
    await printColoursPdf(),
    { letters: "shapes" },
    "proof.svg",
    printColoursProblem,
  );
  // The same page twice: what Ghostscript may not change is read from the one
  // it never touched.
  let font: string | undefined;
  const sameButColours = (bytes: Uint8Array) =>
    printPageProblem(bytes, (font ??= printWordFont(bytes)));
  await check(
    "a turned and cut page with a field and a layer, in screen colours",
    await printPagePdf(false),
    { letters: "text" },
    "proof.svg",
    sameButColours,
  );
  await check(
    "the same page in print colours: nothing but those has changed",
    await printPagePdf(true),
    { letters: "text" },
    "proof.svg",
    sameButColours,
  );
  let words: string[][] = [];
  await check(
    "three alphabets in screen colours: the words mutool can write",
    await lettersPdf(false),
    { letters: "text" },
    svgZipName("proof"),
    async (bytes) => measureProblem((words = await wordsInZip(bytes))),
  );
  const inks = await lettersPdf(true);
  await check(
    "the same pages in print colours, as the daemon runs them: no word is lost",
    inks,
    { letters: "text" },
    svgZipName("proof"),
    async (bytes) => lostWord(words, await wordsInZip(bytes)),
    false,
    daemon,
  );
  await check(
    "control: without its last step Ghostscript spoils words on each page it should",
    inks,
    { letters: "text" },
    svgZipName("proof"),
    async (bytes) => controlProblem(words, await wordsInZip(bytes)),
    false,
    withoutLetters,
  );
  const pictures = await lostPicturePdf();
  await check(
    "a page whose picture Ghostscript left out is named, and is not in the ZIP",
    pictures,
    { letters: "shapes" },
    svgZipName("proof"),
    lostPictureProblem,
    false,
    daemon,
  );
  await check(
    "control: without that look the page comes, and has no picture",
    pictures,
    { letters: "shapes" },
    svgZipName("proof"),
    unseenPictureProblem,
    false,
    withoutPictures,
  );
  await check(
    "control: without Ghostscript the print colours are refused",
    await printColoursPdf(),
    { letters: "shapes" },
    "proof.svg",
    printColoursProblem,
    true,
    { ...deps, toScreenColours: undefined },
  );
  await check(
    "control: another page is refused",
    await turnedPdf(),
    { letters: "shapes" },
    "proof.svg",
    (bytes) => svgProofProblem(bytes, "shapes"),
    true,
  );
  return { ok, lines };
}
