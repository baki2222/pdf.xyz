/**
 * The proof page of letters drawn with an outline (`./letter-outlines`), and
 * its judge: one word that is yellow with a red edge, one that is a line only,
 * and one with no line at all.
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
    ([, head, inside]) => ({
      word: inside!.replace(/<[^>]*>/g, ""),
      paint: ["fill", "stroke", "stroke-width"]
        .map((name) => new RegExp(` ${name}="([^"]*)"`).exec(head!)?.[1] ?? "-")
        .join(" "),
    }),
  );
  const has = words.map(({ word, paint }) => `${word}: ${paint}`).join(", ");
  return has ===
    "Edge: #ffff00 #ff0000 3, Line: none #0000ff 1, Full: #00ff00 - -"
    ? null
    : `its words are ${has || "missing"}`;
}
