import { outputName } from "./files";

/*
 * What Flatten PDF's page says before anything runs, and the names its
 * download gets: a leaf, so the runner can show them while the engine
 * (`flatten.ts`) loads only when a file is inspected or flattened. Moved out
 * of `flatten.ts` on 2026-11-29, which re-exports them.
 */

/** The refusal for a dynamic XFA form — shown by the runner and the engine. */
export const DYNAMIC_XFA_MESSAGE =
  "This is a dynamic XFA form. Its content only exists in a format browsers can't render or flatten, so saving it here would leave just its placeholder page. Open it in Adobe Acrobat Reader and print it to PDF instead.";

/** A sensible download name for a flattened document, derived from the source. */
export function flattenedOutputName(sourceName: string): string {
  return outputName(sourceName || "document", "flattened");
}

/**
 * The name the download actually gets. A file in which nothing was flattened
 * must not be called "-flattened": that name is a claim about its content.
 */
export function flattenDownloadName(
  sourceName: string,
  result: { flattenedFields: number; flattenedAnnotations?: number },
): string {
  return result.flattenedFields > 0 || (result.flattenedAnnotations ?? 0) > 0
    ? flattenedOutputName(sourceName)
    : outputName(sourceName || "document", "resaved");
}
