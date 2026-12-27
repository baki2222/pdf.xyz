/**
 * Does THIS worker image give words in Indian scripts whole (2026-12-27,
 * heartbeat key `indicWords`)? One small Bengali page goes through PDF to
 * Word, PDF to Excel and PDF to PowerPoint as real jobs, in the executor's
 * order, on the deps the image's jobs run on. The first two ask poppler in both
 * of its ways, and Extract Tables has its words by the same door as PDF to
 * Word. A slide has its words from pdf.js (`pdf-office-export/scan-words`), and
 * goes by the font's letters for the code 32 too: a page in English whose font
 * has a "d" there is asked of it as well.
 *
 * An image before this key gives 4 of the page's 17 words in pieces, 14 of them
 * on a slide, and "thedog" for "the dog".
 */
import JSZip from "jszip";
import { PDFDocument, PDFName } from "pdf-lib";
import { proveThroughExecutorOrder } from "../capability-chain";
import { readXlsxSheet } from "../ooxml/sheet-read";
import type { ProbeGates } from "../pdf-office-export/capability";
import {
  docxPageTexts,
  readDocxStructure,
} from "../pdf-office-export/docx-structure";
import type { PdfOfficeExportDeps } from "../pdf-office-export/engine";
import { createProcessorRegistry } from "../processor";
import {
  WHOLE_WORDS_PROBE_BASE64,
  WHOLE_WORDS_PROBE_LINES,
} from "./whole-words-probe";
import { decodeXmlEntities } from "./parse";

export const wholeWordsProbePdf = () =>
  new Uint8Array(Buffer.from(WHOLE_WORDS_PROBE_BASE64, "base64"));

/** One spelling of letters that have two, and one space between words. */
const spelled = (text: string) =>
  text.normalize("NFC").replace(/\s+/g, " ").trim();
const LINES = WHOLE_WORDS_PROBE_LINES.map(spelled);

const TOOLS = ["pdf-to-word", "pdf-to-excel", "pdf-to-powerpoint"] as const;

/** "the dog" in a font whose code 32 is "d": a gap stands between the words. */
export async function letterAtSpaceProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { context } = doc;
  const page = doc.addPage([300, 100]);
  const F = context.register(
    context.obj({
      Type: "Font",
      Subtype: "Type1",
      BaseFont: "Helvetica",
      Encoding: { Type: "Encoding", Differences: [32, "d"] },
    }),
  );
  page.node.set(PDFName.of("Resources"), context.obj({ Font: { F } }));
  page.node.set(
    PDFName.of("Contents"),
    context.register(
      context.stream("BT /F 20 Tf 20 50 Td [(the) -300 ( og)] TJ ET"),
    ),
  );
  return doc.save();
}

/** The text of each paragraph on the slides of a .pptx. */
async function slideLines(file: Uint8Array): Promise<string[]> {
  const zip = await JSZip.loadAsync(file);
  const slides = zip.file(/^ppt\/slides\/slide\d+\.xml$/);
  const xml = await Promise.all(slides.map((part) => part.async("string")));
  return xml
    .flatMap((slide) => slide.split("</a:p>"))
    .map((p) =>
      [...p.matchAll(/<a:t(?: [^>]*)?>([^<]*)<\/a:t>/g)]
        .map((m) => decodeXmlEntities(m[1]!))
        .join(""),
    )
    .map(spelled);
}

/** The lines of the probe that are NOT in the file a tool made of it. */
export async function linesNotWhole(
  tool: (typeof TOOLS)[number],
  file: Uint8Array,
): Promise<string[]> {
  if (tool === "pdf-to-powerpoint") {
    const text = (await slideLines(file)).join(" ");
    return LINES.filter((line) => !text.includes(line));
  }
  if (tool === "pdf-to-word") {
    const text = spelled(
      docxPageTexts(await readDocxStructure(file)).join(" "),
    );
    return LINES.filter((line) => !text.includes(line));
  }
  const { rows } = await readXlsxSheet(file);
  const cells = rows.flatMap((row) => row.cells.map((c) => spelled(c.value)));
  // Poppler prints a word of the last line over two lines there.
  return LINES.slice(0, 2).filter((line) => !cells.includes(line));
}

/** Heartbeat `indicWords`. */
export async function provesIndicWords(
  deps: PdfOfficeExportDeps,
  gates: ProbeGates = {},
): Promise<boolean> {
  const made = (tool: (typeof TOOLS)[number], bytes: Uint8Array) =>
    proveThroughExecutorOrder({
      tool,
      input: { bytes, filename: "probe.pdf", contentType: "application/pdf" },
      registry: createProcessorRegistry({ pdfOfficeExport: deps }),
      ...gates,
    });
  try {
    for (const tool of TOOLS) {
      const artifact = await made(tool, wholeWordsProbePdf());
      if (!artifact || (await linesNotWhole(tool, artifact.bytes)).length > 0)
        return false;
    }
    const slides = await made(
      "pdf-to-powerpoint",
      await letterAtSpaceProbePdf(),
    );
    return !!slides && (await slideLines(slides.bytes)).includes("the dog");
  } catch {
    return false;
  }
}
