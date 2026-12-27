/**
 * The proof page of letters drawn with an outline (`./letter-outlines`), and
 * its judge: one word that is yellow with a red edge, one that is a line only,
 * and one with no line at all; a narrow one, one on a page made twice as large,
 * and one that cuts an area and is drawn again as a line.
 */
import { PDFDocument, PDFName } from "pdf-lib";

export async function outlinesPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.node.normalize();
  const { context } = doc;
  page.node.Resources()!.set(
    PDFName.of("Font"),
    context.obj({
      F: {
        Type: "Font",
        Subtype: "Type1",
        BaseFont: "Helvetica-Bold",
        Encoding: "WinAnsiEncoding",
      },
    }),
  );
  page.node.set(
    PDFName.of("Contents"),
    context.register(
      context.stream(
        "q BT /F 40 Tf 7 Tr 120 140 Td (Cut) Tj ET\n" +
          "0 1 1 rg 100 100 100 100 re f Q\n" +
          "BT /F 40 Tf 1 w 1 Tr 120 140 Td (Cut) Tj ET\n" +
          "q 0 1 1 RG BT /F 40 Tf 2 w 1 Tr 50 Tz 120 90 Td (Slim) Tj ET Q\n" +
          "q 2 0 0 2 0 0 cm 1 0 1 RG BT /F 10 Tf 1 w 1 Tr 60 20 Td (Twin) Tj ET Q\n" +
          "BT /F 40 Tf 3 w 1 0 0 RG 1 1 0 rg 2 Tr 20 140 Td (Edge) Tj\n" +
          "1 w 0 0 1 RG 1 Tr 0 -50 Td (Line) Tj\n" +
          "0 1 0 rg 0 Tr 0 -50 Td (Full) Tj ET\n",
      ),
    ),
  );
  return doc.save();
}

/** What is wrong with the SVG of {@link outlinesPdf}, or null. */
export function outlinesProblem(bytes: Uint8Array): string | null {
  const svg = new TextDecoder().decode(bytes);
  const words = [...svg.matchAll(/<text\b([^>]*)>([^]*?)<\/text>/g)].map(
    ([, head, inside]) => {
      const value = (name: string) =>
        new RegExp(` ${name}="([^"]*)"`).exec(head!)?.[1];
      const [a, b, c, d] = (value("transform")?.match(/[-.\d]+/g) ?? []).map(
        Number,
      );
      // As wide as it is on the page.
      const width =
        Number(value("stroke-width")) * Math.sqrt(Math.abs(a! * d! - b! * c!));
      return {
        word: inside!.replace(/<[^>]*>/g, ""),
        paint: [
          value("fill") ?? "-",
          value("stroke") ?? "-",
          Number.isNaN(width) ? "-" : Number(width.toFixed(1)),
        ].join(" "),
      };
    },
  );
  const has = words.map(({ word, paint }) => `${word}: ${paint}`).join(", ");
  return has ===
    "Cut: #ffffff - -, Cut: none #000000 1, Slim: none #00ffff 2, Twin: none #ff00ff 2, " +
      "Edge: #ffff00 #ff0000 3, Line: none #0000ff 1, Full: #00ff00 - -"
    ? null
    : `its words are ${has || "missing"}`;
}
