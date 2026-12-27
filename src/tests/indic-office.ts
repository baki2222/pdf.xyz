/**
 * The Office files made of the pages in `./indic-lines`: which of the typed
 * words are not in them. For the unit tests, and for the worker's image, where
 * the real poppler answers (`scripts/worker-indic-words-proof.ts`).
 */
import type { PdfOfficeExportDeps } from "@/lib/workers/pdf-office-export/engine";
import { runPdfOfficeExport } from "@/lib/workers/pdf-office-export/engine";
import { decodeXmlEntities } from "@/lib/workers/pdf-text/parse";
import { missingFrom, typedWords } from "./cut-words";
import {
  INDIC_FILES,
  INDIC_LINES,
  indicFile,
  type IndicFile,
} from "./indic-lines";
import { partsOf } from "./left-to-right-table-pins";

export type OfficeTool = "pdf-to-word" | "pdf-to-excel" | "pdf-to-powerpoint";

/** The languages the pages say come through as words, by their script. */
export const WHOLE_SCRIPTS = {
  Bengali: /\p{Script=Bengali}/u,
  Hindi: /\p{Script=Devanagari}/u,
  Tamil: /\p{Script=Tamil}/u,
  Gujarati: /\p{Script=Gujarati}/u,
  Punjabi: /\p{Script=Gurmukhi}/u,
  Malayalam: /\p{Script=Malayalam}/u,
};
const NAMED = Object.values(WHOLE_SCRIPTS);

/**
 * The pages of the three programs the pages name, without the two that hold
 * nothing but rare joined letters, and without those in other languages.
 */
export const NAMED_PAGES = INDIC_FILES.filter(
  (name) =>
    /^(?:word|chrome|writer)-/.test(name) &&
    !name.endsWith("-reph") &&
    INDIC_LINES[name].some((line) => NAMED.some((script) => script.test(line))),
);

/** The typed words of a page in those languages, and the ones not in the file. */
export async function wordsLost(
  tool: OfficeTool,
  name: IndicFile,
  deps: PdfOfficeExportDeps,
): Promise<{ typed: string[]; lost: string[] }> {
  const run = await runPdfOfficeExport(tool, indicFile(name), deps);
  if (!run.ok) throw new Error(`${tool} of ${name}: ${run.message}`);
  const parts = await partsOf(run.output);
  const text = Object.keys(parts)
    .filter((part) =>
      /(?:document|slides\/slide\d+|sheets\/sheet\d+)\.xml$/.test(part),
    )
    .map((part) =>
      parts[part]!.replace(/<\/(?:[aw]:p|c)>|<[aw]:(?:br|tab)\b[^>]*>/g, "\n")
        // What is left between two tags of one paragraph is one text.
        .replace(/<[^>]+>/g, ""),
    )
    .join("\n");
  const typed = typedWords(INDIC_LINES[name]).filter((word) =>
    NAMED.some((script) => script.test(word)),
  );
  const found = decodeXmlEntities(text).split(/\s+/).filter(Boolean);
  return { typed, lost: missingFrom(typed, found) };
}
