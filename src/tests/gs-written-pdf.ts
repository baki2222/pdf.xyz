/**
 * Small PDFs as Ghostscript 10.00.0 writes them, for `text-layer`'s tests:
 * one plain cross-reference table, one trailer, a `/ToUnicode` per font whose
 * letters are what `ghostscriptLetters` says. No font program is in them.
 * That the model is right is held by the recorded files in
 * `fixtures/gs-letters` and, in the image, by the start-up proof.
 */
import {
  decodePDFRawStream,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
} from "pdf-lib";
import { readToUnicode } from "@/lib/workers/text-layer/to-unicode";
import { ghostscriptLetters } from "@/lib/workers/text-layer/gs-letters";

export interface FontSpec {
  name: string;
  /** The name of the font inside a composite one, where it is another. */
  descendant?: string;
  /** Code → letters. Absent: a font without a table. */
  letters?: Record<number, string>;
  /** Code → width; 500 for the codes that have letters otherwise. */
  widths?: Record<number, number>;
  /** Another encoding than Identity-H, whose codes are not glyph numbers. */
  encoding?: string;
  /** The table gives each code as a range of one, as Word's does. */
  ranges?: boolean;
  /** Give the letters as this table, whatever `letters` says. */
  table?: string;
  /** The stream object that holds the table: another filter, say. */
  stored?: (table: string) => string;
  /** It has the table of the font before it, the same object. */
  shares?: boolean;
  /** A font of one-byte codes, not a composite one. */
  simple?: boolean;
}

export const utf16 = (text: string) =>
  [...Array(text.length).keys()]
    .map((i) => text.charCodeAt(i).toString(16).padStart(4, "0"))
    .join("");
const code = (n: number) => n.toString(16).padStart(4, "0");
const bytesOf = (hex: string) => [...Buffer.from(hex, "hex")];

function table(entries: [number, string][], ranges = false): string {
  const block = ranges ? "bfrange" : "bfchar";
  return `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange
<0000><ffff>
endcodespacerange
${entries.length} begin${block}
${entries.map(([n, hex]) => `<${code(n)}>${ranges ? `<${code(n)}>` : ""}<${hex}>`).join("\n")}
end${block}
endcmap end end`;
}

function pdf(objects: string[]): Uint8Array {
  let text = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(text.length);
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const size = objects.length + 1;
  const rows = offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`);
  text += `xref\n0 ${size}\n0000000000 65535 f \n${rows.join("")}trailer\n<< /Size ${size} /Root 1 0 R /ID [<00><01>] >>\nstartxref\n${text.length}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(text, "latin1"));
}

/** A stream object of `data`, one character a byte. */
export const stream = (data: string, entries = "") =>
  `<< ${entries} /Length ${data.length} >>stream\n${data}\nendstream`;

/** A page whose resources name every font; `render` says how tables look. */
function document(
  fonts: readonly FontSpec[],
  render: (font: FontSpec) => string | null,
): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "",
  ];
  let table = 0;
  const refs = fonts.map((font, i) => {
    const codes = Object.keys(font.letters ?? font.widths ?? {}).map(Number);
    const w = codes.map((n) => `${n} [${font.widths?.[n] ?? 500}]`).join(" ");
    const letter = (n: number) => String.fromCharCode(65 + (n % 26));
    const prefix = `ABCD${letter(i / 26)}${letter(i)}+`;
    const name = prefix + font.name;
    const inner = prefix + (font.descendant ?? font.name);
    const text = render(font);
    if (text !== null && !font.shares) {
      objects.push((font.stored ?? stream)(text));
      table = objects.length;
    }
    const pointer = text === null ? "" : `/ToUnicode ${table} 0 R `;
    objects.push(
      font.simple
        ? `<< ${pointer}/Type /Font /Subtype /TrueType /BaseFont /${name} /FirstChar ${codes[0]} /Widths [${codes.map((n) => font.widths?.[n] ?? 500).join(" ")}] >>`
        : `<< ${pointer}/Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /${font.encoding ?? "Identity-H"} /DescendantFonts [<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${inner} /W [${w}] >>] >>`,
    );
    return `/F${i} ${objects.length} 0 R`;
  });
  objects[2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Resources << /Font << ${refs.join(" ")} >> >> >>`;
  return pdf(objects);
}

const lettersOf = (font: FontSpec) =>
  Object.entries(font.letters ?? {}).map(([n, text]): [number, string] => [
    Number(n),
    utf16(text),
  ]);

/** The PDF somebody made. */
export const originalPdf = (fonts: readonly FontSpec[]) =>
  document(
    fonts,
    (font) =>
      font.table ?? (font.letters ? table(lettersOf(font), font.ranges) : null),
  );

/** What Ghostscript makes of it; `lose` leaves the tables out. */
export const ghostscriptPdf = (fonts: readonly FontSpec[], lose = false) =>
  document(
    fonts.map((font) => ({ ...font, stored: undefined })),
    (font) =>
      lose || !font.letters
        ? null
        : table(
            lettersOf(font).map(([n, hex]) => [
              n,
              ghostscriptLetters(bytesOf(hex), font.ranges ? "range" : "char"),
            ]),
          ),
  );

/**
 * A real PDF's copy as Ghostscript would leave its letters: the same objects,
 * every `/ToUnicode` damaged or left out, in the file shape above. A stand-in for the
 * engine where there is none.
 */
export async function ghostscriptCopy(pdf: Uint8Array): Promise<Uint8Array> {
  const { context, catalog } = await PDFDocument.load(pdf, {
    updateMetadata: false,
  });
  for (const [, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    const pointer = object.get(PDFName.of("ToUnicode"));
    const stream = object.lookup(PDFName.of("ToUnicode"));
    if (!pointer || !(stream instanceof PDFRawStream)) continue;
    const given = decodePDFRawStream(stream).decode();
    // A block of more than a hundred lines: no table in the copy at all.
    const blocks = Buffer.from(given)
      .toString("latin1")
      .matchAll(/(\d+)\s+beginbf(?:char|range)/g);
    if ([...blocks].some(([, lines]) => Number(lines) > 100)) {
      object.delete(PDFName.of("ToUnicode"));
      continue;
    }
    const { entries, codeBytes } = readToUnicode(given, { left: 1_000_000 });
    const digits = codeBytes * 2;
    const lines = [...entries].map(
      ([n, { damaged }]) =>
        `<${n.toString(16).padStart(digits, "0")}><${damaged[0]}>`,
    );
    const text = `begincmap 1 begincodespacerange <${"0".repeat(digits)}><${"f".repeat(digits)}> endcodespacerange
${lines.length} beginbfchar
${lines.join("\n")}
endbfchar endcmap`;
    object.set(
      PDFName.of("ToUnicode"),
      context.register(context.flateStream(text)),
    );
  }
  const root = context.getObjectRef(catalog)!.objectNumber;
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")];
  let at = parts[0]!.length;
  const size = context.largestObjectNumber + 1;
  const rows = Array<string>(size).fill("0000000000 65535 f \n");
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    const body = new Uint8Array(object.sizeInBytes());
    object.copyBytesInto(body, 0);
    const whole = Buffer.concat([
      Buffer.from(`${ref.objectNumber} 0 obj\n`),
      body,
      Buffer.from("\nendobj\n"),
    ]);
    rows[ref.objectNumber] = `${String(at).padStart(10, "0")} 00000 n \n`;
    parts.push(whole);
    at += whole.length;
  }
  parts.push(
    Buffer.from(
      `xref\n0 ${size}\n${rows.join("")}trailer\n<< /Size ${size} /Root ${root} 0 R >>\nstartxref\n${at}\n%%EOF\n`,
    ),
  );
  return new Uint8Array(Buffer.concat(parts));
}
