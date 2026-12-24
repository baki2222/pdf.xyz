/**
 * PDFs whose pages pdf.js can only draw or read with a part it fetches: a
 * character map (Chinese and Japanese text whose font is not in the file) or
 * an image decoder (JBIG2, JPEG 2000).
 */
import {
  PDFDocument,
  PDFName,
  PDFString,
  type PDFContext,
  type PDFRef,
} from "pdf-lib";
import { CODEC_IMAGES, codecStream } from "./codec-image-fixtures";

export const CHINESE = "中文测试文字";
export const JAPANESE = "日本語の文字";

const FONTS = {
  chinese: ["STSong-Light", "UniGB-UCS2-H", "GB1", CHINESE],
  japanese: ["HeiseiMin-W3", "UniJIS-UCS2-H", "Japan1", JAPANESE],
} as const;

const hex = (text: string) =>
  [...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");

/** A font of that language with no font file: the reader needs its map. */
function cjkFont(context: PDFContext, language: keyof typeof FONTS): PDFRef {
  const [name, map, ordering] = FONTS[language];
  return context.register(
    context.obj({
      Type: "Font",
      Subtype: "Type0",
      BaseFont: name,
      Encoding: map,
      DescendantFonts: [
        {
          Type: "Font",
          Subtype: "CIDFontType0",
          BaseFont: name,
          CIDSystemInfo: {
            Registry: PDFString.of("Adobe"),
            Ordering: PDFString.of(ordering),
            Supplement: 2,
          },
          DW: 1000,
          FontDescriptor: context.register(
            context.obj({
              Type: "FontDescriptor",
              FontName: name,
              Flags: 6,
              FontBBox: [-25, -254, 1000, 880],
              ItalicAngle: 0,
              Ascent: 880,
              Descent: -120,
              CapHeight: 880,
              StemV: 93,
            }),
          ),
        },
      ],
    } as never),
  );
}

/** One page of text per entry, and no font in the file. */
export async function cjkPdf(
  pages: readonly (keyof typeof FONTS)[] = ["chinese"],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const { context } = doc;
  for (const language of pages) {
    const text = FONTS[language][3];
    const page = doc.addPage([400, 300]);
    page.node.setFontDictionary(PDFName.of("F1"), cjkFont(context, language));
    page.node.set(
      PDFName.of("Contents"),
      context.register(
        context.stream(`BT /F1 36 Tf 40 180 Td <${hex(text)}> Tj ET`),
      ),
    );
  }
  return doc.save({ useObjectStreams: false });
}

/**
 * A page of heavy line drawing and no picture, and then a page that is one
 * stencil: the first takes long to draw and needs no decoder.
 */
export async function heavyPagePdf(lines: number): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await sharedPicturePdf("stencil", 1));
  const drawing = ["0 0 0 RG 2 w"];
  for (let i = 0; i < lines; i++)
    drawing.push(`${i % 200} 0 m ${(i * 7) % 200} 150 l S`);
  doc
    .insertPage(0, [200, 150])
    .node.set(
      PDFName.of("Contents"),
      doc.context.register(doc.context.flateStream(drawing.join("\n"))),
    );
  return doc.save({ useObjectStreams: false });
}

/** A page of Latin text with one Chinese comment typed on it. */
export async function commentPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const { context } = doc;
  const page = doc.addPage([400, 300]);
  page.node.setFontDictionary(
    PDFName.of("F2"),
    context.register(
      context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }),
    ),
  );
  page.node.set(
    PDFName.of("Contents"),
    context.register(
      context.stream(
        "BT /F2 18 Tf 40 220 Td (Harbour notes for the visitor) Tj ET",
      ),
    ),
  );
  const look = context.register(
    context.stream(`BT /F1 18 Tf 4 10 Td <${hex(CHINESE)}> Tj ET`, {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 200, 40],
      Resources: { Font: { F1: cjkFont(context, "chinese") } },
    }),
  );
  const comment = context.register(
    context.obj({
      Type: "Annot",
      Subtype: "FreeText",
      Rect: [40, 100, 240, 140],
      DA: PDFString.of("/F1 18 Tf"),
      AP: { N: look },
    }),
  );
  page.node.set(PDFName.of("Annots"), context.obj([comment]));
  return doc.save({ useObjectStreams: false });
}

/**
 * Pages that draw the SAME picture object, as a letterhead does. "stencil" is
 * the JBIG2 one as an image mask, which pdf.js leaves out of a page without a
 * trace when it cannot decode it.
 */
export async function sharedPicturePdf(
  codec: "jbig2" | "jpx" | "stencil",
  pages: number,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const stream = codecStream(
    doc.context,
    CODEC_IMAGES[codec === "stencil" ? "jbig2" : codec],
  );
  if (codec === "stencil") {
    stream.dict.delete(PDFName.of("ColorSpace"));
    stream.dict.set(PDFName.of("ImageMask"), doc.context.obj(true));
  }
  const picture = doc.context.register(stream);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([200, 150]);
    page.node.setXObject(PDFName.of("Im0"), picture);
    page.node.set(
      PDFName.of("Contents"),
      doc.context.register(
        doc.context.stream("q 200 0 0 150 0 0 cm /Im0 Do Q"),
      ),
    );
  }
  return doc.save({ useObjectStreams: false });
}

/**
 * The same picture on each page and a form's line of text drawn after it: for
 * the tools that read the text.
 */
export async function pictureAndTextPdf(
  codec: "jbig2" | "jpx" | "stencil",
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await sharedPicturePdf(codec, 2));
  const { context } = doc;
  const face = (name: string) =>
    context.register(
      context.obj({ Type: "Font", Subtype: "Type1", BaseFont: name }),
    );
  const [plain, bold] = [face("Helvetica"), face("Helvetica-Bold")];
  for (const page of doc.getPages()) {
    page.setSize(400, 400);
    page.node.setFontDictionary(PDFName.of("T1"), plain);
    page.node.setFontDictionary(PDFName.of("T2"), bold);
    page.node.addContentStream(
      context.register(
        context.stream(
          "BT /T1 18 Tf 40 340 Td (Harbour notes for the visitor) Tj ET " +
            "BT /T2 12 Tf 40 280 Td (Full name:) Tj ET " +
            "0 G 1 w 110 278 m 300 278 l S",
        ),
      ),
    );
  }
  return doc.save({ useObjectStreams: false });
}
