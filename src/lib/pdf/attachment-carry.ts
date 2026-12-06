import type {
  PDFDict as PDFDictT,
  PDFDocument,
  PDFObject,
  PDFRef as PDFRefT,
} from "pdf-lib";
import type { PdfLibModule } from "./pdf-lib";

/**
 * Attached files and the XMP packet, carried into a page tool's output
 * (`AssembleOptions.keepAttachments`; audit remove-pages#5, 2026-12-06).
 *
 * A feature module of its own, loaded by `page-copy.ts` only when a caller
 * opts in: `document-structure.ts` is first-load JS on Split PDF Pages in
 * Half (its runner imports the assembler), and this code there grew that
 * page by 399 B gz for a feature it never uses (measured 2026-12-06,
 * gzip -9 of each chunk the prerendered page lists, before and after).
 */

/** The same bounds as `document-structure.ts` puts on a hostile tree. */
const MAX_DEPTH = 64;
const MAX_NODES = 100_000;

/** Parsed sources whose attached files and XMP an output already took. */
const carried = new WeakSet<PDFDocument>();

/**
 * Carry `src`'s attached files and XMP packet into `out` — ONCE PER PARSED
 * SOURCE: the first output built from a parse takes them, a later one built
 * from the same parse does not. Split PDF builds every piece from one
 * parse, so only its first piece has them: one copy per piece made a 5 MB
 * attachment split into 200 pages about 1 GB (review of remove-pages#5,
 * 2026-12-06). Every other caller builds one output per parse. Decided
 * here, not in `splitPdf`: the engine module is first-load JS on 39 tool
 * pages. Run after the /Info title is carried: the packet's title is
 * rewritten to it.
 */
export function carryAttachments(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
): void {
  if (carried.has(src)) return;
  carried.add(src);
  carryAttachedFiles(lib, src, out);
  carryXmpPacket(lib, src, out);
}

// --------------------------------------------------------------------------
// Attached files and the XMP packet (opt-in: `AssembleOptions.keepAttachments`)
// --------------------------------------------------------------------------

/**
 * What the four page tools' exports write as their producer and creator
 * (the engine's `stamp`): the XMP packet is rewritten to say the same.
 * `page-copy-attachments.test.ts` holds the RELATIONSHIP, reading the
 * packet's producer against the saved file's /Info /Producer, so a change
 * to either side fails there.
 */
const XMP_PRODUCER = "pdf.xyz";

/** The most bytes of an XMP packet read for carrying; a bigger one is left. */
const MAX_XMP_BYTES = 4 * 1024 * 1024;

/**
 * A plain value of the source, re-made in the output: numbers, names,
 * strings, booleans and null, and arrays and dictionaries of them. A
 * reference is followed (to `depth`) and its value re-made inline; a stream
 * is not a plain value and is left out. Nothing here can reach a page.
 */
function plainCopy(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
  value: PDFObject | undefined,
  depth = 0,
): PDFObject | undefined {
  const {
    PDFArray,
    PDFBool,
    PDFDict,
    PDFHexString,
    PDFName,
    PDFNull,
    PDFNumber,
    PDFRef,
    PDFString,
  } = lib;
  if (value === undefined || depth > 8) return undefined;
  const v = value instanceof PDFRef ? src.context.lookup(value) : value;
  if (v instanceof PDFNumber) return PDFNumber.of(v.asNumber());
  if (v instanceof PDFName || v instanceof PDFBool || v === PDFNull) return v;
  if (v instanceof PDFString || v instanceof PDFHexString) return v.clone();
  if (v instanceof PDFArray) {
    const items = v
      .asArray()
      .map((item) => plainCopy(lib, src, out, item, depth + 1))
      .filter((item): item is PDFObject => item !== undefined);
    return out.context.obj(items);
  }
  if (v instanceof PDFDict && !(v instanceof lib.PDFPageLeaf)) {
    const dict = out.context.obj({}) as PDFDictT;
    for (const [key, item] of v.entries()) {
      const copied = plainCopy(lib, src, out, item, depth + 1);
      if (copied !== undefined) dict.set(key, copied);
    }
    return dict;
  }
  return undefined;
}

/** File-specification keys re-made in the output, as plain values. */
const FILESPEC_KEYS = ["F", "UF", "Desc", "AFRelationship", "Subtype"];
/** Embedded-file stream keys re-made in the output (Length is the writer's). */
const EMBEDDED_STREAM_KEYS = ["Subtype", "Filter", "DecodeParms", "Params"];

/**
 * Carry the source's attached files: the catalog's /Names /EmbeddedFiles
 * name tree and its /AF (associated files) array — where an e-invoice
 * (Factur-X, ZUGFeRD) keeps its XML. Each file specification and its
 * embedded-file stream are REBUILT from their parts (the stream's encoded
 * bytes as they are, with its filter, so the attached file is byte for byte
 * the same), never copied, so the leak rules of `page-copy.ts` are
 * untouched: a file specification's other keys (related files, a thumbnail,
 * a collection item) are not carried. A specification with no embedded
 * stream (a reference to a file elsewhere) is not carried either.
 */
export function carryAttachedFiles(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
): void {
  const { PDFArray, PDFDict, PDFName, PDFRawStream, PDFString, PDFHexString } =
    lib;
  const context = src.context;
  const rebuilt = new Map<PDFObject, PDFRefT | null>();
  const rebuild = (spec: PDFObject | undefined): PDFRefT | null => {
    const dict = spec === undefined ? undefined : context.lookup(spec);
    if (!(dict instanceof PDFDict)) return null;
    const known = rebuilt.get(dict);
    if (known !== undefined) return known;
    const ef = dict.lookupMaybe(PDFName.of("EF"), PDFDict);
    const raw = ef
      ? context.lookup(ef.get(PDFName.of("F")) ?? ef.get(PDFName.of("UF")))
      : undefined;
    if (!(raw instanceof PDFRawStream)) {
      rebuilt.set(dict, null);
      return null;
    }
    const streamDict = out.context.obj({ Type: "EmbeddedFile" }) as PDFDictT;
    for (const key of EMBEDDED_STREAM_KEYS) {
      const value = plainCopy(lib, src, out, raw.dict.get(PDFName.of(key)));
      if (value !== undefined) streamDict.set(PDFName.of(key), value);
    }
    const stream = out.context.register(
      PDFRawStream.of(streamDict, raw.getContents().slice()),
    );
    const outSpec = out.context.obj({ Type: "Filespec" }) as PDFDictT;
    for (const key of FILESPEC_KEYS) {
      const value = plainCopy(lib, src, out, dict.get(PDFName.of(key)));
      if (value !== undefined) outSpec.set(PDFName.of(key), value);
    }
    outSpec.set(PDFName.of("EF"), out.context.obj({ F: stream, UF: stream }));
    const ref = out.context.register(outSpec);
    rebuilt.set(dict, ref);
    return ref;
  };

  const pairs: PDFObject[] = [];
  const names = src.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const root = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const seen = new Set<PDFObject>();
  let budget = MAX_NODES;
  const walk = (node: PDFObject | undefined, depth: number) => {
    const dict = node === undefined ? undefined : context.lookup(node);
    if (!(dict instanceof PDFDict) || depth > MAX_DEPTH || seen.has(dict)) {
      return;
    }
    seen.add(dict);
    const list = dict.lookupMaybe(PDFName.of("Names"), PDFArray);
    for (let i = 0; list && i + 1 < list.size() && budget-- > 0; i += 2) {
      const key = context.lookup(list.get(i));
      if (!(key instanceof PDFString || key instanceof PDFHexString)) continue;
      const ref = rebuild(list.get(i + 1));
      if (ref) pairs.push(key.clone(), ref);
    }
    const kids = dict.lookupMaybe(PDFName.of("Kids"), PDFArray);
    kids?.asArray().forEach((kid) => walk(kid, depth + 1));
  };
  walk(root, 0);
  if (pairs.length > 0) {
    let outNames = out.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
    if (!outNames) {
      outNames = out.context.obj({}) as PDFDictT;
      out.catalog.set(PDFName.of("Names"), outNames);
    }
    outNames.set(
      PDFName.of("EmbeddedFiles"),
      out.context.obj({ Names: out.context.obj(pairs) }),
    );
  }
  const af = src.catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
  const associated = (af?.asArray() ?? [])
    .slice(0, MAX_NODES)
    .map(rebuild)
    .filter((ref): ref is PDFRefT => ref !== null);
  if (associated.length > 0) {
    out.catalog.set(PDFName.of("AF"), out.context.obj(associated));
  }
}

/**
 * A property claiming the file meets a standard: PDF/A (`pdfaid:`), PDF/UA
 * (`pdfuaid:`), PDF/X (`pdfxid:`, and the older `pdfx:GTS_` keys), as an
 * element or an attribute. Each pattern starts at a literal, so a scan never
 * runs past the next match's start: linear in the packet.
 */
const STANDARD_CLAIM_ELEMENT =
  /<(pdfaid|pdfuaid|pdfxid):(\w+)>[^<]*<\/\1:\2>|<pdfx:(GTS_\w+)>[^<]*<\/pdfx:\3>/g;
const STANDARD_CLAIM_ATTR =
  /\s(?:pdfaid|pdfuaid|pdfxid|pdfx(?=:GTS_)):\w+=(?:"[^"]*"|'[^']*')/g;
/** Any claim left, in any form: such a packet is not carried. */
const STANDARD_CLAIM =
  /<(?:pdfaid|pdfuaid|pdfxid):\w|<pdfx:GTS_|\s(?:pdfaid|pdfuaid|pdfxid):\w+\s*=|\spdfx:GTS_\w+\s*=/;

/**
 * The namespaces the claims above live in, each with the one prefix the
 * removal knows. XMP names a schema by its URI and any prefix is legal, so
 * `xmlns:pdfa="http://www.aiim.org/pdfa/ns/id/"` and `<pdfa:part>` claim
 * PDF/A just as well: a standard's namespace bound to any other prefix, or
 * as the default namespace, means a claim the removal cannot see, and the
 * packet is not carried (verify of audit wave 5 lane w5a, 2026-12-06).
 */
const STANDARD_NAMESPACES: ReadonlyMap<string, string> = new Map([
  ["http://www.aiim.org/pdfa/ns/id/", "pdfaid"],
  ["http://www.aiim.org/pdfua/ns/id/", "pdfuaid"],
  ["http://www.npes.org/pdfx/ns/id/", "pdfxid"],
  ["http://ns.adobe.com/pdfx/1.3/", "pdfx"],
]);
/** A namespace binding; bounded runs, so the scan stays linear. */
const NAMESPACE_BINDING =
  /\sxmlns(?::([\w.-]{1,64}))?\s{0,64}=\s{0,64}(?:"([^"<]{0,256})"|'([^'<]{0,256})')/g;

/** True when a standard's namespace is bound to a prefix the removal does not know. */
function standardUnderOtherPrefix(xmp: string): boolean {
  for (const m of xmp.matchAll(NAMESPACE_BINDING)) {
    const usual = STANDARD_NAMESPACES.get((m[2] ?? m[3] ?? "").trim());
    if (usual !== undefined && m[1] !== usual) return true;
  }
  return false;
}

/**
 * Replace the text between each `open` and the next `close` after it with
 * `replace(inner)`, scanning the text once: an `open` with no `close` after
 * it ends the scan (no later one has a close either).
 */
function spliceBetween(
  text: string,
  open: string,
  close: string,
  replace: (inner: string) => string,
): string {
  let result = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf(open, at);
    if (start < 0) break;
    const inner = start + open.length;
    const end = text.indexOf(close, inner);
    if (end < 0) break;
    result += text.slice(at, inner) + replace(text.slice(inner, end));
    at = end;
  }
  return result + text.slice(at);
}

/** A random (version 4) UUID; `crypto.randomUUID` needs a secure context. */
function freshUuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Carry the source's XMP packet (the catalog's /Metadata), rewritten where
 * it would now be false: `pdf:Producer` and `xmp:CreatorTool` name what the
 * engine stamps into /Info ({@link XMP_PRODUCER}), `xmp:ModifyDate` and
 * `xmp:MetadataDate` become now, and `dc:title` becomes the output's /Info
 * title when it has one (the title `carryDocumentStructure` carried).
 * `xmp:CreateDate` becomes the output's /Info creation date and
 * `xmpMM:InstanceID` a fresh id: this is a new file of the same document
 * (`xmpMM:DocumentID` is kept).
 *
 * A claim that the file meets a standard — PDF/A, PDF/UA, PDF/X
 * ({@link STANDARD_CLAIM}) — is taken out: the rebuilt file is checked
 * against none, and nothing carries what they need (no /OutputIntents, no
 * tags). Kept, an e-invoice came out claiming PDF/A-3B and failing it
 * (review of audit remove-pages#5, 2026-12-06). A packet still holding a
 * claim in a form the removal does not know is not carried at all, and so
 * is one binding a standard's namespace to another prefix
 * ({@link STANDARD_NAMESPACES}).
 *
 * Every other property — an e-invoice's Factur-X description — comes
 * across as the source wrote it. A packet that does not read as XMP, or is
 * too big to read, is not carried. Every rewrite is linear in the packet
 * (`src/tests/hostile/xmp-rewrite.test.ts`): the packet is the source's,
 * up to {@link MAX_XMP_BYTES}, and deflate makes that a small file.
 */
export function carryXmpPacket(
  lib: PdfLibModule,
  src: PDFDocument,
  out: PDFDocument,
): void {
  const { PDFName, PDFRawStream, PDFDict, PDFString, PDFHexString } = lib;
  const stream = src.catalog.lookup(PDFName.of("Metadata"));
  if (!(stream instanceof PDFRawStream)) return;
  if (stream.getContentsSize() > MAX_XMP_BYTES) return;
  let xmp: string;
  try {
    const decoded = lib.decodePDFRawStream(stream).decode();
    if (decoded.byteLength > MAX_XMP_BYTES) return;
    xmp = new TextDecoder().decode(decoded);
  } catch {
    return;
  }
  if (!/<x:xmpmeta[\s>]/.test(xmp) && !/<rdf:RDF[\s>]/.test(xmp)) return;
  const now = new Date().toISOString();
  const element = (name: string, value: string) => {
    xmp = xmp
      .replace(
        new RegExp(`(<${name}>)[^<]*(</${name}>)`, "g"),
        (_, open: string, close: string) => `${open}${value}${close}`,
      )
      .replace(
        new RegExp(`(\\s${name}=")[^"]*(")`, "g"),
        (_, open: string, close: string) => `${open}${value}${close}`,
      );
  };
  element("pdf:Producer", XMP_PRODUCER);
  element("xmp:CreatorTool", XMP_PRODUCER);
  element("xmp:ModifyDate", now);
  element("xmp:MetadataDate", now);
  element(
    "xmp:CreateDate",
    (out.getCreationDate() ?? new Date()).toISOString(),
  );
  element("xmpMM:InstanceID", `uuid:${freshUuid()}`);
  xmp = xmp
    .replace(STANDARD_CLAIM_ELEMENT, "")
    .replace(STANDARD_CLAIM_ATTR, "");
  if (STANDARD_CLAIM.test(xmp) || standardUnderOtherPrefix(xmp)) return;
  const info = out.context.lookup(out.context.trailerInfo.Info);
  const title =
    info instanceof PDFDict ? info.lookup(PDFName.of("Title")) : undefined;
  if (title instanceof PDFString || title instanceof PDFHexString) {
    const safe = escapeXml(title.decodeText());
    // Not /(<dc:title>)([\s\S]*?)(<\/dc:title>)/g: with no closing tag,
    // every opening one scanned to the end of the packet (quadratic).
    xmp = spliceBetween(xmp, "<dc:title>", "</dc:title>", (body) =>
      body.replace(
        /(<rdf:li[^<>]*>)[^<]*(<\/rdf:li>)/g,
        (_: string, li: string, end: string) => `${li}${safe}${end}`,
      ),
    );
  }
  const packet = out.context.stream(new TextEncoder().encode(xmp), {
    Type: "Metadata",
    Subtype: "XML",
  });
  out.catalog.set(PDFName.of("Metadata"), out.context.register(packet));
}
