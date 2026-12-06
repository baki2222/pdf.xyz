// XMP rewrite child (review finding 8 of audit remove-pages#5, 2026-12-06):
// Delete Pages on a file whose XMP packet is built to make a backtracking
// rewrite quadratic, in a plain Node process the parent can kill.
//
// argv: <case>
//   unclosed-title — "<dc:title>" repeated to just under the packet cap,
//     never closed. The title rewrite was /(<dc:title>)([\s\S]*?)(<\/dc:title>)/g:
//     every opening tag scanned to the end of the packet (measured: 400 KB
//     took 2.1 s, so the 4 MiB cap projected to ~200 s on the main thread).
//   unclosed-li — one closed <dc:title> whose body is "<rdf:li" repeated
//     with no ">": the inner /(<rdf:li[^>]*>)/ scanned to the end each time.
//   many-bindings — the binding xmlns:a="x" repeated: the namespace scan that looks for a
//     standard bound to another prefix (verify of wave 5 lane w5a) reads
//     every binding once, and none of them is a standard, so it is carried.
// Reports { ok, xmpBytes } — the packet the output carries, or 0.
import {
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
} from "pdf-lib";
import { deletePages } from "../../lib/pdf/engine";
import { reportResult } from "./report";

const [entry] = process.argv.slice(2);

/** Just under `MAX_XMP_BYTES` (4 MiB) in attachment-carry.ts. */
const PACKET_BYTES = 4 * 1024 * 1024 - 4096;

function packet(kind: string): string {
  const head = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF>';
  const fill = (unit: string) =>
    unit.repeat(Math.floor((PACKET_BYTES - head.length - 64) / unit.length));
  if (kind === "unclosed-title") return head + fill("<dc:title>");
  if (kind === "unclosed-li") {
    return `${head}<dc:title>${fill("<rdf:li")}</dc:title></rdf:RDF></x:xmpmeta>`;
  }
  if (kind === "many-bindings") {
    return `${head}<rdf:Description${fill(' xmlns:a="x"')}/></rdf:RDF></x:xmpmeta>`;
  }
  throw new Error(`unknown case ${kind}`);
}

async function main() {
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.addPage();
  // A title is what makes the title rewrite run.
  doc.setTitle("Hostile");
  doc.catalog.set(
    PDFName.of("Metadata"),
    doc.context.register(
      doc.context.flateStream(packet(entry!), {
        Type: "Metadata",
        Subtype: "XML",
      }),
    ),
  );
  const out = await PDFDocument.load(await deletePages(await doc.save(), [1]), {
    updateMetadata: false,
  });
  const meta = out.catalog.lookup(PDFName.of("Metadata"));
  const xmpBytes =
    meta instanceof PDFRawStream ? decodePDFRawStream(meta).decode().length : 0;
  reportResult({ ok: true, pages: out.getPageCount(), xmpBytes });
}

main().catch((error: unknown) =>
  reportResult({ ok: false, message: String(error) }),
);
