/**
 * What Text to PDF says when it refuses a file (audit text-to-pdf#5): named
 * as another kind of file, or holding data that is not text. The gate that
 * decides is `@/lib/text/plain-text-gate`; the words live here, in a walked
 * copy root. With a name, the editor's sentence; without, the batch row's,
 * which already shows the name.
 */
import { extensionOf } from "@/lib/uploads/intake/families";

const EXAMPLES = "such as .txt, .log, .csv or .md";

/**
 * A file refused BY NAME. Its extension is what was judged, and a .tex or a
 * .diff is plain text the gate does not list, so the sentence names the
 * extension rather than calling the file "not text" (review of lane w4).
 * Only a name with no extension, refused by its declared type, is told it
 * is not plain text. `row`: the batch row's sentence, which already shows
 * the name.
 */
export function notTextReason(
  name: string,
  { row = false }: { row?: boolean } = {},
): string {
  const ext = extensionOf(name);
  if (ext !== null)
    return row
      ? `Text to PDF doesn't open .${ext} files. Choose a text file, ${EXAMPLES}.`
      : `Text to PDF doesn't open .${ext} files, so "${name}" was not opened. Choose a text file, ${EXAMPLES}.`;
  const subject = row ? "It" : `"${name}"`;
  return `${subject} isn't a plain text file. Choose a text file, ${EXAMPLES}.`;
}

export function binaryReason(name?: string): string {
  const subject = name === undefined ? "It" : `"${name}"`;
  return `${subject} doesn't look like plain text: it holds data that isn't text. Choose a text file, ${EXAMPLES}.`;
}

export function textRefusal(why: "not-text" | "binary", name: string): string {
  return why === "binary" ? binaryReason(name) : notTextReason(name);
}
