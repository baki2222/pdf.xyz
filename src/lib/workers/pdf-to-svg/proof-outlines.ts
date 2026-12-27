/**
 * The proof pages of letters drawn with an outline (`./letter-outlines`), and
 * their judge. Page 1: one word that is yellow with a red edge, one that is a
 * line only, and one with no line at all; a narrow one, one on a page made
 * twice as large, and one that cuts an area and is drawn again as a line.
 * Page 2: a line of dashes, on a page made twice as large, and a box with the
 * same line. Page 3: a word with both on a page made four times smaller, as
 * the programs that print to a PDF do it.
 *
 * `image-proof.test.ts` plays the drawings mutool made of these three.
 */
import JSZip from "jszip";
import { PDFDocument, PDFName } from "pdf-lib";
import type { SvgLetters } from "@/lib/jobs/pdf-to-svg-options";
import { matrixOf, numbersOf, sizeOf } from "./shape";

const PAGES = [
  "q BT /F 40 Tf 7 Tr 120 140 Td (Cut) Tj ET\n" +
    "0 1 1 rg 100 100 100 100 re f Q\n" +
    "BT /F 40 Tf 1 w 1 Tr 120 140 Td (Cut) Tj ET\n" +
    "q 0 1 1 RG BT /F 40 Tf 2 w 1 Tr 50 Tz 120 90 Td (Slim) Tj ET Q\n" +
    "q 2 0 0 2 0 0 cm 1 0 1 RG BT /F 10 Tf 1 w 1 Tr 60 20 Td (Twin) Tj ET Q\n" +
    "BT /F 40 Tf 3 w 1 0 0 RG 1 1 0 rg 2 Tr 20 140 Td (Edge) Tj\n" +
    "1 w 0 0 1 RG 1 Tr 0 -50 Td (Line) Tj\n" +
    "0 1 0 rg 0 Tr 0 -50 Td (Full) Tj ET\n",
  "q 2 0 0 2 0 0 cm 1 0 1 RG 1 w [3 2] 1 d BT /F 20 Tf 1 Tr 10 50 Td (T) Tj ET\n" +
    "0 0 1 RG 10 10 30 20 re S Q\n",
  "q .24 0 0 .24 0 0 cm\n8.3333 w 1 0 0 RG 1 1 0 rg\n" +
    "BT /F 166.667 Tf 2 Tr\n83.333 416.667 Td (Tw) Tj ET Q\n",
];

export async function outlinesPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const font = context.obj({
    F: {
      Type: "Font",
      Subtype: "Type1",
      BaseFont: "Helvetica-Bold",
      Encoding: "WinAnsiEncoding",
    },
  });
  for (const content of PAGES) {
    const page = doc.addPage([200, 200]);
    page.node.normalize();
    page.node.Resources()!.set(PDFName.of("Font"), font);
    page.node.set(
      PDFName.of("Contents"),
      context.register(context.stream(content)),
    );
  }
  return doc.save();
}

/**
 * Every painting of each page: its fill, its line, and how wide that and its
 * dashes are on the page. Letters as shapes are one path each, so there those
 * that follow each other with the same paint are one.
 */
const WANT: Readonly<Record<SvgLetters, readonly string[]>> = {
  text: [
    "Cut: #ffffff -, #00ffff -, Cut: none #000000 1, Slim: none #00ffff 2, Twin: none #ff00ff 2, " +
      "Edge: #ffff00 #ff0000 3, Line: none #0000ff 1, Full: #00ff00 -",
    "T: none #ff00ff 2 (6 4 from 2), none #0000ff 2 (6 4 from 2)",
    "Tw: #ffff00 #ff0000 2",
  ],
  shapes: [
    "#ffffff -, #00ffff -, none #000000 1, none #00ffff 2, none #ff00ff 2, " +
      "#ffff00 -, none #ff0000 3, none #0000ff 1, #00ff00 -",
    "none #ff00ff 2 (6 4 from 2), none #0000ff 2 (6 4 from 2)",
    "#ffff00 -, none #ff0000 2",
  ],
};

function paintsIn(svg: string): string {
  const found: string[] = [];
  for (const [, , attrs, words] of svg.matchAll(
    /<(text|path)\b([^>]*)>(?:((?:<tspan[^>]*>[^<]*<\/tspan>)+)<\/text>)?/g,
  )) {
    const get = (name: string) =>
      new RegExp(` ${name}="([^"]*)"`).exec(attrs!)?.[1];
    const size = sizeOf(matrixOf(get("transform")?.replace(/ /g, ",")));
    // As long as it is on the page.
    const on = (value: string | undefined) =>
      numbersOf(value ?? "")
        .map((n) => Number((n * size).toFixed(1)))
        .join(" ");
    const dash = on(get("stroke-dasharray"));
    const said = [
      ...(words ? [`${words.replace(/<[^>]*>/g, "")}:`] : []),
      get("fill") ?? "#000000",
      get("stroke") ?? "-",
      ...(get("stroke") ? [on(get("stroke-width"))] : []),
      ...(dash ? [`(${dash} from ${on(get("stroke-dashoffset")) || 0})`] : []),
    ].join(" ");
    if (found.at(-1) !== said) found.push(said);
  }
  return found.join(", ");
}

/** What is wrong with the ZIP of {@link outlinesPdf}'s pages, or null. */
export async function outlinesProblem(
  bytes: Uint8Array,
  letters: SvgLetters,
  compare: readonly number[] = [],
): Promise<string | null> {
  const files = Object.values((await JSZip.loadAsync(bytes)).files);
  if (files.length !== PAGES.length) return `it has ${files.length} pages`;
  for (const [n, file] of files.entries()) {
    const has = paintsIn(await file.async("string"));
    if (has !== WANT[letters][n]) return `page ${n + 1} has ${has}`;
  }
  // Its narrow word: whether the page is narrow or the letters are is not told.
  return compare.join() === "1"
    ? null
    : `the pages to compare are ${compare.join(", ") || "none"}`;
}
