/**
 * One-page PDFs made of content operators, for what PDF to Word reads of a
 * page's drawing: `F` is Helvetica, `G20` paints at 20%, `G100` at full, `Multiply` mixes, and
 * `Off` is a layer that is switched off. `group` is a form painted as one.
 */
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";

export interface DrawnPage {
  content: string;
  /** Default: 0 0 612 792. */
  mediaBox?: readonly [number, number, number, number];
  /** What of it is shown; poppler still counts from the media box. */
  cropBox?: readonly [number, number, number, number];
  rotate?: 0 | 90 | 180 | 270;
  /** A transparency group's own operators, `/Group Do` in `content`. */
  group?: string;
  /** The name of `F`; Helvetica unless said. */
  baseFont?: string;
}

export async function drawnPdf(page: DrawnPage): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const box = page.mediaBox ?? [0, 0, 612, 792];
  const p = doc.addPage([box[2] - box[0], box[3] - box[1]]);
  const { context } = doc;
  p.node.set(PDFName.of("MediaBox"), context.obj([...box]));
  if (page.cropBox)
    p.node.set(PDFName.of("CropBox"), context.obj([...page.cropBox]));
  if (page.rotate) p.node.set(PDFName.of("Rotate"), context.obj(page.rotate));
  const stream = (dict: Record<string, unknown>, data: string) =>
    context.register(
      PDFRawStream.of(
        context.obj(dict as never) as never,
        new TextEncoder().encode(data),
      ),
    );
  const layer = context.register(
    context.obj({ Type: "OCG", Name: "Off" } as never),
  );
  doc.catalog.set(
    PDFName.of("OCProperties"),
    context.obj({
      OCGs: [layer],
      D: { OFF: [layer], Order: [layer] },
    } as never),
  );
  const resources = {
    Font: {
      F: {
        Type: "Font",
        Subtype: "Type1",
        BaseFont: page.baseFont ?? "Helvetica",
      },
    },
    ExtGState: {
      G20: { Type: "ExtGState", CA: 0.2, ca: 0.2 },
      G30: { Type: "ExtGState", CA: 0.3, ca: 0.3 },
      G100: { Type: "ExtGState", CA: 1, ca: 1 },
      Multiply: { Type: "ExtGState", BM: "Multiply" },
    },
    Properties: { Off: layer },
  };
  const group = stream(
    {
      Type: "XObject",
      Subtype: "Form",
      BBox: [...box],
      Group: { S: "Transparency" },
      Resources: resources,
    },
    page.group ?? "",
  );
  p.node.set(
    PDFName.of("Resources"),
    context.obj({ ...resources, XObject: { Group: group } } as never),
  );
  p.node.set(PDFName.of("Contents"), stream({}, page.content));
  return doc.save({ useObjectStreams: false });
}

/** A grid of strokes, `xs` from the left and `ys` from the bottom. */
export const strokedGrid = (xs: readonly number[], ys: readonly number[]) =>
  [
    ...ys.map((y) => `${xs[0]} ${y} m ${xs.at(-1)} ${y} l S`),
    ...xs.map((x) => `${x} ${ys[0]} m ${x} ${ys.at(-1)} l S`),
  ].join("\n");

export const words = (x: number, y: number, text: string, size = 10) =>
  `BT /F ${size} Tf ${x} ${y} Td (${text}) Tj ET`;
