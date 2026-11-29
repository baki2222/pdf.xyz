/**
 * What Text to PDF says when it refuses a file (audit text-to-pdf#5): named
 * as another kind of file, or holding data that is not text. The gate that
 * decides is `@/lib/text/plain-text-gate`; the words live here, in a walked
 * copy root. With a name, the editor's sentence; without, the batch row's,
 * which already shows the name.
 */
const EXAMPLES = "such as .txt, .log, .csv or .md";

export function notTextReason(name?: string): string {
  const subject = name === undefined ? "It" : `"${name}"`;
  return `${subject} isn't a plain text file. Choose a text file, ${EXAMPLES}.`;
}

export function binaryReason(name?: string): string {
  const subject = name === undefined ? "It" : `"${name}"`;
  return `${subject} doesn't look like plain text: it holds data that isn't text. Choose a text file, ${EXAMPLES}.`;
}

export function textRefusal(why: "not-text" | "binary", name?: string): string {
  return why === "binary" ? binaryReason(name) : notTextReason(name);
}
