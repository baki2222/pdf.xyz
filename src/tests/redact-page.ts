import {
  type PDFDict,
  PDFDocument,
  PDFName,
  type PDFObject,
  type PDFStream,
} from "pdf-lib";
import {
  findTextMatches,
  readRedactText,
  type FoundText,
  type SearchOptions,
} from "@/lib/pdf/redact-find";
import {
  redactPdfByRemoval,
  type RemovalBox,
  type RemovalResult,
} from "@/lib/pdf/redact-remove";
import type { PdfTextReader } from "@/lib/pdf/text";

/** Small pages for Redact PDF's tests, and the two steps a person takes. */

export const legacyReader = (() =>
  import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfTextReader;

type Entries = Parameters<PDFDocument["context"]["obj"]>[0];

export interface PageParts {
  size?: [number, number];
  /** More of the page's own entries (`UserUnit`, `Rotate`...). */
  page?: Record<string, unknown>;
  /** More of its resources, given the document to register things in. */
  resources?: (doc: PDFDocument) => Record<string, unknown>;
  after?: (doc: PDFDocument) => void;
}

/** One page that draws `content` in Helvetica (F) and Times italic (I). */
export async function redactPage(
  content: string,
  { size = [400, 100], page: entries = {}, resources, after }: PageParts = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const font = (BaseFont: string) => ({
    Type: "Font",
    Subtype: "Type1",
    BaseFont,
    Encoding: "WinAnsiEncoding",
  });
  const page = doc.addPage(size);
  page.node.set(
    PDFName.of("Resources"),
    context.obj({
      Font: { F: font("Helvetica"), I: font("Times-Italic") },
      ...resources?.(doc),
    } as Entries),
  );
  for (const [key, value] of Object.entries(entries))
    page.node.set(PDFName.of(key), context.obj(value as Entries) as PDFObject);
  page.node.set(
    PDFName.of("Contents"),
    context.register(context.stream(content)),
  );
  after?.(doc);
  return doc.save();
}

/** Fonts F and H: in H the shapes of a, b, c and d are Hebrew letters. */
export const hebrew = (doc: PDFDocument) => {
  const names = [..."abcd"].map(
    (ch, i) => `<${ch.charCodeAt(0).toString(16)}> <05d${i}>`,
  );
  const cmap =
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n" +
    "1 begincodespacerange <00> <FF> endcodespacerange\n" +
    `4 beginbfchar ${names.join(" ")} endbfchar\nendcmap end end`;
  const F = { Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" };
  const { context } = doc;
  const ToUnicode = context.register(context.stream(cmap));
  return {
    Font: { F, H: { ...F, Encoding: "WinAnsiEncoding", ToUnicode } },
  };
};

export const findOn = async (
  bytes: Uint8Array,
  query: string,
  options: Partial<SearchOptions> = {},
): Promise<FoundText[]> =>
  findTextMatches(await readRedactText(bytes, legacyReader), query, {
    matchCase: true,
    wholeWord: false,
    ...options,
  }).matches;

/** "Remove text under boxes" for these matches. */
export const removeFound = (
  bytes: Uint8Array,
  matches: readonly FoundText[],
  rects: readonly RemovalBox[] = matches.flatMap((m) =>
    m.rects.map((r) => ({ ...r, fromText: true })),
  ),
): Promise<RemovalResult> =>
  redactPdfByRemoval(
    bytes,
    { rects, verify: matches, loadReader: legacyReader },
    { decodeJpeg: null },
  );

/** The page's text as pdf.js reads it, without its white space. */
export const lettersOf = async (bytes: Uint8Array): Promise<string> =>
  (await readRedactText(bytes, legacyReader)).pages
    .map((p) => p.text)
    .join("")
    .replace(/\s/gu, "");

/** Every stream and every string of the file, decoded, as one text. */
export async function everythingIn(bytes: Uint8Array): Promise<string> {
  const lib = await import("pdf-lib");
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.context
    .enumerateIndirectObjects()
    .map(([, o]) => {
      const dict = (o as PDFStream).dict as PDFDict | undefined;
      if (!(o instanceof lib.PDFRawStream)) return o.toString();
      const data = lib.decodePDFRawStream(o).decode();
      return `${dict?.toString()}\n${new TextDecoder("latin1").decode(data)}`;
    })
    .join("\n");
}
