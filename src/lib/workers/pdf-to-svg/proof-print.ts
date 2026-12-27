/**
 * The proof pages of colours made for print (`./print-colours`), judged by the
 * colour that arrives in the SVG.
 *
 * WHAT IS RIGHT: the screen colours Ghostscript and poppler both gave for pure
 * inks in the image on 2026-12-27. Another profile of the same inks lands within
 * {@link INK_TOLERANCE} of them; the plain sums mutool makes by itself (00ffff,
 * 0000ff, ff0000) do not, and the proof asks for those too, as its control.
 */
import {
  PDFDocument,
  PDFName,
  PDFString,
  degrees,
  type PDFContext,
} from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import { decodePng } from "@/lib/png-probe";
import { FOUR_INKS_JPEG } from "./proof-pictures";

type Colour = readonly [number, number, number];
const CYAN: Colour = [0x00, 0xae, 0xef];
const BLUE: Colour = [0x2e, 0x31, 0x92];
const RED: Colour = [0xed, 0x1c, 0x24];
/** For each of red, green and blue, of 255. */
export const INK_TOLERANCE = 30;

const near = (got: readonly number[], want: Colour) =>
  want.every((part, n) => Math.abs(part - got[n]!) <= INK_TOLERANCE);
const hex = (colour: readonly number[]) =>
  colour.map((part) => part.toString(16).padStart(2, "0")).join("");

/** The colours of the page's areas, in the order they are painted. */
const areas = (svg: string) =>
  [...svg.matchAll(/<path\b[^>]*\bfill="#([0-9a-f]{6})"/g)].map(([, fill]) =>
    [0, 2, 4].map((at) => parseInt(fill!.slice(at, at + 2), 16)),
  );

/** Is an area painted in the screen's look of pure cyan? */
export const hasCyan = (svg: string) =>
  areas(svg).some((fill) => near(fill, CYAN));

const BOXES = [
  ["cyan", CYAN, "1 0 0 0 k"],
  ["blue", BLUE, "1 1 0 0 k"],
  ["red", RED, "0 1 1 0 k"],
  ["the spot colour", CYAN, "/Gloss cs 1 scn"],
] as const;

/** A spot colour whose screen look is given in inks: pure cyan. */
const gloss = (context: PDFContext) =>
  context.obj([
    "Separation",
    "Gloss",
    "DeviceCMYK",
    {
      FunctionType: 2,
      Domain: [0, 1],
      N: 1,
      C0: [0, 0, 0, 0],
      C1: [1, 0, 0, 0],
    },
  ]);

/** Three boxes in inks, one in a spot colour, and a JPEG in four inks. */
export async function printColoursPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  const { context } = doc;
  const jpeg = context.register(
    context.stream(FOUR_INKS_JPEG, {
      Type: "XObject",
      Subtype: "Image",
      Width: 16,
      Height: 16,
      BitsPerComponent: 8,
      ColorSpace: "DeviceCMYK",
      Decode: [1, 0, 1, 0, 1, 0, 1, 0],
      Filter: "DCTDecode",
    }),
  );
  page.node.set(
    PDFName.of("Resources"),
    context.obj({
      ColorSpace: { Gloss: gloss(context) },
      XObject: { X: jpeg },
    }),
  );
  page.node.set(
    PDFName.of("Contents"),
    context.register(
      context.stream(
        BOXES.map(
          ([, , paint], n) => `${paint} ${10 + 45 * n} 140 40 40 re f\n`,
        ).join("") + "q 80 0 0 80 60 20 cm /X Do Q\n",
      ),
    ),
  );
  return doc.save();
}

/** What is wrong with the SVG of {@link printColoursPdf}, or null. */
export function printColoursProblem(bytes: Uint8Array): string | null {
  const svg = new TextDecoder().decode(bytes);
  const fills = areas(svg);
  if (fills.length !== BOXES.length) return `it has ${fills.length} areas`;
  for (const [n, [name, want]] of BOXES.entries())
    if (!near(fills[n]!, want))
      return `${name} is ${hex(fills[n]!)}, not near ${hex(want)}`;
  const picture = /href="data:image\/png;base64,([^"]+)"/.exec(svg)?.[1];
  if (!picture) return "there is no picture as a PNG";
  const png = decodePng(Uint8Array.from(Buffer.from(picture, "base64")));
  const at = (part: number) => {
    const y = Math.floor(png.height * part);
    const from = (y * png.width + (png.width >> 1)) * 4;
    return [...png.data.subarray(from, from + 3)];
  };
  for (const [part, want] of [
    [0.15, RED],
    [0.85, BLUE],
  ] as const)
    if (!near(at(part), want))
      return `the picture has ${hex(at(part))}, not near ${hex(want)}`;
  return null;
}

/** In a font inside the file: Ghostscript writes that font anew. */
export const PRINT_PROOF_WORD = "Фонарь";
export const PRINT_PROOF_FIELD = "Paid";
const HIDDEN = "cc0000";

/**
 * A turned page with a cut, a word, a filled field and a layer that is off.
 * `inks` paints it in print colours; without, the same page in screen colours.
 */
export async function printPagePdf(inks: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const font = await embedDrawingFont(doc, [PRINT_PROOF_WORD], "sans");
  const page = doc.addPage([240, 340]);
  page.setRotation(degrees(90));
  page.setCropBox(20, 20, 200, 300);
  page.drawText(PRINT_PROOF_WORD, {
    x: 80,
    y: 60,
    size: 20,
    font,
    rotate: degrees(90),
  });
  // Written by hand: what is asked is whether its look comes along.
  const look = context.stream(
    `BT /Helv 12 Tf 0 1 -1 0 16 10 Tm (${PRINT_PROOF_FIELD}) Tj ET`,
    {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 24, 100],
      Resources: {
        Font: {
          Helv: { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" },
        },
      },
    },
  );
  const field = context.register(
    context.obj({
      Type: "Annot",
      Subtype: "Widget",
      FT: "Tx",
      T: PDFString.of("state"),
      V: PDFString.of(PRINT_PROOF_FIELD),
      DA: PDFString.of("/Helv 12 Tf 0 g"),
      F: 4,
      Rect: [106, 60, 130, 160],
      AP: { N: context.register(look) },
    }),
  );
  page.node.set(PDFName.of("Annots"), context.obj([field]));
  doc.catalog.set(PDFName.of("AcroForm"), context.obj({ Fields: [field] }));
  const layer = context.register(context.obj({ Type: "OCG", Name: "Notes" }));
  doc.catalog.set(
    PDFName.of("OCProperties"),
    context.obj({ OCGs: [layer], D: { OFF: [layer], Order: [layer] } }),
  );
  page.node.normalize();
  page.node
    .Resources()!
    .set(PDFName.of("Properties"), context.obj({ MC0: layer }));
  page.node.addContentStream(
    context.register(
      context.stream(
        [
          `q ${inks ? "1 0 0 0 k" : "0 0.68 0.94 rg"}`,
          "160 200 40 40 re f Q",
          "/OC /MC0 BDC",
          "q 0.8 0 0 rg 160 100 40 40 re f Q",
          "EMC",
        ].join("\n"),
      ),
    ),
  );
  return doc.save();
}

const texts = (svg: string) =>
  [...svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)].map(
    ([, attrs, inside]) => ({
      family: /font-family="([^"]*)"/.exec(attrs!)?.[1],
      words: inside!.replace(/<[^>]*>/g, ""),
    }),
  );

/** The font the word is in, or nothing when the word is not there. */
export const printWordFont = (bytes: Uint8Array): string | undefined =>
  texts(new TextDecoder().decode(bytes)).find(({ words }) =>
    words.includes(PRINT_PROOF_WORD),
  )?.family;

/**
 * What is wrong with the SVG of {@link printPagePdf}, or null. `font` is the one
 * the same page in screen colours gave its word.
 */
export function printPageProblem(
  bytes: Uint8Array,
  font: string | undefined,
): string | null {
  const svg = new TextDecoder().decode(bytes);
  if (!/^<svg [^>]*\bwidth="300pt" height="200pt"/.test(svg))
    return "the page is not turned, or its cut is lost";
  const got = printWordFont(bytes);
  if (got === undefined) return "the word is not text, or its letters changed";
  if (font === undefined || got !== font)
    return `the word's font is ${got}, not ${font}`;
  if (!texts(svg).some(({ words }) => words.includes(PRINT_PROOF_FIELD)))
    return "what the field says is missing";
  const fills = areas(svg);
  if (fills.some((fill) => hex(fill) === HIDDEN))
    return "the layer that is off is in it";
  return hasCyan(svg) ? null : "the box is missing";
}
