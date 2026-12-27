import { PDFDocument, PDFName } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";

/**
 * Pages in Arabic and Hebrew, drawn as programs draw them, without a font for
 * either: the page is in Helvetica, and the file says of each shape which
 * letter it stands for, as every PDF does. What a tool reads is what the file
 * says and where the shape is, so the pages are real ones for it.
 */

/** Where a piece of text starts at its right edge, and its line. */
export interface RightCell {
  text: string;
  right: number;
  y: number;
  size?: number;
  /** Drawn from its left edge at `right`, as one piece. */
  fromLeft?: boolean;
}

/**
 * `words`: each word by itself, the first one first, as Word does.
 * `letters`: each letter by itself, in the order it is read.
 * `line`: from the far left to the right, the letters of a word back to front,
 * as Chrome does.
 */
export type DrawnAs = "words" | "letters" | "line";

const RIGHT = /(?![0-9\u0660-\u0669\u06f0-\u06f9])[\u0590-\u08ff]/;
const LEFT_RUN =
  /^[A-Za-z][A-Za-z0-9@.-]*(?: [A-Za-z0-9]+)*|^[-+]?[0-9\u06f0-\u06f9](?:[0-9\u06f0-\u06f9.,:/-]*[0-9\u06f0-\u06f9%])?/;
const MIRROR: Record<string, string> = { "(": ")", ")": "(" };

/** What stands together, from the right to the left. */
function piecesOf(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest) {
    const run = LEFT_RUN.exec(rest)?.[0];
    const word = /^(?:(?![\u06f0-\u06f9])[\u0590-\u08ff])+/.exec(rest)?.[0];
    const piece = run ?? word ?? rest[0]!;
    out.push(MIRROR[piece] ?? piece);
    rest = rest.slice(piece.length);
  }
  return out;
}

/** A PDF of `pages`, each a list of cells. */
export async function rightToLeftPdf(
  pages: readonly (readonly RightCell[])[],
  as: DrawnAs = "words",
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const helvetica = await embedDrawingFont(doc, ["A"]);
  const { context } = doc;
  // A letter from the right has the shape of a small Latin one. It takes the
  // places of the letters with accents, which these pages have not.
  const code = new Map<string, number>();
  const shape = (ch: string) => {
    if (ch < "\x7f") return ch.charCodeAt(0);
    if (!code.has(ch)) code.set(ch, 0xc0 + code.size);
    const at = code.get(ch)!;
    if (at > 0xff) throw new Error("too many letters for one font");
    return at;
  };
  const widthOf = (text: string, size: number) =>
    helvetica.widthOfTextAtSize(
      String.fromCharCode(...[...text].map(shape)),
      size,
    );
  const contents = pages.map((cells) => {
    const out: string[] = [];
    const draw = (text: string, x: number, y: number, size: number) => {
      const codes = [...text].map((ch) =>
        shape(ch).toString(16).padStart(2, "0"),
      );
      out.push(
        `BT /F ${size} Tf ${x.toFixed(3)} ${y} Td <${codes.join("")}> Tj ET`,
      );
    };
    for (const { text, right, y, size = 12, fromLeft } of cells) {
      if (fromLeft) {
        draw(text, right, y, size);
        continue;
      }
      let x = right;
      const placed: [string, number][] = [];
      for (const piece of piecesOf(text)) {
        const units =
          as === "letters" && RIGHT.test(piece) ? [...piece] : [piece];
        for (const unit of units) {
          x -= widthOf(unit, size);
          if (unit !== " ")
            placed.push([
              RIGHT.test(unit) ? [...unit].reverse().join("") : unit,
              x,
            ]);
        }
      }
      if (as === "line") placed.reverse();
      for (const [piece, at] of placed) draw(piece, at, y, size);
    }
    return out.join("\n");
  });
  const hex = (n: number) => n.toString(16).padStart(4, "0");
  const ToUnicode = context.register(
    context.stream(
      "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n" +
        "1 begincodespacerange <00> <FF> endcodespacerange\n" +
        [...code]
          .map(
            ([ch, at]) =>
              `1 beginbfchar <${at.toString(16)}> <${hex(ch.charCodeAt(0))}> endbfchar`,
          )
          .join("\n") +
        "\n1 beginbfrange <20> <7e> <0020> endbfrange\nendcmap end end",
    ),
  );
  const Font = {
    F: context.register(
      context.obj({
        Type: "Font",
        Subtype: "Type1",
        BaseFont: "Helvetica",
        Encoding: "WinAnsiEncoding",
        ToUnicode,
      }),
    ),
  };
  for (const content of contents) {
    const page = doc.addPage([595, 842]);
    page.node.set(PDFName.of("Resources"), context.obj({ Font }));
    page.node.set(
      PDFName.of("Contents"),
      context.register(context.stream(content)),
    );
  }
  return doc.save();
}

/** `lines` one under the other, each from the right edge of the page. */
export const linesFromRight = (
  lines: readonly string[],
  { right = 545, y = 780, step = 16, size = 12 } = {},
): RightCell[] =>
  lines.map((text, i) => ({ text, right, y: y - i * step, size }));

/** A table whose first column is the rightmost. */
export const tableFromRight = (
  rows: readonly (readonly string[])[],
  { right = 545, y = 700, step = 22, column = 120 } = {},
): RightCell[] =>
  rows.flatMap((cells, r) =>
    cells.map((text, c) => ({
      text,
      right: right - c * column,
      y: y - r * step,
    })),
  );
