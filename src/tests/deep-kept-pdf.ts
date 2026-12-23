/**
 * What Compress PDF's deep (Ghostscript) step keeps and loses besides the
 * pictures (audit compress-pdf#8): a PDF carrying one of each thing a person
 * may care about, and a reader that says which of them are in a file.
 *
 * `pnpm worker:compress-kept` runs the fixture through the daemon's own
 * registry in the worker image and prints the reading as JSON. That output is
 * committed as `src/lib/pdf/compress-deep-kept.json`; the page's sentences
 * are held to it by `src/lib/pdf/compress-deep-kept.test.ts`.
 *
 * The reader is pdf-lib over the bytes, not Ghostscript's own account.
 */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  decodePDFRawStream,
  type PDFObject,
} from "pdf-lib";
import { repairFieldTree } from "@/lib/pdf/form-tree";
import { noisePhotoPdf } from "@/lib/workers/compression/colour-image-pdf";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";

const N = PDFName.of;

/** One reading of a file. Values, not booleans, so a half kept thing shows. */
export interface DeepKeptReading {
  webLinks: number;
  pageLinks: number;
  bookmarks: string[];
  formFields: Record<string, string>;
  title: string | null;
  author: string | null;
  subject: string | null;
  keywords: string | null;
  xmp: boolean;
  /** Page 1's boxes, rounded to a point; null where the page has none. */
  boxes: Record<string, number[] | null>;
  attachments: string[];
  /** The structure tree, the marked flag and the language of a tagged PDF. */
  tagged: boolean;
  language: string | null;
  layers: string[];
  comments: number;
  pageLabels: boolean;
}

/** The fixture: two pages, the first with a photo the step really shrinks. */
export async function deepKeptFixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.load(
    await noisePhotoPdf({ px: 400, inches: 3, kind: "smooth" }),
  );
  const ctx = doc.context;
  const font = await embedDrawingFont(doc, [
    "First page Second page Shown layer words Hidden layer words Tagged words Typed value Undrawn value",
  ]);
  const page = doc.getPage(0);
  page.setSize(612, 792);
  const second = doc.addPage([612, 792]);
  page.drawText("First page", { x: 72, y: 700, size: 14, font });
  second.drawText("Second page", { x: 72, y: 700, size: 14, font });

  page.setCropBox(10, 12, 590, 770);
  page.setBleedBox(14, 16, 580, 760);
  page.setTrimBox(18, 20, 570, 750);
  page.setArtBox(36, 40, 540, 700);

  doc.setTitle("Kept title");
  doc.setAuthor("Kept author");
  doc.setSubject("Kept subject");
  doc.setKeywords(["kept", "keywords"]);
  const xmp = ctx.stream(
    `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Kept title</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`,
    { Type: "Metadata", Subtype: "XML" },
  );
  doc.catalog.set(N("Metadata"), ctx.register(xmp));

  const link = (y: number, extra: Record<string, PDFObject | string>) =>
    ctx.register(
      ctx.obj({
        Type: "Annot",
        Subtype: "Link",
        Rect: [72, y, 200, y + 16],
        Border: [0, 0, 0],
        ...extra,
      } as never),
    );
  page.node.addAnnot(
    link(650, {
      A: ctx.obj({
        S: "URI",
        URI: PDFString.of("https://example.com/kept"),
      } as never),
    }),
  );
  page.node.addAnnot(
    link(620, { Dest: ctx.obj([second.ref, "XYZ", 72, 720, 0] as never) }),
  );
  page.node.addAnnot(
    ctx.register(
      ctx.obj({
        Type: "Annot",
        Subtype: "Text",
        Rect: [300, 650, 320, 670],
        Contents: PDFString.of("Kept comment"),
        F: 4,
      } as never),
    ),
  );

  const outlines = ctx.nextRef();
  const first = ctx.nextRef();
  const last = ctx.nextRef();
  ctx.assign(
    outlines,
    ctx.obj({ Type: "Outlines", First: first, Last: last, Count: 2 }),
  );
  ctx.assign(
    first,
    ctx.obj({
      Title: PDFString.of("Kept bookmark 1"),
      Parent: outlines,
      Next: last,
      Dest: [page.ref, "XYZ", 72, 720, 0],
    } as never),
  );
  ctx.assign(
    last,
    ctx.obj({
      Title: PDFString.of("Kept bookmark 2"),
      Parent: outlines,
      Prev: first,
      Dest: [second.ref, "XYZ", 72, 720, 0],
    } as never),
  );
  doc.catalog.set(N("Outlines"), outlines);
  doc.catalog.set(
    N("PageLabels"),
    ctx.obj({ Nums: [0, { S: "r" }, 1, { S: "D", St: 1 }] } as never),
  );

  const form = doc.getForm();
  const text = form.createTextField("kept.name");
  text.setText("Typed value");
  text.addToPage(second, { x: 72, y: 600, width: 200, height: 20, font });
  const box = form.createCheckBox("kept.agree");
  box.addToPage(second, { x: 72, y: 560, width: 14, height: 14 });
  box.check();
  // A value the program that filled the form stored and did not draw, with
  // NeedAppearances asking each reader to draw it: poppler shows it in this
  // file. The deep step loses it for good.
  const undrawn = form.createTextField("kept.undrawn");
  undrawn.setText("Undrawn value");
  undrawn.addToPage(second, { x: 72, y: 520, width: 200, height: 20, font });
  for (const widget of undrawn.acroField.getWidgets())
    widget.dict.delete(N("AP"));
  form.acroForm.dict.set(N("NeedAppearances"), ctx.obj(true));

  await doc.attach(new TextEncoder().encode("Kept attachment"), "kept.txt", {
    mimeType: "text/plain",
    description: "Kept attachment",
  });

  // Two layers, one of them hidden, each with its own words on page 2.
  const ocg = (name: string) =>
    ctx.register(ctx.obj({ Type: "OCG", Name: PDFString.of(name) } as never));
  const shown = ocg("Shown layer");
  const hidden = ocg("Hidden layer");
  doc.catalog.set(
    N("OCProperties"),
    ctx.obj({
      OCGs: [shown, hidden],
      D: { ON: [shown], OFF: [hidden], Order: [shown, hidden] },
    } as never),
  );
  const resources = second.node.normalizedEntries().Resources;
  resources.set(N("Properties"), ctx.obj({ OC0: shown, OC1: hidden } as never));
  const fontKey = second.node.newFontDictionary("FK", font.ref).toString();
  const layer = (key: string, y: number, words: string) =>
    `/OC /${key} BDC BT ${fontKey} 12 Tf 72 ${y} Td (${words}) Tj ET EMC\n`;

  // Tags: one paragraph on page 2, marked in its content and in the tree.
  const tree = ctx.nextRef();
  const paragraph = ctx.nextRef();
  ctx.assign(
    paragraph,
    ctx.obj({
      Type: "StructElem",
      S: "P",
      P: tree,
      Pg: second.ref,
      K: 0,
    } as never),
  );
  ctx.assign(
    tree,
    ctx.obj({
      Type: "StructTreeRoot",
      K: [paragraph],
      ParentTree: { Nums: [0, [paragraph]] },
    } as never),
  );
  doc.catalog.set(N("StructTreeRoot"), tree);
  doc.catalog.set(N("MarkInfo"), ctx.obj({ Marked: true }));
  doc.catalog.set(N("Lang"), PDFString.of("en-GB"));
  second.node.set(N("StructParents"), PDFNumber.of(0));
  const extra = ctx.stream(
    layer("OC0", 500, "Shown layer words") +
      layer("OC1", 480, "Hidden layer words") +
      `/P <</MCID 0>> BDC BT ${fontKey} 12 Tf 72 440 Td (Tagged words) Tj ET EMC\n`,
  );
  second.node.addContentStream(ctx.register(extra));
  // Not `updateFieldAppearances`: it would draw the value left undrawn.
  return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
}

const textOf = (value: PDFObject | undefined): string =>
  value instanceof PDFString || value instanceof PDFHexString
    ? value.decodeText()
    : value instanceof PDFName
      ? value.decodeText()
      : value === undefined
        ? ""
        : String(value);

export async function readDeepKept(
  bytes: Uint8Array,
): Promise<DeepKeptReading> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const dict = (value: PDFObject | undefined): PDFDict | null => {
    const v = value instanceof PDFRef ? ctx.lookup(value) : value;
    return v instanceof PDFDict ? v : null;
  };
  const array = (value: PDFObject | undefined): PDFObject[] => {
    const v = value instanceof PDFRef ? ctx.lookup(value) : value;
    return v instanceof PDFArray ? v.asArray() : [];
  };

  let webLinks = 0;
  let pageLinks = 0;
  let comments = 0;
  for (const page of doc.getPages())
    for (const ref of array(page.node.get(N("Annots")))) {
      const annot = dict(ref);
      const subtype = textOf(annot?.get(N("Subtype")));
      if (subtype === "Text") comments += 1;
      if (subtype !== "Link") continue;
      const action = dict(annot!.get(N("A")));
      if (textOf(action?.get(N("S"))) === "URI") webLinks += 1;
      else if (action || annot!.get(N("Dest"))) pageLinks += 1;
    }

  const bookmarks: string[] = [];
  const seen = new Set<PDFDict>();
  const walk = (item: PDFDict | null) => {
    for (let at = item; at && !seen.has(at); at = dict(at.get(N("Next")))) {
      seen.add(at);
      bookmarks.push(textOf(ctx.lookup(at.get(N("Title")))));
      walk(dict(at.get(N("First"))));
    }
  };
  walk(dict(dict(doc.catalog.get(N("Outlines")))?.get(N("First"))));

  const formFields: Record<string, string> = {};
  repairFieldTree({ PDFArray, PDFDict, PDFName }, doc);
  for (const field of doc.getForm().getFields())
    formFields[field.getName()] = textOf(
      ctx.lookup(field.acroField.dict.get(N("V"))),
    );

  const first = doc.getPage(0).node;
  const boxes: DeepKeptReading["boxes"] = {};
  for (const name of ["MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox"]) {
    const box = array(first.get(N(name)));
    boxes[name] = box.length
      ? box.map((n) => Math.round(n instanceof PDFNumber ? n.asNumber() : NaN))
      : null;
  }

  const attachments: string[] = [];
  const names = (node: PDFDict | null) => {
    const list = array(node?.get(N("Names")));
    for (let i = 0; i + 1 < list.length; i += 2) {
      const stream = ctx.lookup(
        dict(dict(list[i + 1])?.get(N("EF")))?.get(N("F")),
      );
      if (stream instanceof PDFRawStream)
        attachments.push(
          `${textOf(list[i])}: ${new TextDecoder().decode(decodePDFRawStream(stream).decode())}`,
        );
    }
    for (const kid of array(node?.get(N("Kids")))) names(dict(kid));
  };
  names(dict(dict(doc.catalog.get(N("Names")))?.get(N("EmbeddedFiles"))));

  const lang = ctx.lookup(doc.catalog.get(N("Lang")));
  return {
    webLinks,
    pageLinks,
    bookmarks,
    formFields,
    title: doc.getTitle() ?? null,
    author: doc.getAuthor() ?? null,
    subject: doc.getSubject() ?? null,
    keywords: doc.getKeywords() ?? null,
    xmp: ctx.lookup(doc.catalog.get(N("Metadata"))) !== undefined,
    boxes,
    attachments,
    tagged:
      dict(doc.catalog.get(N("StructTreeRoot"))) !== null &&
      dict(doc.catalog.get(N("MarkInfo"))) !== null,
    language: lang ? textOf(lang) : null,
    layers: array(dict(doc.catalog.get(N("OCProperties")))?.get(N("OCGs"))).map(
      (ref) => textOf(ctx.lookup(dict(ref)?.get(N("Name")))),
    ),
    comments,
    pageLabels: doc.catalog.get(N("PageLabels")) !== undefined,
  };
}
