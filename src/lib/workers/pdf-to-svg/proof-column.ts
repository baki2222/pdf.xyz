/**
 * The proof page whose letters stand in a column, as in Chinese and Japanese
 * books. The word is Russian because that font is at hand and lies in the file;
 * the page says each letter is as wide as it is high, which is what a font of
 * those scripts says, and mutool places letters by that.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import { PRINT_PROOF_WORD } from "./proof-print";

const SIZE = 20;
/** From the left and from the top, where the column begins. */
export const COLUMN_START = [100, 20] as const;

export async function columnPdf(): Promise<Uint8Array> {
  const made = await PDFDocument.create();
  const font = await embedDrawingFont(made, [PRINT_PROOF_WORD], "sans");
  const [x, down] = COLUMN_START;
  made
    .addPage([200, 200])
    .drawText(PRINT_PROOF_WORD, { x, y: 200 - down, size: SIZE, font });
  const doc = await PDFDocument.load(await made.save());
  let turned = 0;
  for (const [, dict] of doc.context.enumerateIndirectObjects()) {
    if (!(dict instanceof PDFDict)) continue;
    if (dict.get(PDFName.of("Subtype")) !== PDFName.of("Type0")) continue;
    dict.set(PDFName.of("Encoding"), PDFName.of("Identity-V"));
    const letters = dict
      .lookup(PDFName.of("DescendantFonts"), PDFArray)
      .lookup(0, PDFDict);
    letters.delete(PDFName.of("W"));
    letters.set(PDFName.of("DW"), PDFNumber.of(1000));
    turned++;
  }
  if (turned !== 1) throw new Error(`${turned} fonts were turned`);
  return doc.save();
}

/** What is wrong with the SVG of {@link columnPdf}, or null. */
export function columnProblem(bytes: Uint8Array): string | null {
  const svg = new TextDecoder().decode(bytes);
  const [, attrs, spans] = /<text\b([^>]*)>(.*)<\/text>/.exec(svg) ?? [];
  if (!attrs || !spans) return "there is no text";
  if (!attrs.includes('writing-mode="tb"')) return "the letters are in a line";
  if (spans.replace(/<[^>]*>/g, "") !== PRINT_PROOF_WORD)
    return "the letters changed";
  const numbers = (text: string | undefined) =>
    (text ?? "").trim().split(/\s+/).map(Number);
  const [a, b, c, d, e, f] = numbers(
    /transform="matrix\(([^)]*)\)"/.exec(attrs)?.[1],
  ) as [number, number, number, number, number, number];
  const places = [...spans.matchAll(/ x="([^"]*)" y="([^"]*)"/g)].flatMap(
    ([, xs, ys]) => {
      const across = numbers(xs);
      return numbers(ys).map((y, n) => {
        const x = across[n] ?? across.at(-1)!;
        return [a * x + c * y + e, b * x + d * y + f] as const;
      });
    },
  );
  if (places.length !== PRINT_PROOF_WORD.length)
    return `it has ${places.length} places`;
  for (const [n, [x, y]] of places.entries()) {
    const want = [COLUMN_START[0], COLUMN_START[1] + n * SIZE] as const;
    if (Math.abs(x - want[0]) > 0.5 || Math.abs(y - want[1]) > 0.5)
      return `letter ${n + 1} stands at ${x.toFixed(1)} ${y.toFixed(1)}, not ${want.join(" ")}`;
  }
  return null;
}
