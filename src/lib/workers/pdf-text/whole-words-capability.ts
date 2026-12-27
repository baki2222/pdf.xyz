/**
 * Does THIS worker image give words in Indian scripts whole (2026-12-27,
 * heartbeat key `indicWords`)? One small Bengali page goes through PDF to Word
 * and PDF to Excel as real jobs, in the executor's order, on the deps the
 * image's jobs run on. Between them they ask poppler in both of its ways, and
 * Extract Tables has its words by the same door as PDF to Word.
 *
 * An image before this key gives 4 of the page's 17 words in pieces.
 */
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

export const wholeWordsProbePdf = () =>
  new Uint8Array(Buffer.from(WHOLE_WORDS_PROBE_BASE64, "base64"));

/** One spelling of letters that have two, and one space between words. */
const spelled = (text: string) =>
  text.normalize("NFC").replace(/\s+/g, " ").trim();
const LINES = WHOLE_WORDS_PROBE_LINES.map(spelled);

/** The lines of the probe that are NOT in a .docx or .xlsx made of it. */
export async function linesNotWhole(
  tool: "pdf-to-word" | "pdf-to-excel",
  file: Uint8Array,
): Promise<string[]> {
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
  try {
    for (const tool of ["pdf-to-word", "pdf-to-excel"] as const) {
      const artifact = await proveThroughExecutorOrder({
        tool,
        input: {
          bytes: wholeWordsProbePdf(),
          filename: "probe.pdf",
          contentType: "application/pdf",
        },
        registry: createProcessorRegistry({ pdfOfficeExport: deps }),
        ...gates,
      });
      if (!artifact || (await linesNotWhole(tool, artifact.bytes)).length > 0)
        return false;
    }
    return true;
  } catch {
    return false;
  }
}
