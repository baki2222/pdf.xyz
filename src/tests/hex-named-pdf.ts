/**
 * One page that finds each of its resources by a name with a byte written as
 * `#xx`: a font, a colour, a picture, a form, a graphics state and a marked-content
 * list. PDF allows either case for the two digits, and programs write both.
 */

/** The byte as the page's dictionaries and its content spell it. */
export interface HexNames {
  /** After the letter of its kind, in the dictionaries: `#e4`. */
  inDictionaries: string;
  /** In the page's content. Default: the same. */
  inContent?: string;
}

const streamOf = (entries: string, data: string) =>
  `<< ${entries} /Length ${data.length} >>stream\n${data}\nendstream`;

/** The objects as a file with one plain cross-reference table. */
export function plainPdf(objects: readonly string[]): Uint8Array {
  let text = "%PDF-1.7\n";
  const rows = objects.map((object, i) => {
    const at = text.length;
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(at).padStart(10, "0")} 00000 n \n`;
  });
  const size = objects.length + 1;
  text += `xref\n0 ${size}\n0000000000 65535 f \n${rows.join("")}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(text, "latin1"));
}

export function hexNamedPdf({
  inDictionaries: d,
  inContent: c = d,
}: HexNames): Uint8Array {
  const content = [
    `/G${c} gs`,
    `/P${c} BDC BT /C${c} cs 0 0 1 sc /F${c} 40 Tf 10 60 Td (Hello) Tj ET EMC`,
    `q 40 0 0 40 150 10 cm /I${c} Do Q`,
    `/X${c} Do`,
  ].join("\n");
  return plainPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F${d} 5 0 R >> /XObject << /I${d} 6 0 R /X${d} 7 0 R >> /ColorSpace << /C${d} /DeviceRGB >> /ExtGState << /G${d} << /ca 0.5 >> >> /Properties << /P${d} << /ActualText (Hello) >> >> >> >>`,
    streamOf("", content.replace(`/P${c} BDC`, `/Span /P${c} BDC`)),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    streamOf(
      "/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray",
      "\x00",
    ),
    streamOf(
      "/Type /XObject /Subtype /Form /BBox [0 0 200 100]",
      "0 0 1 rg 100 10 30 30 re f",
    ),
  ]);
}
