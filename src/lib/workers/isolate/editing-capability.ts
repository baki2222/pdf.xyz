/**
 * Does THIS worker read a PDF in a process of its own for the tools that
 * CHANGE one too (`isolatedEditing` in the heartbeat)? Answered by running
 * each kind of read once, on the deps the daemon's jobs get, and reading its
 * answer back. That the runner's child is another process, and is ended when
 * it never yields, is `./capability`'s question.
 *
 * Compress PDF and Request Signatures go through the executor's order. The
 * others run around Ghostscript, LibreOffice or Chromium, whose own proofs
 * run those; here only the reader is asked.
 */
import { PDFDocument, PDFName } from "pdf-lib";
import { proveThroughExecutorOrder } from "../capability-chain";
import { createProcessorRegistry } from "../processor";
import { REQUEST_PACKAGE_FILES } from "@/lib/jobs/request-signatures";
import {
  isolatedCompressionDeps,
  isolatedEpubRenderDeps,
  isolatedSvgToPdfDeps,
  isolatedGhostscriptSeams,
  isolatedOcrSeams,
  isolatedPdfAInspector,
  isolatedSignatureRequestDeps,
  isolatedTranslateSeams,
} from "./deps";

type Env = Record<string, string | undefined>;

const TITLE = "Probe (one)";
const XMP = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" pdfaid:part="2" pdfaid:conformance="B"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

/** Two titled pages, with the XMP packet a PDF/A has and no colour profile. */
export async function editingProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  doc.addPage([300, 300]);
  doc.setTitle(TITLE);
  doc.catalog.set(
    PDFName.of("Metadata"),
    doc.context.register(
      doc.context.stream(XMP, { Type: "Metadata", Subtype: "XML" }),
    ),
  );
  return doc.save({ useObjectStreams: false });
}

/** Why the proof fails, or null. */
export async function isolatedEditingProblem(env: Env): Promise<string | null> {
  const bytes = await editingProbePdf();
  const compression = isolatedCompressionDeps(env);
  const requestSignatures = isolatedSignatureRequestDeps(env);
  const { join } = isolatedEpubRenderDeps(env);
  if (!compression.check || !requestSignatures.place || !join)
    return "no child can start";
  const registry = createProcessorRegistry({ compression, requestSignatures });
  const input = {
    bytes,
    filename: "probe.pdf",
    contentType: "application/pdf",
  };
  const packed = await proveThroughExecutorOrder({
    tool: "compress-pdf",
    input,
    options: { profile: "lossless" },
    registry,
    env,
  });
  if (!packed) return "Compress PDF did not deliver";
  const checked = await compression.check(packed.bytes, bytes, {
    colour: true,
    maxBytes: 1024 * 1024,
  });
  for (const count of [checked.pagesIn, checked.pagesOut])
    if (!count.ok || count.count !== 2)
      return "Compress PDF's check miscounted the pages";

  const zip = await proveThroughExecutorOrder({
    tool: "request-signatures",
    input,
    options: {
      signers: [{ name: "Probe", email: "probe@example.com" }],
      fields: [
        {
          signer: 0,
          type: "signature",
          page: 2,
          x: 0.1,
          y: 0.1,
          width: 0.4,
          height: 0.1,
          label: "Sign",
        },
      ],
    },
    registry,
    env,
  });
  if (!zip) return "Request Signatures did not deliver";
  const JSZip = (await import("jszip")).default;
  const prepared = await (
    await JSZip.loadAsync(zip.bytes)
  )
    .file(REQUEST_PACKAGE_FILES.prepared)
    ?.async("uint8array");
  if (!prepared || prepared.byteLength <= bytes.byteLength / 2)
    return "Request Signatures' package holds no prepared PDF";

  const archive = isolatedGhostscriptSeams(env);
  const info = await archive.readDocInfo(bytes);
  if (info.widened.Title !== TITLE) return "PDF to PDF/A read no title";
  const expected = { part: "2", conformance: "B" };
  const written = await archive.rewriteDocInfo(bytes, info.widened, expected);
  const again = await isolatedPdfAInspector(env)(written.bytes, expected);
  // Without a colour profile it is no PDF/A, and the reader must say so.
  if (written.markers?.part !== "2" || again.part !== "2" || again.ok)
    return "PDF to PDF/A misread what a file declares";

  const book = await join(
    {
      title: TITLE,
      language: "en",
      creator: null,
      subject: null,
      chapterPaths: ["one.xhtml", "two.xhtml"],
      toc: [{ title: "Two", chapter: 1, children: [] }],
    },
    [bytes, bytes],
  );
  if (book.pages !== 4 || book.bookmarks !== 1)
    return "EPUB to PDF did not join two chapters";
  const sheet = await PDFDocument.create();
  sheet.addPage([104, 104]);
  const drawings = await isolatedSvgToPdfDeps(env).join?.(
    {
      title: TITLE,
      pages: [{ width: 100, height: 100, zoom: 1 }],
      doubtful: [],
    },
    [await sheet.save()],
  );
  if (drawings?.pages !== 1) return "SVG to PDF did not join a drawing";
  const stamped = await isolatedTranslateSeams(env).stamp(bytes, {
    title: TITLE,
    language: "en",
    keep: [],
  });
  if (stamped.pages !== 2) return "Translate did not stamp a PDF";
  // It is not encrypted, and the child must say so rather than fail.
  if ((await isolatedOcrSeams(env).readEncryption(bytes)) !== null)
    return "OCR read an encryption that is not there";
  return null;
}

export async function provesIsolatedEditing(
  env: Env = process.env,
): Promise<boolean> {
  try {
    return (await isolatedEditingProblem(env)) === null;
  } catch {
    return false;
  }
}
