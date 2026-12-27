import {
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
  type PDFRawStream,
  decodePDFRawStream,
} from "pdf-lib";

/**
 * A page in Helvetica whose letters have the names in `NAMES`: m, u, l and y
 * are the shapes of "মূল্য", i is a vowel sign that is drawn before its letter,
 * and x is a shape without a letter. A test may give others (`more`).
 */
const NAMES: Record<string, string> = {
  m: "ম",
  u: "ূ",
  l: "ল",
  i: "ি",
  x: "\0",
};
const hex = (text: string) =>
  [...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
export const says = (text: string) =>
  `/Span <</ActualText <FEFF${hex(text)}>>> BDC`;

export async function pageOf(
  content: string,
  form?: string,
  more: Record<string, string> = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const list = Object.entries({ ...NAMES, ...more }).map(
    ([letter, name]) => `<${hex(letter).slice(2)}> <${hex(name)}>`,
  );
  const ToUnicode = context.register(
    context.stream(
      "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n" +
        "1 begincodespacerange <00> <FF> endcodespacerange\n" +
        `${list.length} beginbfchar ${list.join(" ")} endbfchar\nendcmap end end`,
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
  const named = context.obj({});
  named.set(PDFName.of("ActualText"), PDFHexString.fromText("ল্য"));
  const said = context.register(named);
  // The second one is called "P#dd", four letters.
  const Properties = { P: said, "P#23dd": said };
  const XObject = form
    ? {
        X: context.register(
          context.stream(form, {
            Type: "XObject",
            Subtype: "Form",
            BBox: [0, 0, 300, 100],
            Resources: { Font },
          }),
        ),
      }
    : {};
  const page = doc.addPage([300, 100]);
  page.node.set(
    PDFName.of("Resources"),
    context.obj({ Font, Properties, XObject }),
  );
  page.node.set(
    PDFName.of("Contents"),
    context.register(context.stream(content)),
  );
  return doc.save();
}

/** A PDF of one page with every `from` in what it draws written as `to`. */
export async function rewritten(bytes: Uint8Array, from: RegExp, to: string) {
  const doc = await PDFDocument.load(bytes);
  const { node } = doc.getPage(0);
  const held = node.Contents();
  const streams =
    held instanceof PDFArray
      ? held.asArray().map((_, i) => held.lookup(i))
      : [held];
  const text = streams
    .map((s) => decodePDFRawStream(s as PDFRawStream).decode())
    .map((b) => Buffer.from(b).toString("latin1"))
    .join("\n");
  if (!text.match(from)) throw new Error(`the page has no ${String(from)}`);
  // (As a string: a Buffer is no Uint8Array to pdf-lib in a jsdom test.)
  const content = text.replace(from, to);
  node.set(
    PDFName.of("Contents"),
    doc.context.register(doc.context.stream(content)),
  );
  return doc.save();
}

/** A PDF of one page with that page's content moved by `matrix`. */
export async function moved(
  bytes: Uint8Array,
  matrix: readonly number[],
  size: readonly [number, number],
) {
  const doc = await PDFDocument.load(
    await rewritten(bytes, /^[\s\S]*$/, `q ${matrix.join(" ")} cm $& Q`),
  );
  doc.getPage(0).setSize(...size);
  return doc.save();
}

/** The same page from a program that says nothing beside its shapes. */
export const withoutNames = (bytes: Uint8Array) =>
  rewritten(bytes, /\/ActualText/g, "/OtherNames");
