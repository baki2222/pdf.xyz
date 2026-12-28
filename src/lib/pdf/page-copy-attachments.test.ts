import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { randomBytes } from "node:crypto";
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
import { assemblePages } from "./page-copy";
import { loadPdfLib } from "./pdf-lib";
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

/** Every standard claim a packet can make, in the order they are listed. */
const CLAIMS = [
  "pdfaid:part",
  "pdfaid:conformance",
  "pdfuaid:part",
  "pdfxid:GTS_PDFXVersion",
];

/** The standard claims `xmp` makes, element or attribute form. */
function claims(xmp: string): string[] {
  return CLAIMS.filter((name) =>
    new RegExp(`<${name}>|\\s${name}="`).test(xmp),
  );
}

/**
 * A Factur-X invoice as an archive: PDF/A-3B in the packet (element form),
 * PDF/UA and PDF/X in attribute form, an /OutputIntents entry, a 2020
 * CreateDate and an instance id.
 */
async function archivedInvoicePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await invoicePdf());
  const xmp = SOURCE_XMP.replace(
    'xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">',
    'xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/" xmlns:pdfxid="http://www.npes.org/pdfx/ns/id/" xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" pdfuaid:part="1" pdfxid:GTS_PDFXVersion="PDF/X-4">' +
      "<pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>" +
      "<xmp:CreateDate>2020-01-01T00:00:00Z</xmp:CreateDate>" +
      "<xmpMM:InstanceID>uuid:old-instance</xmpMM:InstanceID>" +
      "<xmpMM:DocumentID>uuid:the-document</xmpMM:DocumentID>",
  );
  doc.catalog.set(
    PDFName.of("Metadata"),
    doc.context.register(
      doc.context.stream(xmp, { Type: "Metadata", Subtype: "XML" }),
    ),
  );
  doc.catalog.set(
    PDFName.of("OutputIntents"),
    doc.context.obj([
      doc.context.obj({
        Type: "OutputIntent",
        S: "GTS_PDFA1",
        OutputConditionIdentifier: PDFString.of("sRGB"),
      }),
    ]),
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
  // REMOVED 2026-12-06 (review of remove-pages#5, history kept):
  // splitPdfBySize was a carrier here, and so every candidate part carried
  // every attached file, measured against the user's size limit — a 1 MB
  // attachment made every page "bigger than 0.4 MB on its own". By file size
  // now carries none; "Split PDF: attached files go into the first piece
  // only" below holds it, and splitPdf's later pieces.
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

    /**
     * Review finding 2 (2026-12-06): the packet kept the source's PDF/A
     * identification while nothing carried /OutputIntents, and its
     * CreateDate and InstanceID stayed the source's. A Factur-X invoice,
     * which must be PDF/A-3, came out CLAIMING PDF/A-3B and failing it. A
     * rebuilt file is checked against no standard, so no claim of one is
     * carried (PDF/A, PDF/UA — tags are not carried — or PDF/X), and the
     * dates and instance are the output's.
     */
    it(`${tool}: no PDF/A, PDF/UA or PDF/X claim comes across, and the dates and instance are the file's own`, async () => {
      const source = await archivedInvoicePdf();
      const src = await readBack(source);
      const srcDoc = await PDFDocument.load(source, { updateMetadata: false });
      // Positive control: the reader sees every claim in the source.
      expect(claims(src.xmp)).toEqual(CLAIMS);
      expect(srcDoc.catalog.has(PDFName.of("OutputIntents"))).toBe(true);
      expect(src.xmp).toContain("<xmp:CreateDate>2020-01-01T00:00:00Z<");
      const bytes = await run(source);
      const out = await readBack(bytes);
      const doc = await PDFDocument.load(bytes, { updateMetadata: false });
      expect(out.xmp).toContain("<fx:DocumentFileName>"); // still carried
      // Nothing carries the output intent a PDF/A claim needs, so no claim.
      expect(doc.catalog.has(PDFName.of("OutputIntents"))).toBe(false);
      expect(claims(out.xmp)).toEqual([]);
      const created = /<xmp:CreateDate>([^<]*)</.exec(out.xmp)?.[1];
      expect(created, out.xmp).toBeDefined();
      expect(Math.floor(Date.parse(created!) / 1000)).toBe(
        Math.floor(doc.getCreationDate()!.getTime() / 1000),
      );
      expect(out.xmp).not.toContain("uuid:old-instance");
      expect(out.xmp).toMatch(/<xmpMM:InstanceID>uuid:[0-9a-f-]{36}</);
      // The document's lineage is the source's: DocumentID is kept.
      expect(out.xmp).toContain("<xmpMM:DocumentID>uuid:the-document<");
    });
  }

  it("a claim in single quotes is taken out, and one in a form the removal does not know drops the packet", async () => {
    const withPacket = async (xmp: string) => {
      const doc = await PDFDocument.load(await invoicePdf());
      doc.catalog.set(
        PDFName.of("Metadata"),
        doc.context.register(
          doc.context.stream(xmp, { Type: "Metadata", Subtype: "XML" }),
        ),
      );
      return readBack(await deletePages(await doc.save(), [1]));
    };
    const quoted = await withPacket(
      SOURCE_XMP.replace(
        'rdf:about=""',
        "rdf:about=\"\" pdfaid:part='3' pdfx:GTS_PDFXVersion='PDF/X-1a'",
      ),
    );
    expect(quoted.xmp).toContain("<fx:DocumentFileName>");
    expect(quoted.xmp).not.toMatch(/pdfaid:part|GTS_PDFXVersion/);
    const unknown = await withPacket(
      SOURCE_XMP.replace(
        "<pdf:Producer>",
        '<pdfaid:part rdf:resource="3"/><pdf:Producer>',
      ),
    );
    expect(unknown.xmp).toBe("");
    // ...and the attached files still come across without it.
    expect(Object.keys(unknown.files)).toContain("factur-x.xml");
  });

  // XMP names a schema by its namespace URI, and any prefix is legal: a
  // claim written as `pdfa:part` under the PDF/A id namespace came out
  // still claiming PDF/A-3B (verify of audit wave 5 lane w5a, 2026-12-06).
  it("a claim under a prefix other than the usual one drops the packet, for each standard's namespace", async () => {
    const withPacket = async (xmp: string) => {
      const doc = await PDFDocument.load(await invoicePdf());
      doc.catalog.set(
        PDFName.of("Metadata"),
        doc.context.register(
          doc.context.stream(xmp, { Type: "Metadata", Subtype: "XML" }),
        ),
      );
      return readBack(await deletePages(await doc.save(), [1]));
    };
    const describedAs = (bind: string, body: string) =>
      SOURCE_XMP.replace(
        "<pdf:Producer>",
        `</rdf:Description><rdf:Description rdf:about="" ${bind}>${body}</rdf:Description><rdf:Description rdf:about=""><pdf:Producer>`,
      );
    // POSITIVE CONTROL: the usual prefix is taken out and the packet kept,
    // so a drop below is about the prefix, not about the shape.
    const usual = await withPacket(
      describedAs(
        'xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"',
        "<pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>",
      ),
    );
    expect(usual.xmp).toContain("<fx:DocumentFileName>");
    expect(usual.xmp).not.toMatch(/pdfaid:part|pdfaid:conformance/);
    const cases: Array<[string, string]> = [
      [
        'xmlns:pdfa="http://www.aiim.org/pdfa/ns/id/"',
        "<pdfa:part>3</pdfa:part><pdfa:conformance>B</pdfa:conformance>",
      ],
      ["xmlns:ua='http://www.aiim.org/pdfua/ns/id/' ua:part='1'", ""],
      [
        'xmlns:x4="http://www.npes.org/pdfx/ns/id/"',
        "<x4:GTS_PDFXVersion>PDF/X-4</x4:GTS_PDFXVersion>",
      ],
      [
        'xmlns:px="http://ns.adobe.com/pdfx/1.3/"',
        "<px:GTS_PDFXVersion>PDF/X-1a</px:GTS_PDFXVersion>",
      ],
      ['xmlns="http://www.aiim.org/pdfa/ns/id/"', "<part>3</part>"],
    ];
    for (const [bind, body] of cases) {
      const out = await withPacket(describedAs(bind, body));
      expect(out.xmp, bind).toBe("");
      expect(Object.keys(out.files), bind).toContain("factur-x.xml");
    }
  });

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

  it("Split PDF: attached files go into the first piece only, and By file size carries none", async () => {
    const source = await invoicePdf();
    const src = await readBack(source);
    const pieces = await splitPdf(source, [
      { name: "a.pdf", indices: [0] },
      { name: "b.pdf", indices: [1, 2] },
      { name: "c.pdf", indices: [3, 4] },
    ]);
    const read = await Promise.all(pieces.map((p) => readBack(p.bytes)));
    // Positive control: the first piece has them, byte for byte.
    expect(read[0]!.files).toEqual(src.files);
    expect(read[0]!.afNames).toEqual(src.afNames);
    for (const later of read.slice(1)) {
      expect(later.files).toEqual({});
      expect(later.afNames).toEqual([]);
      expect(later.xmp).toBe("");
    }
    // A first part with no valid page is skipped: the first piece WRITTEN
    // carries them, not the first piece asked for.
    const skipped = await splitPdf(source, [
      { name: "none.pdf", indices: [99] },
      { name: "b.pdf", indices: [1] },
    ]);
    expect((await readBack(skipped[0]!.bytes)).files).toEqual(src.files);
    const bySize = await splitPdfBySize(source, 1, "doc");
    expect(bySize.files.length).toBe(5);
    for (const part of bySize.files) {
      expect((await readBack(part.bytes)).files).toEqual({});
    }
  });

  /**
   * The review's repro (2026-12-06): a 10-page text PDF with a 1 MB attached
   * file, split By file size at 0.4 MB. With the attachment in every
   * candidate part, the result was 10 parts of ~1,001,380 bytes, every page
   * reported "bigger than 0.4 MB on its own". The pages are ~3 KB.
   */
  it("the assembler gives one parse's attached files to the first output built from it only", async () => {
    const lib = await loadPdfLib();
    const bytes = await invoicePdf();
    const src = await PDFDocument.load(bytes);
    const build = async (doc: PDFDocument) => {
      const { out } = await assemblePages(lib, [{ doc, indices: [0] }], {
        documentState: "subset",
        keepAttachments: true,
      });
      return readBack(await out.save());
    };
    const first = await build(src);
    const second = await build(src);
    expect(Object.keys(first.files).sort()).toEqual([
      "factur-x.xml",
      "notes.txt",
    ]);
    expect(first.xmp).not.toBe("");
    expect(second.files).toEqual({});
    expect(second.xmp).toBe("");
    // Positive control: a fresh parse of the same bytes is a new source.
    const again = await build(await PDFDocument.load(bytes));
    expect(Object.keys(again.files).sort()).toEqual([
      "factur-x.xml",
      "notes.txt",
    ]);
  });

  it("By file size measures the pages, not an attachment copied into every part", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont("Helvetica");
    for (let i = 0; i < 10; i += 1) {
      doc
        .addPage([595, 842])
        .drawText(`Page ${i + 1}`, { x: 72, y: 760, font });
    }
    // Incompressible bytes, so the attachment really weighs 1 MB.
    const big = new Uint8Array(randomBytes(1024 * 1024));
    await doc.attach(big, "big.bin", { mimeType: "application/octet-stream" });
    const bytes = await doc.save();
    // Health: the source really carries the megabyte.
    expect(bytes.byteLength).toBeGreaterThan(1024 * 1024);
    const { files, oversized } = await splitPdfBySize(
      bytes,
      0.4 * 1024 * 1024,
      "doc",
    );
    expect(oversized).toEqual([]);
    expect(files.length).toBe(1);
    expect(files[0]!.bytes.byteLength).toBeLessThan(64 * 1024);
  });

  /**
   * DERIVED, not listed: every call of the page assembler anywhere in `src`
   * (any file, exported or not), with the options it passes. A subset
   * caller must be in this table with its attachment policy, so a new one
   * fails until someone decides. CHANGED 2026-12-06 (review finding 9,
   * history kept): this scanned only `export async function` bodies of
   * `src/lib/pdf/*.ts` for the literal `keepAttachments: true`, blind to a
   * caller in a subdirectory, a component, a worker or a helper.
   */
  it("every page-assembler call states its attachment policy (derived from src)", () => {
    const root = join(__dirname, "..", "..");
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((entry) => {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) return walk(path);
        return /\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)
          ? [path]
          : [];
      });
    const files = walk(root);
    // Health: the walk saw the tree, not one folder.
    expect(files.length).toBeGreaterThan(500);
    /** The call's top-level arguments, by bracket depth. */
    const argsAt = (text: string, open: number): string[] => {
      const args: string[] = [];
      let depth = 0;
      let quote = "";
      let current = "";
      for (let i = open + 1; i < text.length; i += 1) {
        const c = text[i]!;
        if (quote) {
          if (c === quote && text[i - 1] !== "\\") quote = "";
          current += c;
          continue;
        }
        // A comment inside the call is not an argument (its apostrophes
        // are not quotes).
        if (c === "/" && text[i + 1] === "/") {
          const eol = text.indexOf("\n", i);
          i = eol < 0 ? text.length : eol;
          continue;
        }
        if (c === "/" && text[i + 1] === "*") {
          i = text.indexOf("*/", i + 2) + 1;
          continue;
        }
        if (c === '"' || c === "'" || c === "`") quote = c;
        if ("([{".includes(c)) depth += 1;
        if (")]}".includes(c)) {
          if (depth === 0) {
            args.push(current.trim());
            return args;
          }
          depth -= 1;
        }
        if (c === "," && depth === 0) {
          args.push(current.trim());
          current = "";
          continue;
        }
        current += c;
      }
      throw new Error("unclosed call");
    };
    const calls: Record<string, string> = {};
    let forwarders = 0;
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const name = relative(root, file).split("\\").join("/");
      for (const m of text.matchAll(/assemblePages\s*\(/g)) {
        const before = text.slice(Math.max(0, m.index - 30), m.index);
        if (/function\s+$/.test(before)) continue; // the definition
        const args = argsAt(text, m.index + m[0].length - 1);
        if (args.length === 1 && args[0] === "...args") {
          forwarders += 1; // engine.ts's lazy wrapper, which passes all on
          continue;
        }
        const options = (args[2] ?? "").replace(/\s+/g, " ");
        // A policy this guard cannot read is a policy nobody decided.
        expect(options, `${name}: options not written inline`).toMatch(
          /^\{.*documentState: "(?:subset|merge)".*\}$/,
        );
        const fn = [...text.slice(0, m.index).matchAll(/function\s+(\w+)/g)].at(
          -1,
        )?.[1];
        const state = /documentState: "(\w+)"/.exec(options)![1]!;
        const keep = /keepAttachments: ([^,}]+)/.exec(options)?.[1]?.trim();
        const key = `${name}#${fn}`;
        expect(calls[key], `${key}: two calls`).toBeUndefined();
        calls[key] = keep === undefined ? state : `${state}, keep ${keep}`;
      }
    }
    expect(forwarders).toBe(1);
    expect(calls).toEqual({
      "lib/pdf/engine.ts#mergePdfs": "merge",
      "lib/pdf/engine.ts#extractPages": "subset, keep true",
      "lib/pdf/engine.ts#deletePages": "subset, keep true",
      // Every piece opts in; the assembler gives a parsed source's attached
      // files to the FIRST output built from it only (page-copy.ts).
      "lib/pdf/engine.ts#splitPdf": "subset, keep true",
      "lib/pdf/engine.ts#organizePages": "subset, keep true",
      "lib/pdf/split-modes.ts#combineRanges": "subset, keep true",
      // Its parts are measured against the user's limit: an attachment in
      // each would count once per part (review finding 1).
      "lib/pdf/split-modes.ts#splitPdfBySize": "subset",
      // Redaction must not keep files it never checked; Split in Half keeps
      // what it always kept (its own copy says so).
      "lib/pdf/redact-marked.ts#assembleMarkedPdf": "subset",
      "lib/pdf/split-half.ts#splitPagesInHalf": "subset",
      "lib/pdf/merge-alternate.ts#mergeAlternating": "merge",
      "lib/pdf/ocr-photo-pdf.ts#buildOcrPdf": "merge",
      "lib/workers/epub/engine.ts#joinChapters": "merge",
      // Three PDFs of our own, for the proof in the worker image.
      "lib/workers/pdf-to-svg/proof-lost-pictures.ts#lostPicturePdf": "merge",
      // Pages Chromium printed for us: one for each drawing.
      "lib/workers/svg-to-pdf/join.ts#joinDrawings": "merge",
    });
  });
});
