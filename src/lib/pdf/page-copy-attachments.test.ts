import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AFRelationship,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  decodePDFRawStream,
  type PDFObject,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  deletePages,
  extractPages,
  mergePdfs,
  organizePages,
  splitPdf,
} from "./engine";
import { assembleMarkedPdf } from "./redact-marked";
import { splitPagesInHalf } from "./split-half";
import { combineRanges, splitPdfBySize } from "./split-modes";

/**
 * Audit remove-pages#5 (2026-12-06): deleting, extracting, splitting or
 * reorganising pages dropped the PDF's attached files — an e-invoice's XML
 * (Factur-X / ZUGFeRD put it in the name tree AND the catalog's /AF) — and
 * its XMP metadata, because the page assembler treats the source catalog as
 * foreign and rebuilt only bookmarks, labels, the four /Info entries and
 * /Lang. Those four tools now opt in (`AssembleOptions.keepAttachments`): the
 * attached files and the XMP packet are REBUILT in the output from their
 * parts, never copied, and the packet's producer, creator tool and title are
 * rewritten to match the output's own /Info.
 *
 * Everything is read off the SAVED file: the catalog's /Names /EmbeddedFiles
 * with the same bytes, /AF naming the same file, /Metadata decoded.
 */

const XML = new TextEncoder().encode(
  '<?xml version="1.0"?><rsm:CrossIndustryInvoice>INV-42</rsm:CrossIndustryInvoice>',
);
const NOTES = new TextEncoder().encode("second attachment, no /AF");

const SOURCE_XMP = [
  '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>',
  '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
  '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
  '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">',
  '<dc:title><rdf:Alt><rdf:li xml:lang="x-default">An old title</rdf:li></rdf:Alt></dc:title>',
  "<pdf:Producer>Some Office Suite</pdf:Producer>",
  "<xmp:CreatorTool>Some Writer</xmp:CreatorTool>",
  "<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>",
  "</rdf:Description>",
  "</rdf:RDF>",
  "</x:xmpmeta>",
  '<?xpacket end="w"?>',
].join("\n");

/** Five pages, two attachments (one in /AF), an XMP packet and a title. */
async function invoicePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 5; i += 1) doc.addPage([200 + i, 300]);
  doc.setTitle("Invoice 42");
  await doc.attach(XML, "factur-x.xml", {
    mimeType: "text/xml",
    description: "The invoice as data",
    afRelationship: AFRelationship.Alternative,
  });
  await doc.attach(NOTES, "notes.txt", { mimeType: "text/plain" });
  doc.catalog.set(
    PDFName.of("Metadata"),
    doc.context.register(
      doc.context.stream(SOURCE_XMP, { Type: "Metadata", Subtype: "XML" }),
    ),
  );
  return doc.save();
}

const text = (v: PDFObject | undefined) =>
  v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : "";

/** What a reader of the saved file finds attached, and the XMP it carries. */
async function readBack(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const names = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const tree = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const pairs = tree?.lookupMaybe(PDFName.of("Names"), PDFArray);
  const files: Record<string, { bytes: string; desc: string; af: string }> = {};
  for (let i = 0; pairs && i + 1 < pairs.size(); i += 2) {
    const spec = ctx.lookup(pairs.get(i + 1), PDFDict);
    const ef = spec.lookup(PDFName.of("EF"), PDFDict);
    const stream = ctx.lookup(ef.get(PDFName.of("F")));
    if (!(stream instanceof PDFRawStream)) continue;
    files[text(ctx.lookup(pairs.get(i)))] = {
      bytes: Buffer.from(decodePDFRawStream(stream).decode()).toString(),
      desc: text(ctx.lookup(spec.get(PDFName.of("Desc")))),
      af: String(spec.get(PDFName.of("AFRelationship")) ?? ""),
    };
  }
  const af = doc.catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
  const afNames = (af?.asArray() ?? []).map((ref) =>
    text(ctx.lookup(ctx.lookup(ref, PDFDict).get(PDFName.of("F")))),
  );
  const meta = doc.catalog.lookup(PDFName.of("Metadata"));
  const xmp =
    meta instanceof PDFRawStream
      ? Buffer.from(decodePDFRawStream(meta).decode()).toString()
      : "";
  return {
    files,
    afNames,
    xmp,
    producer: doc.getProducer(),
    title: doc.getTitle(),
  };
}

/** The four tools' engines, each keeping pages 1, 3 and 4. */
const CARRIERS: Record<string, (b: Uint8Array) => Promise<Uint8Array>> = {
  extractPages: (b) => extractPages(b, [0, 2, 3]),
  deletePages: (b) => deletePages(b, [1, 4]),
  splitPdf: async (b) =>
    (await splitPdf(b, [{ name: "part.pdf", indices: [0, 2, 3] }]))[0]!.bytes,
  organizePages: (b) =>
    organizePages(b, [
      { sourceIndex: 3, rotation: 0 },
      { sourceIndex: 0, rotation: 90 },
      { sourceIndex: 2, rotation: 0 },
    ]),
  combineRanges: (b) =>
    combineRanges(b, [
      { start: 0, end: 0 },
      { start: 2, end: 3 },
    ]),
  splitPdfBySize: async (b) =>
    (await splitPdfBySize(b, 1, "doc")).files[0]!.bytes,
};

describe("page tools keep attached files and XMP metadata (audit remove-pages#5)", () => {
  it("POSITIVE CONTROL: the reader sees both attachments, /AF and the XMP in the source", async () => {
    const src = await readBack(await invoicePdf());
    expect(Object.keys(src.files).sort()).toEqual([
      "factur-x.xml",
      "notes.txt",
    ]);
    // pdf-lib lists every file it attaches in /AF; the XMP names the invoice.
    expect(src.afNames).toContain("factur-x.xml");
    expect(src.xmp).toContain("<pdf:Producer>Some Office Suite</pdf:Producer>");
    // ...and sees none in a file that has none.
    const bare = await PDFDocument.create();
    bare.addPage();
    const none = await readBack(await bare.save());
    expect(none.files).toEqual({});
    expect(none.xmp).toBe("");
  });

  for (const [tool, run] of Object.entries(CARRIERS)) {
    it(`${tool}: every attached file comes across with the same bytes, /AF included`, async () => {
      const source = await invoicePdf();
      const src = await readBack(source);
      const out = await readBack(await run(source));
      expect(out.files).toEqual(src.files);
      expect(out.afNames).toEqual(src.afNames);
    });

    it(`${tool}: the XMP packet comes across, its producer, creator tool and title matching the file`, async () => {
      const out = await readBack(await run(await invoicePdf()));
      expect(out.xmp).toContain(
        "<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>",
      );
      // A relationship, not a string: the packet's producer is the one the
      // engine stamped into /Info, and its title is the title /Info carries.
      expect(out.producer).toBeTruthy();
      expect(out.xmp).toContain(`<pdf:Producer>${out.producer}</pdf:Producer>`);
      expect(out.xmp).toContain(
        `<xmp:CreatorTool>${out.producer}</xmp:CreatorTool>`,
      );
      expect(out.xmp).toContain(
        `<rdf:li xml:lang="x-default">${out.title}</rdf:li>`,
      );
      expect(out.title).toBe("Invoice 42");
      expect(out.xmp).not.toContain("Some Office Suite");
      expect(out.xmp).not.toContain("An old title");
    });
  }

  it("redaction keeps no attachment and no XMP: it never checked them (control)", async () => {
    const source = await invoicePdf();
    const out = await readBack((await assembleMarkedPdf(source, [])).bytes);
    expect(out.files).toEqual({});
    expect(out.afNames).toEqual([]);
    expect(out.xmp).toBe("");
  });

  it("Split PDF Pages in Half and Merge PDF stay as they were: no attachment carried", async () => {
    const source = await invoicePdf();
    const half = await splitPagesInHalf(source, {
      direction: "left-right",
      order: "left-first",
      pages: [0],
    });
    expect((await readBack(half.bytes)).files).toEqual({});
    expect((await readBack(await mergePdfs([source, source]))).files).toEqual(
      {},
    );
  });

  /**
   * DERIVED, not listed: every exported assembler in this directory that
   * builds a subset either opts in or is named here with why it must not.
   * A new subset tool fails this until someone decides.
   */
  it("every subset assembler opts in, except the ones that must not (derived)", () => {
    const files = readdirSync(__dirname).filter(
      (f) => f.endsWith(".ts") && !f.includes(".test."),
    );
    const bodies = files.flatMap((file) =>
      readFileSync(join(__dirname, file), "utf8")
        .split(/^export async function /m)
        .slice(1),
    );
    const subset = bodies.filter((b) => b.includes(`documentState: "subset"`));
    const name = (b: string) => /^(\w+)/.exec(b)![1]!;
    const optedIn = subset
      .filter((b) => b.includes("keepAttachments: true"))
      .map(name)
      .sort();
    const not = subset
      .filter((b) => !b.includes("keepAttachments: true"))
      .map(name)
      .sort();
    // Health: the scan found the subset tools at all.
    expect(subset.length).toBeGreaterThanOrEqual(8);
    expect(optedIn).toEqual(Object.keys(CARRIERS).sort());
    // Redaction must not keep files it never checked; Split in Half keeps
    // what it always kept (its own copy says so).
    expect(not).toEqual(["assembleMarkedPdf", "splitPagesInHalf"]);
  });
});
