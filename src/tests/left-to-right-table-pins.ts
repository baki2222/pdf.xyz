/**
 * A digest of what Extract Tables and PDF to Excel make of each recording that
 * has no right-to-left letter: the CSV files and the workbook's own parts.
 * `left-to-right-table-pins.json` holds the ones of 2026-12-27, taken BEFORE
 * the two tools learnt to read from right to left. Written by
 * `scripts/write-left-to-right-pins.ts`; run it only for a change that is meant
 * to move such pages, and say so in the commit.
 *
 * Extract Tables reads `-bbox-layout`, whose recordings `./flow-recordings`
 * finds. PDF to Excel reads `-layout`: every string constant of `src/tests`
 * whose name ends in `_LAYOUT` is one.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import JSZip from "jszip";
import {
  PDF_TO_EXCEL_TOOL,
  runPdfOfficeExport,
} from "@/lib/workers/pdf-office-export/engine";
import {
  nativePdfOfficeExportDeps,
  nativeTableExtractDeps,
  type PdfTextExec,
} from "@/lib/workers/pdf-text/native";
import {
  runTableExtract,
  type TablesZipOptions,
} from "@/lib/workers/table-extract/engine";
import { flowRecordings } from "./flow-recordings";
import { digest, RIGHT_TO_LEFT_LETTER } from "./left-to-right-pins";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PDF = new Uint8Array([1]);

/** Poppler, answering each way of being asked with one recording. */
export function recordedPoppler(answers: { bbox?: string; layout?: string }) {
  const asked: string[] = [];
  const exec: PdfTextExec = async (_, args) => {
    const mode = args.includes("-bbox-layout") ? "bbox" : "layout";
    asked.push(mode);
    const answer = answers[mode];
    if (answer === undefined) throw new Error(`no recording of ${mode}`);
    return answer;
  };
  return { asked, seams: { exec, resolveOnPath: () => true } };
}

/** The text parts of an archive, a workbook inside it opened as well. */
export async function partsOf(
  bytes: Uint8Array,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const zip = await JSZip.loadAsync(bytes);
  for (const file of Object.values(zip.files)) {
    if (file.dir) continue;
    if (file.name.endsWith(".xlsx")) {
      const inner = await partsOf(await file.async("uint8array"));
      for (const [name, text] of Object.entries(inner))
        out[`${file.name}/${name}`] = text;
    } else out[file.name] = await file.async("string");
  }
  return out;
}

/** Extract Tables on a recorded page, as the worker's own deps run it. */
export async function recordedTables(
  bbox: string,
  options: TablesZipOptions = {},
) {
  const { asked, seams } = recordedPoppler({ bbox });
  const run = await runTableExtract(
    PDF,
    {
      ...nativeTableExtractDeps({}, seams),
      tesseractPages: async () => new Set(),
    },
    undefined,
    options,
  );
  return { run, asked, parts: run.ok ? await partsOf(run.output) : null };
}

/** PDF to Excel on a recorded page, as the worker's own deps run it. */
export async function recordedSheets(
  answers: { layout: string; bbox?: string },
  sheetPerPage = false,
) {
  const { asked, seams } = recordedPoppler(answers);
  const run = await runPdfOfficeExport(
    PDF_TO_EXCEL_TOOL,
    PDF,
    nativePdfOfficeExportDeps({}, seams),
    undefined,
    { sheetPerPage },
  );
  return { run, asked, parts: run.ok ? await partsOf(run.output) : null };
}

/** Every `-layout` recording, by its constant's name. */
export async function layoutRecordings(): Promise<[string, string][]> {
  const out: [string, string][] = [];
  for (const file of readdirSync(HERE).sort()) {
    if (!/(?<!\.test)\.ts$/.test(file)) continue;
    const full = path.join(HERE, file);
    if (!/export const \w+_LAYOUT\b/.test(readFileSync(full, "utf8"))) continue;
    const kept = (await import(
      /* @vite-ignore */ pathToFileURL(full).href
    )) as Record<string, unknown>;
    for (const [name, value] of Object.entries(kept))
      if (name.endsWith("_LAYOUT") && typeof value === "string")
        out.push([`${file}.${name}`, value]);
  }
  return out;
}

export async function leftToRightTableDigests(): Promise<
  Record<string, string>
> {
  const out: Record<string, string> = {};
  for (const { name, xhtml } of await flowRecordings()) {
    if (RIGHT_TO_LEFT_LETTER.test(xhtml)) continue;
    for (const way of [{}, { combine: true }, { statement: true }]) {
      const { run, parts } = await recordedTables(xhtml, way);
      out[`tables ${Object.keys(way)[0] ?? "each"} ${name}`] = run.ok
        ? digest(JSON.stringify(parts))
        : run.kind;
    }
  }
  for (const [name, layout] of await layoutRecordings()) {
    if (RIGHT_TO_LEFT_LETTER.test(layout)) continue;
    const { run, parts } = await recordedSheets({ layout });
    out[`excel ${name}`] = run.ok ? digest(JSON.stringify(parts)) : run.kind;
  }
  return out;
}
