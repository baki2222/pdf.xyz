/**
 * What the start-up proof (`./capability`) and the deployment proofs
 * (`scripts/worker-svg-proof.ts`, `scripts/worker-prove-tools.ts`) send PDF to
 * SVG, and how they judge the file that comes back (2026-12-27).
 *
 * One page with a word, a box and a picture that is see-through at the bottom:
 * the three a converter can lose. poppler's own SVG writer, in the same image,
 * draws such a picture upside down, so the verdict reads the picture's pixels
 * and where its top row lands. It shares nothing with the code that wrote the
 * file.
 */
import { PDFDocument, rgb } from "pdf-lib";
import type { SvgLetters } from "@/lib/jobs/pdf-to-svg-options";
import { drawRasterImage, embedRasterImage } from "@/lib/pdf/raster-image";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import { decodePng } from "@/lib/png-probe";
import { encodePngImage } from "../pdf-office-export/png-encode";

export const SVG_PROOF_WORD = "Lantern";
export const SVG_PROOF_BOX = "#0a7d32";
const PAGE = 200;
/** The picture's square on the page, from the top left, in points. */
const SPOT = { x: 120, y: 100, side: 60 } as const;
const PIXELS = 16;

/** Red over blue; solid at the top, half see-through at the bottom. */
function picture(): Uint8Array {
  const samples: number[] = [];
  for (let y = 0; y < PIXELS; y++)
    for (let x = 0; x < PIXELS; x++)
      samples.push(...(y < PIXELS / 2 ? [220, 0, 0, 255] : [0, 0, 220, 128]));
  return encodePngImage(PIXELS, PIXELS, "rgba8", samples);
}

/** `pages` of the same page, for the proofs that ask for more than one. */
export async function svgProofPdf(pages = 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await embedDrawingFont(doc, [SVG_PROOF_WORD], "sans");
  const image = await embedRasterImage(doc, picture(), "png");
  for (let n = 0; n < pages; n++) {
    const page = doc.addPage([PAGE, PAGE]);
    page.drawText(SVG_PROOF_WORD, { x: 20, y: 160, size: 20, font });
    page.drawRectangle({
      x: 20,
      y: 40,
      width: 60,
      height: 60,
      color: rgb(10 / 255, 125 / 255, 50 / 255),
    });
    await drawRasterImage(page, image, {
      x: SPOT.x,
      y: PAGE - SPOT.y - SPOT.side,
      width: SPOT.side,
      height: SPOT.side,
    });
  }
  return doc.save();
}

const near = (a: number, b: number, by = 1) => Math.abs(a - b) <= by;

/** The pictures of an SVG: their pixels, and the matrix that places them. */
function pictures(svg: string) {
  return [...svg.matchAll(/<image\b[^>]*>/g)].map(([tag]) => {
    const data = /href="data:image\/png;base64,([^"]+)"/.exec(tag)?.[1];
    const matrix = /transform="matrix\(([^)]+)\)"/.exec(tag)?.[1];
    if (!data || !matrix) throw new Error("a picture is not a placed PNG");
    const png = decodePng(new Uint8Array(Buffer.from(data, "base64")));
    const [a, b, c, d, e, f] = matrix.split(/[\s,]+/).map(Number);
    return {
      ...png,
      upright: a! > 0 && d! > 0 && near(b!, 0, 0.01) && near(c!, 0, 0.01),
      box: [e!, f!, a! * png.width, d! * png.height] as const,
      at: (x: number, y: number) => [
        ...png.data.subarray(
          (y * png.width + x) * 4,
          (y * png.width + x) * 4 + 4,
        ),
      ],
    };
  });
}

/** What is wrong with a page of {@link svgProofPdf}, or null. */
export function svgProofProblem(
  bytes: Uint8Array,
  letters: SvgLetters,
): string | null {
  const svg = new TextDecoder().decode(bytes);
  if (!/^<svg [^>]*\bwidth="200pt" height="200pt"/.test(svg.trimStart()))
    return "it is not an SVG of 200 by 200 points";
  if (!svg.trimEnd().endsWith("</svg>")) return "it has no end";
  if (/<(?:use|script|a|foreignObject)\b|\son\w+=/i.test(svg))
    return "it holds something it may not";

  const colourless = [...svg.matchAll(/<path\b[^>]*>/g)].filter(
    ([tag]) => !tag.includes(SVG_PROOF_BOX),
  ).length;
  const words = [...svg.matchAll(/>([^<]*)</g)].map((m) => m[1]).join("");
  if (letters === "shapes") {
    if (/<text\b/.test(svg)) return "the letters are not shapes";
    if (colourless < SVG_PROOF_WORD.length) return "a letter is missing";
  } else if (!/<text\b/.test(svg) || !words.includes(SVG_PROOF_WORD))
    return "the word is not text";
  if (!svg.includes(`fill="${SVG_PROOF_BOX}"`)) return "the box is missing";

  const [first, second, ...more] = pictures(svg);
  if (!first || !second || more.length > 0)
    return "there is not one picture with one mask";
  if (!/<mask\b[^>]*>[\s\S]*?<image\b/.test(svg)) return "there is no mask";
  // The mask stands in the file's first part, before the page.
  for (const [name, one] of [
    ["mask", first],
    ["picture", second],
  ] as const) {
    const [x, y, width, height] = one.box;
    if (
      !one.upright ||
      !near(x, SPOT.x) ||
      !near(y, SPOT.y) ||
      !near(width, SPOT.side) ||
      !near(height, SPOT.side)
    )
      return `the ${name} is not where it was`;
  }
  const middle = first.width >> 1;
  const low = first.height - 1;
  if (!(first.at(middle, 0)[0]! > first.at(middle, low)[0]! + 60))
    return "the mask is upside down, or empty";
  const top = second.at(second.width >> 1, 0);
  const bottom = second.at(second.width >> 1, second.height - 1);
  return top[0]! > 150 && top[2]! < 80 && bottom[2]! > 150 && bottom[0]! < 80
    ? null
    : "the picture is upside down, or its colours are lost";
}
